import { LightningElement, api, track } from 'lwc';
import DynamicDML from '@salesforce/apex/wsmDynamicDMLFromJSONLWC.execute';

const PX_PER_MINUTE = 20 / 15; // 20px per 15-min block = 1.333...px per minute

export default class Wsm_calendar_time_entry_events_weekview extends LightningElement {
    @api inc_Events;
    @api inc_EventRelations;
    @api inc_ConfigJSON;

    @track weekDays = [];
    @track enrichedEventRelations = [];
    @track standaloneEvents = [];
    @track _isDarkMode = false;

    // Block drag-to-create state — DOM manipulation handles visual feedback
    _isDragging = false;
    _dragDayIndex = null;
    _dragStartBlockIndex = null;
    _dragEndBlockIndex = null;

    // Card drag-to-move state
    _isDraggingCard = false;
    _dragCardId = null;
    _dragCardDayIndex = null;
    _dragCardStartClientY = null;
    _dragCardOriginalTop = null;

    // Card resize state
    _isResizingCard = false;
    _resizeCardId = null;
    _resizeCardDayIndex = null;
    _resizeCardStartClientY = null;
    _resizeCardOriginalHeight = null;

    _boundDocMouseUp = null;

    // ─── Getters ──────────────────────────────────────────────────────────────

    get containerCssClass() {
        return this._isDarkMode
            ? 'week-view-container week-view-container--dark'
            : 'week-view-container';
    }

    get themeToggleLabel() {
        return this._isDarkMode ? 'Light Mode' : 'Dark Mode';
    }

    // ─── Lifecycle ────────────────────────────────────────────────────────────

    connectedCallback() {
        this._parseConfig();
        this._mapEventsToRelations();
        this._buildWeekDays();
        this._buildEventCards();
        // Catch mouseup even when released outside the component
        this._boundDocMouseUp = this.handleMouseUp.bind(this);
        document.addEventListener('mouseup', this._boundDocMouseUp);
    }

    disconnectedCallback() {
        document.removeEventListener('mouseup', this._boundDocMouseUp);
    }

    // ─── Preprocessing ────────────────────────────────────────────────────────

    /**
     * Reads inc_ConfigJSON for initial theme. Expected: { "theme": "dark" | "light" }
     */
    _parseConfig() {
        if (!this.inc_ConfigJSON) return;
        try {
            const config = JSON.parse(this.inc_ConfigJSON);
            if (config.theme === 'dark') this._isDarkMode = true;
        } catch (e) {
            // malformed JSON — default to light
        }
    }

    /**
     * Builds enrichedEventRelations — each EventRelation gets the full matched
     * Event object embedded on it as `.event`, keyed by EventId.
     */
    _mapEventsToRelations() {
        if (!this.inc_Events || !this.inc_EventRelations) return;

        const eventById = {};
        this.inc_Events.forEach(evt => {
            eventById[evt.Id] = evt;
        });

        this.enrichedEventRelations = this.inc_EventRelations.map(relation => ({
            ...relation,
            event: eventById[relation.EventId] || null
        }));


        this.standaloneEvents = this.inc_Events.filter(evt => {
            return !this.inc_EventRelations.some(relation =>
                relation.EventId !== evt.Id
            );
        });
    }

    /**
     * Builds weekDays — an array of 7 day objects (Sun–Sat for the current week).
     * Each day contains a timeBlocks array and an empty eventCards array.
     */
    _buildWeekDays() {
        const today = new Date();
        const startOfWeek = new Date(today);
        startOfWeek.setDate(today.getDate() - today.getDay()); // back to Sunday
        startOfWeek.setHours(0, 0, 0, 0);

        this.weekDays = Array.from({ length: 7 }, (_, dayIndex) => {
            const date = new Date(startOfWeek);
            date.setDate(startOfWeek.getDate() + dayIndex);
            const isToday = date.toDateString() === today.toDateString();

            return {
                key: `day-${dayIndex}`,
                dayIndex,
                dateIso: date.toISOString(),
                dateLabel: date.toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' }),
                isToday,
                headerCssClass: isToday ? 'day-header day-header--today' : 'day-header',
                timeBlocks: this._buildTimeBlocks(dayIndex, date),
                eventCards: []
            };
        });
    }

    /**
     * Builds a 96-element array of 15-minute time blocks for a given day.
     */
    _buildTimeBlocks(dayIndex, date) {
        const blocks = [];
        for (let hour = 0; hour < 24; hour++) {
            for (let quarterIndex = 0; quarterIndex < 4; quarterIndex++) {
                const minute = quarterIndex * 15;
                const blockIndex = hour * 4 + quarterIndex;
                const blockDate = new Date(date);
                blockDate.setHours(hour, minute, 0, 0);
                const isHourStart = minute === 0;
                const isHalfHour = minute === 30;

                blocks.push({
                    key: `day-${dayIndex}-block-${blockIndex}`,
                    dayIndex,
                    blockIndex,
                    hour,
                    minute,
                    timeIso: blockDate.toISOString(),
                    timeLabel: this._formatTime(hour, minute),
                    isHourStart,
                    isHalfHour,
                    isQuarter: minute === 15 || minute === 45,
                    cssClass: isHourStart
                        ? 'time-block time-block--hour'
                        : isHalfHour
                        ? 'time-block time-block--half'
                        : 'time-block time-block--quarter'
                });
            }
        }
        return blocks;
    }

    /**
     * Builds floating event cards for each day column.
     * - Events with no matching EventRelation → draggable + resizable cards
     * - EventRelation-backed events → display-only cards
     */
    _buildEventCards() {
        const linkedEventIds = new Set(
            (this.inc_EventRelations || []).map(er => er.EventId)
        );

        // Unlinked events — draggable and resizable
        (this.inc_Events || [])
            .filter(evt => !linkedEventIds.has(evt.Id))
            .forEach(evt => {
                const card = this._buildCardObject(evt, false);
                if (card !== null) this.weekDays[card.dayIndex].eventCards.push(card);
            });

        // EventRelation-linked events — display only
        this.enrichedEventRelations
            .filter(er => er.event)
            .forEach(er => {
                const card = this._buildCardObject(er.event, true);
                if (card !== null) this.weekDays[card.dayIndex].eventCards.push(card);
            });
    }

    _buildCardObject(evt, isRelation) {
        if (!evt || !evt.StartDateTime) return null;

        const start = new Date(evt.StartDateTime);
        const durationMinutes = evt.DurationInMinutes
            ? parseInt(evt.DurationInMinutes, 10)
            : evt.EndDateTime
            ? Math.round((new Date(evt.EndDateTime) - start) / 60000)
            : 30;
        const end = new Date(start.getTime() + durationMinutes * 60000);

        const dayIndex = this.weekDays.findIndex(day => {
            const dayDate = new Date(day.dateIso);
            return start.toDateString() === dayDate.toDateString();
        });
        if (dayIndex === -1) return null; // event not in this week

        const startMinutes = start.getHours() * 60 + start.getMinutes();
        const topPx = startMinutes * PX_PER_MINUTE;
        const heightPx = Math.max(20, durationMinutes * PX_PER_MINUTE);

        return {
            key: `card-${evt.Id}`,
            eventId: evt.Id,
            title: evt.Subject || '(No Subject)',
            topPx,
            heightPx,
            style: `top: ${topPx}px; height: ${heightPx}px;`,
            dayIndex,
            isRelation,
            isDraggable: !isRelation,
            cssClass: isRelation
                ? 'event-card event-card--relation'
                : 'event-card event-card--draggable',
            startDatetime: evt.StartDateTime,
            endDatetime: end.toISOString(),
            durationMinutes
        };
    }

    // ─── Theme Toggle ────────────────────────────────────────────────────────

    handleThemeToggle() {
        this._isDarkMode = !this._isDarkMode;
    }

    // ─── Block Drag to Create ────────────────────────────────────────────────

    handleMouseDown(event) {
        event.preventDefault();
        const { dayIndex, blockIndex } = event.currentTarget.dataset;
        this._isDragging = true;
        this._dragDayIndex = parseInt(dayIndex, 10);
        this._dragStartBlockIndex = parseInt(blockIndex, 10);
        this._dragEndBlockIndex = parseInt(blockIndex, 10);
        this._highlightDragRange(this._dragDayIndex, this._dragStartBlockIndex, this._dragEndBlockIndex);
    }

    // ─── Card Drag to Move ───────────────────────────────────────────────────

    handleCardMouseDown(event) {
        event.preventDefault();
        event.stopPropagation();

        const eventId = event.currentTarget.dataset.eventId;
        const dayIndex = parseInt(event.currentTarget.dataset.dayIndex, 10);
        const cardData = this.weekDays[dayIndex].eventCards.find(c => c.eventId === eventId);
        if (!cardData || !cardData.isDraggable) return;

        this._isDraggingCard = true;
        this._dragCardId = eventId;
        this._dragCardDayIndex = dayIndex;
        this._dragCardStartClientY = event.clientY;
        this._dragCardOriginalTop = cardData.topPx;

        event.currentTarget.style.opacity = '0.75';
        event.currentTarget.style.cursor = 'grabbing';
    }

    // ─── Card Resize ─────────────────────────────────────────────────────────

    handleResizeMouseDown(event) {
        event.preventDefault();
        event.stopPropagation(); // prevent card drag from firing

        const eventId = event.currentTarget.dataset.eventId;
        const dayIndex = parseInt(event.currentTarget.dataset.dayIndex, 10);
        const cardData = this.weekDays[dayIndex].eventCards.find(c => c.eventId === eventId);
        if (!cardData) return;

        this._isResizingCard = true;
        this._resizeCardId = eventId;
        this._resizeCardDayIndex = dayIndex;
        this._resizeCardStartClientY = event.clientY;
        this._resizeCardOriginalHeight = cardData.heightPx;
    }

    // ─── Unified Mouse Move ──────────────────────────────────────────────────

    handleMouseMove(event) {
        if (this._isDraggingCard) {
            this._handleCardDragMove(event);
            return;
        }
        if (this._isResizingCard) {
            this._handleCardResizeMove(event);
            return;
        }
        if (!this._isDragging) return;

        const block = event.target.closest('[data-block-index]');
        if (!block) return;
        const currentDay = parseInt(block.dataset.dayIndex, 10);
        const currentBlock = parseInt(block.dataset.blockIndex, 10);
        if (currentDay !== this._dragDayIndex) return;
        if (currentBlock === this._dragEndBlockIndex) return;
        this._dragEndBlockIndex = currentBlock;
        this._highlightDragRange(this._dragDayIndex, this._dragStartBlockIndex, currentBlock);
    }

    _handleCardDragMove(event) {
        const deltaY = event.clientY - this._dragCardStartClientY;
        const newTop = Math.max(0, this._dragCardOriginalTop + deltaY);
        const cardEl = this.template.querySelector(`.event-card[data-event-id="${this._dragCardId}"]`);
        if (cardEl) cardEl.style.top = newTop + 'px';
    }

    _handleCardResizeMove(event) {
        const deltaY = event.clientY - this._resizeCardStartClientY;
        const newHeight = Math.max(20, this._resizeCardOriginalHeight + deltaY);
        const cardEl = this.template.querySelector(`.event-card[data-event-id="${this._resizeCardId}"]`);
        if (cardEl) cardEl.style.height = newHeight + 'px';
    }

    // ─── Unified Mouse Up ────────────────────────────────────────────────────

    handleMouseUp() {
        if (this._isDraggingCard) {
            this._finalizeCardDrag();
            return;
        }
        if (this._isResizingCard) {
            this._finalizeCardResize();
            return;
        }
        if (!this._isDragging) return;

        const dayIndex = this._dragDayIndex;
        const startBlock = Math.min(this._dragStartBlockIndex, this._dragEndBlockIndex);
        const endBlock   = Math.max(this._dragStartBlockIndex, this._dragEndBlockIndex);

        const dayData = this.weekDays[dayIndex];
        const startTimeIso = dayData.timeBlocks[startBlock].timeIso;
        const endBlockDate = new Date(dayData.timeBlocks[endBlock].timeIso);
        endBlockDate.setMinutes(endBlockDate.getMinutes() + 15);
        const endTimeIso = endBlockDate.toISOString();

        this._clearDragHighlights();
        this._isDragging = false;
        this._dragDayIndex = null;
        this._dragStartBlockIndex = null;
        this._dragEndBlockIndex = null;

        this.dispatchEvent(new CustomEvent('newEventRequest', {
            detail: { startTimeIso, endTimeIso, dayIndex },
            bubbles: true
        }));
    }

    _finalizeCardDrag() {
        const eventId = this._dragCardId;
        const dayIndex = this._dragCardDayIndex;
        const cardEl = this.template.querySelector(`.event-card[data-event-id="${eventId}"]`);

        // Snap to nearest 15-min block
        const rawTop = cardEl ? parseFloat(cardEl.style.top) : this._dragCardOriginalTop;
        const snappedMinutes = Math.round(rawTop / PX_PER_MINUTE / 15) * 15;
        const snappedTop = snappedMinutes * PX_PER_MINUTE;

        if (cardEl) {
            cardEl.style.top = snappedTop + 'px';
            cardEl.style.opacity = '1';
            cardEl.style.cursor = '';
        }

        const cardIndex = this.weekDays[dayIndex].eventCards.findIndex(c => c.eventId === eventId);
        if (cardIndex > -1) {
            const card = this.weekDays[dayIndex].eventCards[cardIndex];
            const dayDate = new Date(this.weekDays[dayIndex].dateIso);
            const newStart = new Date(dayDate);
            newStart.setHours(Math.floor(snappedMinutes / 60), snappedMinutes % 60, 0, 0);
            const newEnd = new Date(newStart.getTime() + card.durationMinutes * 60000);

            const updatedCard = {
                ...card,
                topPx: snappedTop,
                style: `top: ${snappedTop}px; height: ${card.heightPx}px;`,
                startDatetime: newStart.toISOString(),
                endDatetime: newEnd.toISOString()
            };
            const newCards = [...this.weekDays[dayIndex].eventCards];
            newCards[cardIndex] = updatedCard;
            this.weekDays[dayIndex].eventCards = newCards;

            this._updateEventRecord(eventId, newStart.toISOString(), newEnd.toISOString());
        }

        this._isDraggingCard = false;
        this._dragCardId = null;
        this._dragCardDayIndex = null;
        this._dragCardStartClientY = null;
        this._dragCardOriginalTop = null;
    }

    _finalizeCardResize() {
        const eventId = this._resizeCardId;
        const dayIndex = this._resizeCardDayIndex;
        const cardEl = this.template.querySelector(`.event-card[data-event-id="${eventId}"]`);

        // Snap to nearest 15-min block (min 15 min)
        const rawHeight = cardEl ? parseFloat(cardEl.style.height) : this._resizeCardOriginalHeight;
        const snappedMinutes = Math.max(15, Math.round(rawHeight / PX_PER_MINUTE / 15) * 15);
        const snappedHeight = snappedMinutes * PX_PER_MINUTE;

        if (cardEl) cardEl.style.height = snappedHeight + 'px';

        const cardIndex = this.weekDays[dayIndex].eventCards.findIndex(c => c.eventId === eventId);
        if (cardIndex > -1) {
            const card = this.weekDays[dayIndex].eventCards[cardIndex];
            const newEnd = new Date(new Date(card.startDatetime).getTime() + snappedMinutes * 60000);

            const updatedCard = {
                ...card,
                heightPx: snappedHeight,
                durationMinutes: snappedMinutes,
                style: `top: ${card.topPx}px; height: ${snappedHeight}px;`,
                endDatetime: newEnd.toISOString()
            };
            const newCards = [...this.weekDays[dayIndex].eventCards];
            newCards[cardIndex] = updatedCard;
            this.weekDays[dayIndex].eventCards = newCards;

            this._updateEventRecord(eventId, card.startDatetime, newEnd.toISOString());
        }

        this._isResizingCard = false;
        this._resizeCardId = null;
        this._resizeCardDayIndex = null;
        this._resizeCardStartClientY = null;
        this._resizeCardOriginalHeight = null;
    }

    async _updateEventRecord(eventId, startDatetime, endDatetime) {
        const records = [{ Id: eventId, StartDateTime: startDatetime, EndDateTime: endDatetime }];
        try {
            const result = await DynamicDML({
                objectApiName: 'Event',
                operation: 'Update',
                continueOnError: false,
                recordsJson: JSON.stringify(records)
            });
            if (result.errors && result.errors.length > 0) {
                console.error('WSM Calendar — Event update error:', JSON.stringify(result.errors));
            }
        } catch (error) {
            console.error('WSM Calendar — _updateEventRecord failed:', JSON.stringify(error));
        }
    }

    // ─── Cancel (mouse leaves component) ─────────────────────────────────────

    handleDragCancel() {
        if (this._isDraggingCard) {
            const cardEl = this.template.querySelector(`.event-card[data-event-id="${this._dragCardId}"]`);
            if (cardEl) {
                cardEl.style.top = this._dragCardOriginalTop + 'px';
                cardEl.style.opacity = '1';
                cardEl.style.cursor = '';
            }
            this._isDraggingCard = false;
            this._dragCardId = null;
            this._dragCardDayIndex = null;
            this._dragCardStartClientY = null;
            this._dragCardOriginalTop = null;
            return;
        }
        if (this._isResizingCard) {
            const cardEl = this.template.querySelector(`.event-card[data-event-id="${this._resizeCardId}"]`);
            if (cardEl) cardEl.style.height = this._resizeCardOriginalHeight + 'px';
            this._isResizingCard = false;
            this._resizeCardId = null;
            this._resizeCardDayIndex = null;
            this._resizeCardStartClientY = null;
            this._resizeCardOriginalHeight = null;
            return;
        }
        if (!this._isDragging) return;
        this._clearDragHighlights();
        this._isDragging = false;
        this._dragDayIndex = null;
        this._dragStartBlockIndex = null;
        this._dragEndBlockIndex = null;
    }

    // ─── Drag Helpers ────────────────────────────────────────────────────────

    _highlightDragRange(dayIndex, startBlock, endBlock) {
        this._clearDragHighlights();
        const min = Math.min(startBlock, endBlock);
        const max = Math.max(startBlock, endBlock);
        const dayCols = this.template.querySelectorAll('.day-col');
        if (!dayCols[dayIndex]) return;
        const blocks = dayCols[dayIndex].querySelectorAll('.time-block');
        for (let i = min; i <= max; i++) {
            if (blocks[i]) blocks[i].classList.add('time-block--drag');
        }
    }

    _clearDragHighlights() {
        this.template.querySelectorAll('.time-block--drag').forEach(el => {
            el.classList.remove('time-block--drag');
        });
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    _formatTime(hour, minute) {
        const period = hour < 12 ? 'AM' : 'PM';
        const displayHour = hour % 12 || 12;
        const displayMinute = minute.toString().padStart(2, '0');
        return `${displayHour}:${displayMinute} ${period}`;
    }
}
