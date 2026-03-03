/**
 * wsmDynamicDMLFromJSONLWC
 *
 * Single LWC-callable Apex class for dynamic DML from JSON.
 *
 * @AuraEnabled entry point:
 *   execute(objectApiName, operation, continueOnError, recordsJson)
 *
 * Parameters:
 *   objectApiName  — e.g. 'Event', 'Account', 'My_Custom__c'
 *   operation      — 'Insert' | 'Update' | 'Upsert' | 'Delete' (case-insensitive)
 *   continueOnError — true  => process all rows, return all errors + successes
 *                     false => rollback on first error, return only first error row
 *   recordsJson    — JSON array of field-value objects, e.g.:
 *                    [
 *                      { "Id": "...", "StartDateTime": "2026-02-27T09:00:00Z" },
 *                      { "Subject": "New Event", "StartDateTime": "2026-02-27T10:00:00Z" }
 *                    ]
 *
 * Returns: Response
 *   .successes — List<RowResult> for each successfully processed row
 *   .errors    — List<RowResult> per-row errors (or first error in rollback mode)
 *
 * Notes:
 *   - UPDATE / DELETE require Id in each row.
 *   - UPSERT uses Id if present (update), otherwise inserts.
 *   - Unknown fields and bad type conversions are treated as per-row pre-validation errors.
 *   - inputJson on each RowResult is the original row serialized back to JSON.
 */
public with sharing class wsmDynamicDMLFromJSONLWC {

    // ─── Public Result Classes (@AuraEnabled for LWC) ─────────────────────────

    public class RowResult {
        @AuraEnabled public Integer       index       { get; set; }
        @AuraEnabled public String        id          { get; set; }
        @AuraEnabled public String        inputJson   { get; set; } // original row as JSON string
        @AuraEnabled public List<String>  messages    { get; set; }
        @AuraEnabled public List<String>  statusCodes { get; set; }
        @AuraEnabled public List<String>  fields      { get; set; }

        public RowResult() {
            messages    = new List<String>();
            statusCodes = new List<String>();
            fields      = new List<String>();
        }
    }

    public class Response {
        @AuraEnabled public List<RowResult> successes { get; set; }
        @AuraEnabled public List<RowResult> errors    { get; set; }

        public Response() {
            successes = new List<RowResult>();
            errors    = new List<RowResult>();
        }
    }

    // ─── @AuraEnabled Entry Point ─────────────────────────────────────────────

    @AuraEnabled
    public static Response execute(
        String  objectApiName,
        String  operation,
        Boolean continueOnError,
        String  recordsJson
    ) {
        Response resp = new Response();

        // ── Validate inputs ───────────────────────────────────────────────────
        String objName = (objectApiName == null) ? '' : objectApiName.trim();
        String opRaw   = (operation == null)      ? '' : operation.trim();

        if (String.isBlank(objName)) {
            resp.errors.add(topError('objectApiName is required.'));
            return resp;
        }
        if (String.isBlank(opRaw)) {
            resp.errors.add(topError('operation is required.'));
            return resp;
        }

        Boolean rollback = (continueOnError != true); // default to rollback if null
        String op = opRaw.toUpperCase();

        if (op != 'INSERT' && op != 'UPDATE' && op != 'UPSERT' && op != 'DELETE') {
            resp.errors.add(topError('Unsupported operation: ' + opRaw + '. Use Insert, Update, Upsert, or Delete.'));
            return resp;
        }

        Schema.SObjectType sType = Schema.getGlobalDescribe().get(objName);
        if (sType == null) {
            resp.errors.add(topError('Unknown objectApiName: ' + objName));
            return resp;
        }

        // ── Parse JSON ────────────────────────────────────────────────────────
        List<Object> rawRows;
        try {
            Object parsed = JSON.deserializeUntyped(recordsJson);
            if (parsed == null || !(parsed instanceof List<Object>)) {
                resp.errors.add(topError('recordsJson must be a JSON array of objects.'));
                return resp;
            }
            rawRows = (List<Object>) parsed;
        } catch (Exception e) {
            resp.errors.add(topError('Invalid JSON: ' + e.getMessage()));
            return resp;
        }

        Schema.DescribeSObjectResult dsr = sType.getDescribe();
        Map<String, Schema.SObjectField> fieldMap = dsr.fields.getMap();

        // ── Build SObjects — collect pre-validation row errors ─────────────────
        List<SObject>  dmlRows        = new List<SObject>();
        List<Integer>  dmlToInputIdx  = new List<Integer>();
        List<RowResult> preErrors     = new List<RowResult>();

        for (Integer i = 0; i < rawRows.size(); i++) {
            Object rowObj = rawRows[i];
            if (!(rowObj instanceof Map<String, Object>)) {
                preErrors.add(rowError(i, null, 'Row is not a JSON object.'));
                continue;
            }

            Map<String, Object> row = (Map<String, Object>) rowObj;
            String rowJson = JSON.serialize(row);
            SObject sobj = sType.newSObject();

            // DELETE — only Id required
            if (op == 'DELETE') {
                Object idVal = row.get('Id');
                if (idVal == null || String.isBlank(String.valueOf(idVal))) {
                    preErrors.add(rowError(i, rowJson, 'Id is required for DELETE.'));
                    continue;
                }
                sobj.put('Id', (Id) String.valueOf(idVal));
                dmlRows.add(sobj);
                dmlToInputIdx.add(i);
                continue;
            }

            // UPDATE — Id required
            if (op == 'UPDATE') {
                Object idVal = row.get('Id');
                if (idVal == null || String.isBlank(String.valueOf(idVal))) {
                    preErrors.add(rowError(i, rowJson, 'Id is required for UPDATE.'));
                    continue;
                }
            }

            // Set fields
            List<String> fieldErrs = new List<String>();
            for (String fieldName : row.keySet()) {
                if (fieldName == null) continue;
                if (fieldName == 'attributes') continue; // REST wrapper noise
                if (!fieldMap.containsKey(fieldName)) {
                    fieldErrs.add('Unknown field: ' + fieldName);
                    continue;
                }
                Object rawVal = row.get(fieldName);
                try {
                    Schema.DescribeFieldResult fdr = fieldMap.get(fieldName).getDescribe();
                    sobj.put(fieldName, convertForField(fdr, rawVal));
                } catch (Exception ex) {
                    fieldErrs.add('Field ' + fieldName + ': ' + ex.getMessage());
                }
            }

            if (!fieldErrs.isEmpty()) {
                RowResult er = rowError(i, rowJson, null);
                er.messages.addAll(fieldErrs);
                preErrors.add(er);
                continue;
            }

            dmlRows.add(sobj);
            dmlToInputIdx.add(i);
        }

        // Rollback mode: if pre-validation errors exist, return only first and stop
        if (rollback && !preErrors.isEmpty()) {
            resp.errors.add(earliest(preErrors));
            return resp;
        }

        // Continue mode: collect pre-validation errors and continue with valid rows
        if (!rollback && !preErrors.isEmpty()) {
            resp.errors.addAll(preErrors);
        }

        if (dmlRows.isEmpty()) return resp;

        // ── DML (allOrNone=false so we get per-row results) ────────────────────
        Savepoint sp = Database.setSavepoint();
        Boolean needsRollback = false;

        try {
            if      (op == 'INSERT') { applySaveResults  (Database.insert(dmlRows, false),  dmlRows, dmlToInputIdx, rawRows, resp); }
            else if (op == 'UPDATE') { applySaveResults  (Database.update(dmlRows, false),  dmlRows, dmlToInputIdx, rawRows, resp); }
            else if (op == 'UPSERT') { applyUpsertResults(Database.upsert(dmlRows, false),  dmlRows, dmlToInputIdx, rawRows, resp); }
            else if (op == 'DELETE') { applyDeleteResults(Database.delete(dmlRows, false),  dmlRows, dmlToInputIdx, rawRows, resp); }

            if (rollback && !resp.errors.isEmpty()) needsRollback = true;

        } catch (Exception e) {
            needsRollback = rollback;
            resp.errors.add(topError('Unexpected DML error: ' + e.getMessage()));
        }

        if (rollback && needsRollback) {
            Database.rollback(sp);
            RowResult first = earliest(resp.errors);
            resp.errors.clear();
            resp.errors.add(first);
            resp.successes.clear();
        }

        return resp;
    }

    // ─── DML Result Helpers ───────────────────────────────────────────────────

    private static void applySaveResults(
        Database.SaveResult[] results,
        List<SObject>  dmlRows,
        List<Integer>  dmlToInputIdx,
        List<Object>   rawRows,
        Response       resp
    ) {
        for (Integer i = 0; i < results.size(); i++) {
            Integer inputIdx = dmlToInputIdx[i];
            String  rowJson  = rowJson(rawRows, inputIdx);

            if (results[i].isSuccess()) {
                RowResult ok = new RowResult();
                ok.index     = inputIdx;
                ok.inputJson = rowJson;
                ok.id        = String.valueOf(results[i].getId());
                resp.successes.add(ok);
            } else {
                RowResult er = new RowResult();
                er.index     = inputIdx;
                er.inputJson = rowJson;
                for (Database.Error de : results[i].getErrors()) {
                    er.messages.add(de.getMessage());
                    er.statusCodes.add(String.valueOf(de.getStatusCode()));
                    if (de.getFields() != null) er.fields.addAll(de.getFields());
                }
                resp.errors.add(er);
            }
        }
    }

    private static void applyUpsertResults(
        Database.UpsertResult[] results,
        List<SObject>  dmlRows,
        List<Integer>  dmlToInputIdx,
        List<Object>   rawRows,
        Response       resp
    ) {
        for (Integer i = 0; i < results.size(); i++) {
            Integer inputIdx = dmlToInputIdx[i];
            String  rowJson  = rowJson(rawRows, inputIdx);

            if (results[i].isSuccess()) {
                RowResult ok = new RowResult();
                ok.index     = inputIdx;
                ok.inputJson = rowJson;
                ok.id        = String.valueOf(results[i].getId());
                resp.successes.add(ok);
            } else {
                RowResult er = new RowResult();
                er.index     = inputIdx;
                er.inputJson = rowJson;
                for (Database.Error de : results[i].getErrors()) {
                    er.messages.add(de.getMessage());
                    er.statusCodes.add(String.valueOf(de.getStatusCode()));
                    if (de.getFields() != null) er.fields.addAll(de.getFields());
                }
                resp.errors.add(er);
            }
        }
    }

    private static void applyDeleteResults(
        Database.DeleteResult[] results,
        List<SObject>  dmlRows,
        List<Integer>  dmlToInputIdx,
        List<Object>   rawRows,
        Response       resp
    ) {
        for (Integer i = 0; i < results.size(); i++) {
            Integer inputIdx = dmlToInputIdx[i];
            String  rowJson  = rowJson(rawRows, inputIdx);

            if (results[i].isSuccess()) {
                RowResult ok = new RowResult();
                ok.index     = inputIdx;
                ok.inputJson = rowJson;
                ok.id        = String.valueOf(results[i].getId());
                resp.successes.add(ok);
            } else {
                RowResult er = new RowResult();
                er.index     = inputIdx;
                er.inputJson = rowJson;
                for (Database.Error de : results[i].getErrors()) {
                    er.messages.add(de.getMessage());
                    er.statusCodes.add(String.valueOf(de.getStatusCode()));
                    if (de.getFields() != null) er.fields.addAll(de.getFields());
                }
                resp.errors.add(er);
            }
        }
    }

    // ─── Field Type Conversion ────────────────────────────────────────────────

    private static Object convertForField(Schema.DescribeFieldResult fdr, Object rawVal) {
        if (rawVal == null) return null;
        Schema.DisplayType t = fdr.getType();

        if (t == Schema.DisplayType.Boolean) {
            if (rawVal instanceof Boolean) return rawVal;
            String s = String.valueOf(rawVal).trim().toLowerCase();
            if (s == 'true'  || s == '1' || s == 'yes') return true;
            if (s == 'false' || s == '0' || s == 'no')  return false;
            throw new IllegalArgumentException('Invalid boolean: ' + rawVal);
        }
        if (t == Schema.DisplayType.Date) {
            if (rawVal instanceof Date) return rawVal;
            return Date.valueOf(String.valueOf(rawVal).trim());
        }
        if (t == Schema.DisplayType.DateTime) {
            if (rawVal instanceof Datetime) return rawVal;
            return parseDateTime(String.valueOf(rawVal));
        }
        if (t == Schema.DisplayType.Time) {
            if (rawVal instanceof Time) return rawVal;
            return Time.valueOf(String.valueOf(rawVal).trim());
        }
        if (t == Schema.DisplayType.Integer) {
            if (rawVal instanceof Integer) return rawVal;
            if (rawVal instanceof Decimal) return ((Decimal) rawVal).intValue();
            return Integer.valueOf(String.valueOf(rawVal).trim());
        }
        if (t == Schema.DisplayType.Double) {
            if (rawVal instanceof Double) return rawVal;
            if (rawVal instanceof Decimal) return ((Decimal) rawVal).doubleValue();
            return Double.valueOf(String.valueOf(rawVal).trim());
        }
        if (t == Schema.DisplayType.Currency || t == Schema.DisplayType.Percent) {
            if (rawVal instanceof Decimal) return rawVal;
            return Decimal.valueOf(String.valueOf(rawVal).trim());
        }
        if (t == Schema.DisplayType.Reference || t == Schema.DisplayType.Id) {
            return (Id) String.valueOf(rawVal).trim();
        }
        return rawVal; // String, Picklist, TextArea, etc.
    }

    private static Datetime parseDateTime(String s) {
        // Handles ISO 8601: 2026-02-27T14:30:00Z, 2026-02-27T14:30:00.000Z, 2026-02-27 14:30:00
        String v = s.trim().replace('T', ' ');
        if (v.endsWith('Z')) v = v.left(v.length() - 1);
        Integer dot = v.indexOf('.');
        if (dot > 0) v = v.left(dot);
        Integer plus = v.indexOf('+');
        if (plus > 0) v = v.left(plus);
        Integer sp = v.indexOf(' ');
        Integer minusTz = v.lastIndexOf('-');
        if (sp > 0 && minusTz > sp) v = v.left(minusTz);
        return Datetime.valueOf(v);
    }

    // ─── Row / Error Builders ─────────────────────────────────────────────────

    private static RowResult rowError(Integer idx, String rowJson, String message) {
        RowResult r = new RowResult();
        r.index     = idx;
        r.inputJson = rowJson;
        if (message != null) r.messages.add(message);
        return r;
    }

    private static RowResult topError(String message) {
        RowResult r = new RowResult();
        r.index = -1;
        r.messages.add(message);
        return r;
    }

    private static RowResult earliest(List<RowResult> rows) {
        if (rows == null || rows.isEmpty()) return null;
        RowResult best = rows[0];
        for (RowResult r : rows) {
            if (r != null && r.index != null && best != null && best.index != null && r.index < best.index) {
                best = r;
            }
        }
        return best;
    }

    private static String rowJson(List<Object> rawRows, Integer idx) {
        if (rawRows == null || idx >= rawRows.size()) return null;
        Object row = rawRows[idx];
        return (row instanceof Map<String, Object>) ? JSON.serialize(row) : null;
    }
}
