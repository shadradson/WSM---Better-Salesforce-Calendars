# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**WSM Better Salesforce Calendar** — A Salesforce DX project for building an enhanced calendar solution. The default target org is **Royal Personal Training Production**. Source API version: **65.0**.

Source lives under `force-app/main/default/` with subdirectories for `lwc/` (Lightning Web Components) and `aura/` (Aura components).

## Deployment (MCP Tools — Primary Workflow)

This project uses custom MCP tools for deploying to Salesforce orgs. These are the preferred deployment mechanism over `sf` CLI commands.

**Available org keys:** `jj_best`, `agents_alliance`, `advocate`, `texicare`, `achieva`, `american_nuts`, `biowerx`, `center_oak`, `higginbotham`, `law_guys`, `levo`, `lotus`, `power_of_zero`, `premium_alloys`, `pure`, `safari_circuits`, `samaritan`, `grad_guard`

| Task | MCP Tool |
|------|----------|
| Deploy Apex class | `salesforce_deploy_apex` |
| Create/version a Flow | `salesforce_create_flow` |
| Create a custom field | `salesforce_create_field` |
| Set field-level security | `salesforce_set_field_permissions` |
| Query org data (SOQL) | `salesforce_soql` |
| Query metadata (Tooling API) | `salesforce_tooling_query` |

## Naming Conventions

All WSM-built metadata must follow this naming scheme:

- **Label format:** `WSM - TYPE - Object: Description`
- **API Name format:** `WSM_TYPE_Object_Description`
- **Flow types:** `RTF` (Record-Triggered), `ALF` (Autolaunched), `SCR` (Screen Flow), `AI` (AI-related)

Examples:
- Label: `WSM - RTF - Account: Before Save Flow`
- API Name: `WSM_RTF_Account_Before_Save_Flow`

## Variable Names

When making variable names in Lightning Web Component (LWC) JS / CSS:
- **JavaScript:** `camelCase`
- **CSS:** `kebab-case`
- **`@api` LWC Input Variables:** `inc_VariableName` (inc = incoming)
- **`@api` LWC Output Variables:** `out_VariableName` (out = output)

## Flow Versioning

When deploying a new version of an existing flow:
1. Query the current max version: `SELECT MAX(VersionNumber) FROM Flow WHERE Definition.DeveloperName = 'Your_Flow_Api_Name'`
2. Use `FullName: "Your_Flow_Api_Name-{max+1}"` in the payload
3. Never include `DefinitionId` in flow payloads

## sf CLI Commands (Alternative)

```bash
# Pull metadata from org
sf project retrieve start --target-org "Royal Personal Training Production"

# Push local source to org
sf project deploy start --target-org "Royal Personal Training Production"

# Run Apex tests
sf apex run test --target-org "Royal Personal Training Production" --test-level RunLocalTests

# Open the org in browser
sf org open --target-org "Royal Personal Training Production"
```

## Project Structure

```
force-app/main/default/
  lwc/          # Lightning Web Components
  aura/         # Aura components
manifest/
  package.xml   # Covers: ApexClass, ApexTrigger, LWC, Aura, StaticResource, etc.
config/
  project-scratch-def.json   # Scratch org definition (Developer edition)
```
