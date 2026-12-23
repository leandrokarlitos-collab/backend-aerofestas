(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.EventReservations = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const json = (v, fallback) => { try { return typeof v === 'string' ? JSON.parse(v) : (v || fallback); } catch { return fallback; } };
    const TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
    const active = e => !!e && e.eventType !== 'meeting' && e.status !== 'cancelado' && e.paymentStatus !== 'Cancelado';
    const overlap = (a, b) => a.start < b.end && b.start < a.end;

    function fmtDM(iso) {
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
        return m ? `${m[3]}/${m[2]}` : (iso || '—');
    }

    function isContinuousTimeSlotsValue(value) {
        if (!value) return false;
        const parsed = typeof value === 'string' ? json(value, null) : value;
        return !!(parsed && !Array.isArray(parsed) && typeof parsed === 'object' && parsed.mode === 'continuous');
    }

    function isContinuousMultiDay(e) {
        if (!e || !e.date || !e.endDate || e.endDate <= e.date) return false;
        if (isContinuousTimeSlotsValue(e.timeSlots)) return true;
        return parseTimeSlots(e.timeSlots).length === 0 && !!(e.startTime && e.endTime && e.endTime <= e.startTime);
    }

    function parseTimeSlots(value) {
        if (!value) return [];
        const raw = json(value, null);
        if (!Array.isArray(raw)) return [];
        return raw
            .map(s => ({
                startTime: typeof s?.startTime === 'string' ? s.startTime.trim() : '',
                endTime: typeof s?.endTime === 'string' ? s.endTime.trim() : ''
            }))
            .filter(s => s.startTime || s.endTime);
    }

    // Normaliza e valida uma lista de blocos de horário escalonado (ou período contínuo multi-dia).
    // Regra de envelope contínuo: startTime = 1º início, endTime = último término.
    // Quando há apenas 1 bloco (ou nenhum), timeSlots fica null para manter o banco limpo e retrocompatível.
    function normalizeTimeSlots(rawSlots, fallbackStart, fallbackEnd, options = {}) {
        const allowContinuous = !!(options && options.allowContinuous);
        const explicitContinuous = isContinuousTimeSlotsValue(rawSlots) || !!(options && options.continuous === true);

        if (rawSlots === undefined && !explicitContinuous) {
            return { handled: false, startTime: fallbackStart, endTime: fallbackEnd, timeSlots: undefined, slots: [], isContinuous: false, error: null };
        }
        let list;
        if (isContinuousTimeSlotsValue(rawSlots) || rawSlots === null || rawSlots === '' || rawSlots === undefined) {
            const st = String(fallbackStart || '').trim();
            const et = String(fallbackEnd || '').trim();
            list = (st || et) ? [{ startTime: st, endTime: et }] : [];
        } else {
            const parsed = typeof rawSlots === 'string' ? json(rawSlots, '__INVALID__') : rawSlots;
            if (!Array.isArray(parsed)) {
                return { handled: true, error: 'Formato de horários escalonados inválido.' };
            }
            list = parsed
                .map(s => ({
                    startTime: typeof s?.startTime === 'string' ? s.startTime.trim() : '',
                    endTime: typeof s?.endTime === 'string' ? s.endTime.trim() : ''
                }))
                .filter(s => s.startTime || s.endTime);
        }

        if (list.length === 0) {
            return { handled: true, startTime: null, endTime: null, timeSlots: null, slots: [], isContinuous: false, error: null };
        }

        if (allowContinuous && list.length === 1 && (explicitContinuous || (list[0].startTime && list[0].endTime && list[0].endTime <= list[0].startTime))) {
            const { startTime, endTime } = list[0];
            if (!startTime || !endTime) {
                return { handled: true, error: 'Preencha o horário de início (1º dia) e de término (último dia).' };
            }
            if (!TIME_HHMM_RE.test(startTime) || !TIME_HHMM_RE.test(endTime)) {
                return { handled: true, error: 'Formato de horário inválido.' };
            }
            return {
                handled: true,
                startTime,
                endTime,
                timeSlots: JSON.stringify({ mode: 'continuous' }),
                slots: [{ startTime, endTime }],
                isContinuous: true,
                error: null
            };
        }

        for (let i = 0; i < list.length; i++) {
            const { startTime, endTime } = list[i];
            if (!startTime || !endTime) {
                return { handled: true, error: `Preencha o início e o término do ${i + 1}º horário.` };
            }
            if (!TIME_HHMM_RE.test(startTime) || !TIME_HHMM_RE.test(endTime)) {
                return { handled: true, error: `Formato de horário inválido no ${i + 1}º período.` };
            }
            if (endTime <= startTime) {
                return { handled: true, error: `O término do ${i + 1}º horário (${startTime} às ${endTime}) deve ser após o início.` };
            }
        }

        const sorted = list.slice().sort((a, b) => a.startTime.localeCompare(b.startTime) || a.endTime.localeCompare(b.endTime));
        for (let i = 1; i < sorted.length; i++) {
            if (sorted[i].startTime < sorted[i - 1].endTime) {
                return {
                    handled: true,
                    error: `Os horários escalonados (${sorted[i - 1].startTime}–${sorted[i - 1].endTime} e ${sorted[i].startTime}–${sorted[i].endTime}) não podem se sobrepor.`
                };
            }
        }

        return {
            handled: true,
            startTime: sorted[0].startTime,
            endTime: sorted[sorted.length - 1].endTime,
            timeSlots: sorted.length > 1 ? JSON.stringify(sorted) : null,
            slots: sorted,
            isContinuous: false,
            error: null
        };
    }

    function getEffectiveTimeSlots(e, dateStr) {
        if (!e) return { slots: [], startTime: '', endTime: '', isOverridden: false, isStaggered: false, isContinuous: false };
        const overrides = dateStr ? json(e.dateOverrides, {}) : null;
        const o = (overrides && dateStr) ? overrides[dateStr] : null;
        const hasOverrideTime = !!(o && ((Array.isArray(o.timeSlots) && o.timeSlots.length > 0) || o.startTime || o.endTime));

        if (!hasOverrideTime && isContinuousMultiDay(e)) {
            const st = e.startTime || '';
            const et = e.endTime || '';
            return {
                slots: (st || et) ? [{ startTime: st, endTime: et }] : [],
                startTime: st,
                endTime: et,
                isOverridden: false,
                isStaggered: false,
                isContinuous: true
            };
        }

        let slots;
        if (hasOverrideTime) {
            const ovSlots = parseTimeSlots(o.timeSlots);
            if (ovSlots.length > 0) {
                slots = ovSlots;
            } else {
                const st = o.startTime || e.startTime || '';
                const et = o.endTime || e.endTime || '';
                slots = (st || et) ? [{ startTime: st, endTime: et }] : [];
            }
        } else {
            const baseSlots = parseTimeSlots(e.timeSlots);
            if (baseSlots.length > 0) {
                slots = baseSlots;
            } else if (e.startTime || e.endTime) {
                slots = [{ startTime: e.startTime || '', endTime: e.endTime || '' }];
            } else {
                slots = [];
            }
        }

        const sorted = slots.length > 1
            ? slots.slice().sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''))
            : slots;
        return {
            slots: sorted,
            startTime: sorted[0]?.startTime || '',
            endTime: sorted[sorted.length - 1]?.endTime || '',
            isOverridden: hasOverrideTime,
            isStaggered: sorted.length > 1,
            isContinuous: false
        };
    }

    function formatTimeSlots(slotsOrEvent, style = 'short', dateStr = null) {
        if (slotsOrEvent && !Array.isArray(slotsOrEvent) && isContinuousMultiDay(slotsOrEvent)) {
            const eff = getEffectiveTimeSlots(slotsOrEvent, dateStr);
            if (!eff.isOverridden) {
                const e = slotsOrEvent;
                const st = e.startTime || '—';
                const et = e.endTime || '—';
                if (dateStr) {
                    if (dateStr === e.date) return `Início às ${st} (até ${fmtDM(e.endDate)} às ${et})`;
                    if (dateStr === e.endDate) return `Até às ${et} (desde ${fmtDM(e.date)} às ${st})`;
                    return `Contínuo (${fmtDM(e.date)} ${st} → ${fmtDM(e.endDate)} ${et})`;
                }
                if (style === 'contract') {
                    return `com início em ${fmtDM(e.date)} às ${st} e término em ${fmtDM(e.endDate)} às ${et}`;
                }
                if (style === 'compact') {
                    return `${fmtDM(e.date)} ${st} → ${fmtDM(e.endDate)} ${et}`;
                }
                return `${fmtDM(e.date)} às ${st} até ${fmtDM(e.endDate)} às ${et}`;
            }
        }

        const slots = Array.isArray(slotsOrEvent)
            ? slotsOrEvent
            : getEffectiveTimeSlots(slotsOrEvent, dateStr).slots;
        const valid = (slots || []).filter(s => s && (s.startTime || s.endTime));
        if (!valid.length) return '';

        if (style === 'compact') {
            return valid.map(s => (s.startTime && s.endTime ? `${s.startTime}–${s.endTime}` : (s.startTime || s.endTime))).join(' / ');
        }
        if (style === 'contract') {
            const parts = valid.map(s => `das ${s.startTime || '—'} às ${s.endTime || '—'}`);
            if (parts.length === 1) return parts[0];
            if (parts.length === 2) return `${parts[0]} e ${parts[1]}`;
            return `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}`;
        }
        return valid.map(s => `${s.startTime || '—'} às ${s.endTime || '—'}`).join(' · ');
    }

    function toMinutesHHMM(hhmm) {
        if (!TIME_HHMM_RE.test(String(hhmm || '').trim())) return null;
        const [h, m] = String(hhmm).trim().split(':').map(Number);
        return h * 60 + m;
    }

    function normalizeItemTimeWindow(rawStart, rawEnd) {
        const startTime = typeof rawStart === 'string' ? rawStart.trim() : '';
        const endTime = typeof rawEnd === 'string' ? rawEnd.trim() : '';
        if (!startTime && !endTime) {
            return { startTime: null, endTime: null, error: null };
        }
        if (!startTime || !endTime) {
            return {
                startTime: null,
                endTime: null,
                error: 'Preencha o início e o término do horário do brinquedo (ou deixe ambos vazios para usar o horário do evento).'
            };
        }
        if (!TIME_HHMM_RE.test(startTime) || !TIME_HHMM_RE.test(endTime)) {
            return { startTime: null, endTime: null, error: 'Formato de horário do brinquedo inválido.' };
        }
        if (endTime <= startTime) {
            return {
                startTime: null,
                endTime: null,
                error: `O término do horário do brinquedo (${startTime} às ${endTime}) deve ser após o início.`
            };
        }
        return { startTime, endTime, error: null };
    }

    function hasCustomItemTime(item) {
        if (!item) return false;
        const st = typeof item.startTime === 'string' ? item.startTime.trim() : '';
        const et = typeof item.endTime === 'string' ? item.endTime.trim() : '';
        return !!(TIME_HHMM_RE.test(st) && TIME_HHMM_RE.test(et) && et > st);
    }

    function formatItemTimeWindow(item, style = 'short') {
        if (!hasCustomItemTime(item)) return '';
        const st = item.startTime.trim();
        const et = item.endTime.trim();
        if (style === 'compact') return `${st}–${et}`;
        if (style === 'contract') return `das ${st} às ${et}`;
        return `${st} às ${et}`;
    }

    function hasEventItemSchedules(e, dateStr = null) {
        if (!e) return false;
        const overrides = json(e.dateOverrides, {});
        const hasDayItems = !!(dateStr && overrides && Array.isArray(overrides[dateStr]?.items));
        const dayItems = hasDayItems ? overrides[dateStr].items : (e.items || e.toys || []);
        if (dayItems.some(hasCustomItemTime)) return true;
        if (!dateStr && overrides && typeof overrides === 'object') {
            for (const ov of Object.values(overrides)) {
                if (Array.isArray(ov?.items) && ov.items.some(hasCustomItemTime)) return true;
            }
        }
        const ext = !hasDayItems ? (e.externalRentals || []) : [];
        return ext.some(hasCustomItemTime);
    }

    function getDisplayTimeBounds(e, dateStr = null) {
        if (!e) return { startTime: '', endTime: '', hasItemSchedules: false, allItemsCustom: false };
        const eff = getEffectiveTimeSlots(e, dateStr);
        if (eff.isContinuous) {
            return {
                startTime: eff.startTime,
                endTime: eff.endTime,
                hasItemSchedules: hasEventItemSchedules(e, dateStr),
                allItemsCustom: false
            };
        }
        const overrides = json(e.dateOverrides, {});
        const hasDayItems = !!(dateStr && overrides && Array.isArray(overrides[dateStr]?.items));
        const dayItems = hasDayItems ? overrides[dateStr].items : (e.items || e.toys || []);
        const ext = !hasDayItems ? (e.externalRentals || []) : [];
        const allItems = [...dayItems, ...ext];
        const customItems = allItems.filter(hasCustomItemTime);
        if (!customItems.length) {
            return {
                startTime: eff.startTime,
                endTime: eff.endTime,
                hasItemSchedules: false,
                allItemsCustom: false
            };
        }
        const allItemsCustom = allItems.length > 0 && customItems.length === allItems.length;
        const starts = customItems.map(i => i.startTime.trim());
        const ends = customItems.map(i => i.endTime.trim());
        if (!allItemsCustom) {
            if (eff.startTime) starts.push(eff.startTime);
            if (eff.endTime) ends.push(eff.endTime);
        }
        starts.sort();
        ends.sort();
        return {
            startTime: starts[0] || eff.startTime || '',
            endTime: ends[ends.length - 1] || eff.endTime || '',
            hasItemSchedules: true,
            allItemsCustom
        };
    }

    function computeSlotsDurationMinutes(slotsOrEvent) {
        const slots = Array.isArray(slotsOrEvent)
            ? slotsOrEvent
            : getEffectiveTimeSlots(slotsOrEvent).slots;
        let total = 0;
        for (const s of (slots || [])) {
            const st = toMinutesHHMM(s && s.startTime);
            const et = toMinutesHHMM(s && s.endTime);
            if (st !== null && et !== null && et > st) {
                total += et - st;
            }
        }
        return total;
    }

    function computeEventActiveDurationMinutes(e) {
        if (!e) return 0;
        if (!hasEventItemSchedules(e)) return computeSlotsDurationMinutes(e);
        const eff = getEffectiveTimeSlots(e);
        const allItems = [...(e.items || e.toys || []), ...(e.externalRentals || [])];
        const ranges = [];
        let needsEventSlots = false;
        for (const item of allItems) {
            if (hasCustomItemTime(item)) {
                const st = toMinutesHHMM(item.startTime);
                const et = toMinutesHHMM(item.endTime);
                if (st !== null && et !== null && et > st) ranges.push([st, et]);
            } else {
                needsEventSlots = true;
            }
        }
        if (needsEventSlots || ranges.length === 0) {
            for (const s of eff.slots) {
                const st = toMinutesHHMM(s && s.startTime);
                const et = toMinutesHHMM(s && s.endTime);
                if (st !== null && et !== null && et > st) ranges.push([st, et]);
            }
        }
        if (!ranges.length) return 0;
        ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        let total = 0;
        let [curS, curE] = ranges[0];
        for (let i = 1; i < ranges.length; i++) {
            const [s, en] = ranges[i];
            if (s <= curE) {
                if (en > curE) curE = en;
            } else {
                total += curE - curS;
                curS = s;
                curE = en;
            }
        }
        total += curE - curS;
        return total;
    }

    function formatDurationPT(minutes) {
        const m = Math.max(0, Math.round(Number(minutes) || 0));
        const h = Math.floor(m / 60);
        const min = m % 60;
        if (h === 0) return `${min}min`;
        if (min === 0) return `${h}h`;
        return `${h}h${String(min).padStart(2, '0')}`;
    }

    function days(start, end) {
        const out = [];
        const d = new Date(start + 'T00:00:00Z');
        while (Number.isFinite(+d) && out.length < 3700) {
            const iso = d.toISOString().slice(0, 10);
            if (iso > end) break;
            out.push(iso);
            d.setUTCDate(d.getUTCDate() + 1);
        }
        return out;
    }

    const quantities = items => (items || []).reduce((map, item) => {
        const id = item.toyId || item.toy?.id || item.id;
        if (id !== undefined && id !== null && id !== '') {
            map[id] = (map[id] || 0) + Number(item.quantity || 1);
        }
        return map;
    }, {});

    function buildDayIntervals(day, defaultStart, defaultEnd, dayItems, extRentals) {
        const list = Array.isArray(dayItems) ? dayItems : [];
        const ext = Array.isArray(extRentals) ? extRentals : [];
        const byWindow = new Map();
        const addToWindow = (start, end, toyId, qty) => {
            const key = `${start}|${end}`;
            let entry = byWindow.get(key);
            if (!entry) {
                entry = { start, end, quantities: {} };
                byWindow.set(key, entry);
            }
            if (toyId !== undefined && toyId !== null && toyId !== '') {
                entry.quantities[toyId] = (entry.quantities[toyId] || 0) + qty;
            }
        };

        for (const item of list) {
            const id = item.toyId || item.toy?.id || item.id;
            const qty = Number(item.quantity || 1);
            if (hasCustomItemTime(item)) {
                addToWindow(`${day}T${item.startTime.trim()}`, `${day}T${item.endTime.trim()}`, id, qty);
            } else {
                addToWindow(`${day}T${defaultStart}`, `${day}T${defaultEnd}`, id, qty);
            }
        }

        for (const r of ext) {
            if (hasCustomItemTime(r)) {
                addToWindow(`${day}T${r.startTime.trim()}`, `${day}T${r.endTime.trim()}`, null, 0);
            }
        }

        if (byWindow.size === 0) {
            return [{ start: `${day}T${defaultStart}`, end: `${day}T${defaultEnd}`, quantities: {} }];
        }

        return Array.from(byWindow.values())
            .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    }

    function localIntervals(e) {
        if (!active(e) || !e.date) return [];
        const overrides = json(e.dateOverrides, {});
        const excluded = json(e.excludedDates, []);
        const base = e.items || e.toys || [];
        const extBase = e.externalRentals || [];
        const activeDays = days(e.date, e.endDate || e.date).filter(d => !excluded.includes(d));
        const out = [];
        if (isContinuousMultiDay(e) && activeDays.length >= 2) {
            activeDays.forEach((day, idx) => {
                const o = overrides[day];
                const hasOvTime = !!(o && ((Array.isArray(o.timeSlots) && o.timeSlots.length > 0) || o.startTime || o.endTime));
                let defaultStart, defaultEnd;
                if (hasOvTime) {
                    const eff = getEffectiveTimeSlots(e, day);
                    defaultStart = eff.startTime || '00:00';
                    defaultEnd = eff.endTime || '24:00';
                } else {
                    defaultStart = idx === 0 ? (e.startTime || '00:00') : '00:00';
                    defaultEnd = idx === activeDays.length - 1 ? (e.endTime || '24:00') : '24:00';
                }
                const hasOvItems = !!(o && Array.isArray(o.items));
                for (const interval of buildDayIntervals(day, defaultStart, defaultEnd, hasOvItems ? o.items : base, hasOvItems ? [] : extBase)) {
                    out.push(interval);
                }
            });
            return out;
        }
        for (const day of activeDays) {
            const o = overrides[day];
            const eff = getEffectiveTimeSlots(e, day);
            const hasOvItems = !!(o && Array.isArray(o.items));
            for (const interval of buildDayIntervals(day, eff.startTime || '00:00', eff.endTime || '24:00', hasOvItems ? o.items : base, hasOvItems ? [] : extBase)) {
                out.push(interval);
            }
        }
        return out;
    }

    function eventPeakQuantities(e) {
        if (!active(e) || !e.date) return {};
        const local = localIntervals(e);
        const ids = new Set();
        for (const li of local) {
            for (const id in li.quantities) ids.add(id);
        }
        const qty = {};
        for (const id of ids) {
            const peak = peakFromIntervalList(id, null, local);
            if (peak > 0) qty[id] = peak;
        }
        return qty;
    }

    function intervals(e) {
        if (!active(e) || !e.date) return [];
        if (e.departureAt && e.availableAt) {
            return [{ start: e.departureAt, end: e.availableAt, quantities: eventPeakQuantities(e) }];
        }
        return localIntervals(e);
    }

    function peakFromIntervalList(toyId, request, list) {
        const points = [];
        for (const i of list) {
            if (request && !overlap(request, i)) continue;
            const qty = i.quantities[toyId] || 0;
            if (!qty) continue;
            const start = request ? (i.start > request.start ? i.start : request.start) : i.start;
            const end = request ? (i.end < request.end ? i.end : request.end) : i.end;
            points.push([start, qty]);
            points.push([end, -qty]);
        }
        points.sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);
        let current = 0, peak = 0;
        for (const [, delta] of points) { current += delta; peak = Math.max(peak, current); }
        return peak;
    }

    // Carga embarcada consolidada para uma rota (pico simultâneo entre paradas, sem somar paradas em horários distintos)
    function routeCargo(routeEvents) {
        const activeEvents = (routeEvents || []).filter(active);
        const allLocal = [];
        const cargo = {};
        for (const ev of activeEvents) {
            const evPeak = eventPeakQuantities(ev);
            for (const id in evPeak) cargo[id] = Math.max(cargo[id] || 0, evPeak[id]);
            for (const li of localIntervals(ev)) allLocal.push(li);
        }
        for (const id in cargo) {
            cargo[id] = Math.max(cargo[id], peakFromIntervalList(id, null, allLocal));
        }
        return cargo;
    }

    function routeInterval(routeEvents, boundsOverride) {
        const activeEvents = (routeEvents || []).filter(active);
        if (!activeEvents.length) return [];
        let start = boundsOverride?.departureAt || null;
        let end = boundsOverride?.availableAt || null;
        for (const ev of activeEvents) {
            if (ev.departureAt && (!start || ev.departureAt < start)) start = ev.departureAt;
            if (ev.availableAt && (!end || ev.availableAt > end)) end = ev.availableAt;
        }
        if (!start || !end) {
            const out = [];
            for (const ev of activeEvents) for (const i of intervals(ev)) out.push(i);
            return out;
        }
        return [{ start, end, quantities: routeCargo(activeEvents) }];
    }

    function effectiveIntervals(events, sameRouteId) {
        const out = [];
        const routeGroups = new Map();
        const targetRoute = sameRouteId != null && sameRouteId !== '' ? String(sameRouteId) : null;

        for (const ev of (events || [])) {
            if (!active(ev)) continue;
            if (ev.routeId != null && ev.routeId !== '') {
                const key = String(ev.routeId);
                if (targetRoute && key === targetRoute) {
                    // Parada irmã da mesma rota: só bloqueia se coincidir no horário real do evento
                    for (const li of localIntervals(ev)) out.push(li);
                } else {
                    if (!routeGroups.has(key)) routeGroups.set(key, []);
                    routeGroups.get(key).push(ev);
                }
            } else {
                for (const i of intervals(ev)) out.push(i);
            }
        }
        for (const [, group] of routeGroups) {
            for (const ri of routeInterval(group)) out.push(ri);
        }
        return out;
    }

    function validate(e) {
        if (!e.departureAt && !e.availableAt) return null;
        const valid = v => /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(v || '') &&
            Number.isFinite(Date.parse(v + ':00Z')) && new Date(v + ':00Z').toISOString().slice(0, 16) === v;
        if (!valid(e.departureAt) || !valid(e.availableAt)) return 'Informe a data e a hora de saída e de liberação dos equipamentos.';
        if (e.departureAt >= e.availableAt) return 'A liberação deve ocorrer depois da saída.';
        if (days(e.departureAt.slice(0, 10), e.availableAt.slice(0, 10)).length >= 3700) return 'Período de deslocamento muito longo.';
        const normal = localIntervals(e);
        if (normal.some(i => e.departureAt > i.start || e.availableAt < i.end)) return 'O deslocamento deve abranger todos os dias e horários do evento.';
        return null;
    }

    function travelOn(e, date) {
        if (!active(e) || !e.departureAt || !e.availableAt) return false;
        const day = { start: date + 'T00:00', end: date + 'T24:00' };
        const normal = localIntervals(e);
        if (!normal.length) return false;
        let minStart = normal[0].start;
        let maxEnd = normal[0].end;
        for (const i of normal) {
            if (i.start < minStart) minStart = i.start;
            if (i.end > maxEnd) maxEnd = i.end;
        }
        return (overlap(day, { start: e.departureAt, end: minStart }) && e.departureAt < minStart) ||
            (overlap(day, { start: maxEnd, end: e.availableAt }) && maxEnd < e.availableAt);
    }

    // Indica se uma rota (ou evento em rota/deslocamento) abrange o dia civil informado (saída..liberação inclusive)
    function routeSpanOn(routeOrEvent, date) {
        if (!routeOrEvent || !routeOrEvent.departureAt || !routeOrEvent.availableAt) return false;
        if ('eventType' in routeOrEvent && !active(routeOrEvent)) return false;
        return overlap({ start: date + 'T00:00', end: date + 'T24:00' }, { start: routeOrEvent.departureAt, end: routeOrEvent.availableAt });
    }

    // Peak simultaneous quantity; adjacent bookings do not add together; route stops share vehicle cargo.
    function reserved(toyId, request, events, options) {
        const sameRouteId = options?.routeId ?? request?.routeId ?? null;
        return peakFromIntervalList(toyId, request, effectiveIntervals(events, sameRouteId));
    }

    function conflict(event, others, toys) {
        if (!active(event)) return null;
        const hasRoute = event.routeId != null && event.routeId !== '';
        if (hasRoute) {
            const routeKey = String(event.routeId);
            const sameRoute = (others || []).filter(o => active(o) && o.routeId != null && String(o.routeId) === routeKey);
            const external = (others || []).filter(o => !active(o) || o.routeId == null || String(o.routeId) !== routeKey);

            // 1. Dentro da mesma rota, paradas (e itens do próprio evento) em horários simultâneos não podem ultrapassar o estoque
            const selfLocal = localIntervals(event);
            const sameRouteIntervals = effectiveIntervals(sameRoute, event.routeId);
            const combinedIntra = [...selfLocal, ...sameRouteIntervals];
            for (const req of selfLocal) for (const id in req.quantities) {
                const toy = toys.find(t => String(t.id) === id);
                if (toy && peakFromIntervalList(id, req, combinedIntra) > toy.quantity) {
                    return `Estoque insuficiente de ${toy.name} entre paradas simultâneas da mesma rota (${req.start.replace('T', ' ')} a ${req.end.replace('T', ' ')}).`;
                }
            }

            // 2. Contra eventos fora da rota, a rota inteira reserva continuamente a sua carga embarcada
            for (const rReq of routeInterval([event, ...sameRoute])) for (const id in rReq.quantities) {
                const toy = toys.find(t => String(t.id) === id);
                if (toy && rReq.quantities[id] + reserved(id, rReq, external) > toy.quantity) {
                    return `Estoque insuficiente de ${toy.name} no período reservado da rota (${rReq.start.replace('T', ' ')} a ${rReq.end.replace('T', ' ')}). Verifique os eventos e deslocamentos da Agenda.`;
                }
            }
            return null;
        }

        const selfIntervals = intervals(event);
        const otherIntervals = effectiveIntervals(others, null);
        const combined = [...selfIntervals, ...otherIntervals];
        for (const request of selfIntervals) for (const id in request.quantities) {
            const toy = toys.find(t => String(t.id) === id);
            if (toy && peakFromIntervalList(id, request, combined) > toy.quantity) {
                return `Estoque insuficiente de ${toy.name} no período reservado (${request.start.replace('T', ' ')} a ${request.end.replace('T', ' ')}). Verifique os eventos e deslocamentos da Agenda.`;
            }
        }
        return null;
    }

    return {
        intervals, localIntervals, routeCargo, routeInterval, routeSpanOn,
        validate, travelOn, reserved, conflict, overlap, days,
        parseTimeSlots, normalizeTimeSlots, getEffectiveTimeSlots, formatTimeSlots,
        isContinuousTimeSlotsValue, isContinuousMultiDay,
        computeSlotsDurationMinutes, computeEventActiveDurationMinutes, formatDurationPT,
        normalizeItemTimeWindow, hasCustomItemTime, formatItemTimeWindow,
        hasEventItemSchedules, getDisplayTimeBounds
    };
});
