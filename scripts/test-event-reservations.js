const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../js/eventReservations');
const event = {
    id: 1, date: '2026-10-24', startTime: '10:00', endTime: '18:00',
    departureAt: '2026-10-23T14:00', availableAt: '2026-10-25T16:00',
    items: [{ toyId: 7, quantity: 1 }]
};
const request = (start, end) => ({ start, end });
test('reserva ida, evento, noite e retorno continuamente', () => {
    for (const date of ['2026-10-23', '2026-10-24', '2026-10-25']) {
        assert.equal(R.reserved(7, request(date + 'T15:00', date + 'T16:00'), [event]), 1);
    }
    assert.equal(R.reserved(7, request('2026-10-24T01:00', '2026-10-24T02:00'), [event]), 1);
});
test('libera exatamente na hora de retorno e não bloqueia antes da saída', () => {
    assert.equal(R.reserved(7, request('2026-10-25T16:00', '2026-10-25T18:00'), [event]), 0);
    assert.equal(R.reserved(7, request('2026-10-23T12:00', '2026-10-23T14:00'), [event]), 0);
});
test('mostra caminhão em todos os dias de ida e retorno, inclusive dia do evento', () => {
    for (const date of ['2026-10-23', '2026-10-24', '2026-10-25']) assert.equal(R.travelOn(event, date), true);
    assert.equal(R.travelOn(event, '2026-10-26'), false);
    const multi = { ...event, endDate: '2026-10-26', availableAt: '2026-10-27T16:00' };
    assert.equal(R.travelOn(multi, '2026-10-25'), false);
    assert.equal(R.travelOn(multi, '2026-10-26'), true);
});
test('quantidades restantes podem ser reservadas', () => {
    const local = { date: '2026-10-23', startTime: '15:00', endTime: '17:00', items: [{ toyId: 7, quantity: 2 }] };
    assert.equal(R.conflict(local, [event], [{ id: 7, name: 'Castelo', quantity: 3 }]), null);
    assert.match(R.conflict(local, [event], [{ id: 7, name: 'Castelo', quantity: 2 }]), /Estoque insuficiente/);
});
test('reserva nova viagem contra evento local existente', () => {
    const local = { date: '2026-10-25', startTime: '15:00', endTime: '17:00', items: [{ toyId: 7, quantity: 1 }] };
    assert.match(R.conflict(event, [local], [{ id: 7, name: 'Castelo', quantity: 1 }]), /Estoque insuficiente/);
});
test('dias excluídos continuam bloqueados durante viagem e usam maior quantidade por dia', () => {
    const multi = { ...event, endDate: '2026-10-26', availableAt: '2026-10-27T16:00', excludedDates: '["2026-10-25"]', dateOverrides: { '2026-10-26': { items: [{ toyId: 7, quantity: 2 }] } } };
    assert.equal(R.reserved(7, request('2026-10-25T10:00', '2026-10-25T12:00'), [multi]), 2);
    assert.equal(R.reserved(7, request('2026-10-25T10:00', '2026-10-25T12:00'), [{ ...multi, departureAt: null, availableAt: null }]), 0);
});
test('reservas sequenciais não somam como se fossem simultâneas', () => {
    const base = { ...event, departureAt: null, availableAt: null };
    assert.equal(R.reserved(7, request('2026-10-24T08:00', '2026-10-24T22:00'), [
        { ...base, startTime: '10:00', endTime: '12:00' }, { ...base, startTime: '12:00', endTime: '14:00' }
    ]), 1);
});
test('cancelamentos e reuniões não reservam equipamentos', () => {
    for (const extra of [{ status: 'cancelado' }, { paymentStatus: 'Cancelado' }, { eventType: 'meeting' }]) {
        assert.deepEqual(R.intervals({ ...event, ...extra }), []);
        assert.equal(R.travelOn({ ...event, ...extra }, '2026-10-23'), false);
    }
});
test('valida campos incompletos, datas impossíveis e período que não abrange evento', () => {
    assert.equal(R.validate(event), null);
    for (const extra of [{ availableAt: null }, { departureAt: '2026-02-30T14:00' }, { departureAt: '2026-10-24T11:00' }, { availableAt: '2026-10-24T17:00' }]) assert.ok(R.validate({ ...event, ...extra }));
    assert.equal(R.validate({ ...event, departureAt: null, availableAt: null }), null);
});
test('horários específicos por dia devem caber no período de viagem', () => {
    assert.ok(R.validate({ ...event, dateOverrides: { '2026-10-24': { startTime: '09:00' } }, departureAt: '2026-10-24T09:30' }));
});

function serviceWith(database) {
    const fs = require('node:fs');
    const vm = require('node:vm');
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(require.resolve('../services/EventService'), 'utf8'), {
        module, console, process,
        require: name => {
            if (name === '../prisma/client') return database;
            if (name === '../js/eventReservations') return R;
            if (name === '../utils/eventDates') return require('../utils/eventDates');
            if (name === './audit') return { logAudit() {}, computeChanges() { return []; } };
            if (name === '../config/webpush' || name === './firebaseAdmin') return {};
            return require(name);
        }
    });
    return module.exports;
}
test('API pública encontra indisponibilidade em dia anterior ao evento', async () => {
    let query;
    const service = serviceWith({ event: { findMany: async q => { query = q; return [event]; } } });
    const result = await service.checkAvailability({ date: '2026-10-23', startTime: '15:00', endTime: '16:00' });
    assert.equal(result.available, false);
    assert.ok(query.where.OR[1].departureAt);
    assert.equal((await service.checkAvailability({ date: '2026-10-25', startTime: '16:00', endTime: '18:00' })).available, true);
});
test('servidor rejeita conflito antes de apagar os itens existentes', async () => {
    let writes = 0;
    const service = serviceWith({
        event: { findUnique: async () => null, findMany: async () => [event], upsert: async () => { writes++; } },
        toy: { findMany: async () => [{ id: 7, name: 'Castelo', quantity: 1 }] },
        eventItem: { deleteMany: async () => { writes++; } },
        eventExternalRental: { deleteMany: async () => { writes++; } }
    });
    await assert.rejects(service.upsertEvent({ id: 2, date: '2026-10-23', startTime: '15:00', endTime: '17:00', items: [{ toyId: 7, quantity: 1 }] }, { id: 1 }), e => e.status === 409);
    assert.equal(writes, 0);
});

test('paradas em dias distintos na mesma rota compartilham os mesmos brinquedos sem duplicar estoque', () => {
    const stop1 = {
        id: 101, routeId: 10, date: '2026-10-24', startTime: '14:00', endTime: '18:00',
        departureAt: '2026-10-23T14:00', availableAt: '2026-10-26T12:00',
        items: [{ toyId: 7, quantity: 1 }]
    };
    const stop2 = {
        id: 102, routeId: 10, date: '2026-10-25', startTime: '09:00', endTime: '16:00',
        departureAt: '2026-10-23T14:00', availableAt: '2026-10-26T12:00',
        items: [{ toyId: 7, quantity: 1 }]
    };
    const toys = [{ id: 7, name: 'Castelo', quantity: 1 }];
    assert.equal(R.conflict(stop2, [stop1], toys), null);
    assert.deepEqual(R.routeCargo([stop1, stop2]), { 7: 1 });
    // Para paradas da mesma rota, em horário não simultâneo a disponibilidade na rota permanece livre
    assert.equal(R.reserved(7, { start: '2026-10-25T09:00', end: '2026-10-25T16:00', routeId: 10 }, [stop1]), 0);
});

test('rota com múltiplas paradas reserva apenas a carga embarcada contra eventos externos', () => {
    const stop1 = {
        id: 101, routeId: 10, date: '2026-10-24', startTime: '14:00', endTime: '18:00',
        departureAt: '2026-10-23T14:00', availableAt: '2026-10-26T12:00',
        items: [{ toyId: 7, quantity: 1 }]
    };
    const stop2 = {
        id: 102, routeId: 10, date: '2026-10-25', startTime: '09:00', endTime: '16:00',
        departureAt: '2026-10-23T14:00', availableAt: '2026-10-26T12:00',
        items: [{ toyId: 7, quantity: 1 }]
    };
    const local = { id: 200, date: '2026-10-25', startTime: '10:00', endTime: '14:00', items: [{ toyId: 7, quantity: 1 }] };
    // Se estoque = 1, a rota ocupou 1 unidade e o evento local deve bloquear
    assert.match(R.conflict(local, [stop1, stop2], [{ id: 7, name: 'Castelo', quantity: 1 }]), /Estoque insuficiente/);
    // Se estoque = 2, a rota com 2 paradas ocupou APENAS 1 unidade (não 2!), então sobra 1 no galpão para o evento local
    assert.equal(R.conflict(local, [stop1, stop2], [{ id: 7, name: 'Castelo', quantity: 2 }]), null);
});

test('paradas simultâneas na mesma rota respeitam o limite total do estoque e routeSpanOn marca todos os dias', () => {
    const stop1 = {
        id: 101, routeId: 10, date: '2026-10-24', startTime: '14:00', endTime: '18:00',
        departureAt: '2026-10-23T14:00', availableAt: '2026-10-26T12:00',
        items: [{ toyId: 7, quantity: 1 }]
    };
    const simultaneousStop = {
        id: 103, routeId: 10, date: '2026-10-24', startTime: '15:00', endTime: '17:00',
        departureAt: '2026-10-23T14:00', availableAt: '2026-10-26T12:00',
        items: [{ toyId: 7, quantity: 1 }]
    };
    assert.match(R.conflict(simultaneousStop, [stop1], [{ id: 7, name: 'Castelo', quantity: 1 }]), /Estoque insuficiente/);
    for (const d of ['2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26']) {
        assert.equal(R.routeSpanOn(stop1, d), true);
    }
    assert.equal(R.routeSpanOn(stop1, '2026-10-27'), false);
});

test('normalização de veículos da rota suporta em branco, múltiplos veículos e carreta trucada/metros', async () => {
    const fs = require('node:fs');
    const vm = require('node:vm');
    const mod = { exports: {} };
    vm.runInNewContext(fs.readFileSync(require.resolve('../services/EventRouteService'), 'utf8'), {
        module: mod, console,
        require: name => {
            if (name === '../prisma/client') {
                return {
                    vehicle: {
                        findMany: async () => [
                            { id: 1, name: 'Hilux Branca', plate: 'RCN-4A12', active: true },
                            { id: 2, name: 'HR Baú', plate: 'PQX-8B90', active: true }
                        ]
                    }
                };
            }
            if (name === '../js/eventReservations') return R;
            if (name === './audit') return { logAudit() {} };
            return require(name);
        }
    });
    const RouteSvc = mod.exports;

    const plain = v => JSON.parse(JSON.stringify(v));
    assert.deepEqual(plain(await RouteSvc.normalizeRouteVehicles([])), []);
    assert.deepEqual(plain(await RouteSvc.normalizeRouteVehicles([{ vehicleId: null, vehicleName: '' }])), []);

    const multi = plain(await RouteSvc.normalizeRouteVehicles([
        { vehicleId: 1, hasTrailer: true, trailerTrucada: true, trailerLengthMeters: '5,5' },
        { vehicleId: 2, hasTrailer: false, trailerTrucada: true, trailerLengthMeters: '4,0' }
    ]));
    assert.equal(multi.length, 2);
    assert.deepEqual(multi[0], {
        vehicleId: 1,
        vehicleName: 'Hilux Branca',
        vehiclePlate: 'RCN-4A12',
        hasTrailer: true,
        trailerTrucada: true,
        trailerLengthMeters: 5.5,
        order: 0
    });
    assert.deepEqual(multi[1], {
        vehicleId: 2,
        vehicleName: 'HR Baú',
        vehiclePlate: 'PQX-8B90',
        hasTrailer: false,
        trailerTrucada: false,
        trailerLengthMeters: null,
        order: 1
    });
});

// --- TESTES DE HORÁRIOS ESCALONADOS (NÃO CONTÍNUOS) ---

test('normalizeTimeSlots ordena, deriva envelope contínuo e rejeita sobreposição ou período inválido', () => {
    const ok = R.normalizeTimeSlots([
        { startTime: '14:00', endTime: '17:00' },
        { startTime: '08:00', endTime: '11:00' }
    ]);
    assert.equal(ok.error, null);
    assert.equal(ok.startTime, '08:00');
    assert.equal(ok.endTime, '17:00');
    assert.deepEqual(JSON.parse(ok.timeSlots), [
        { startTime: '08:00', endTime: '11:00' },
        { startTime: '14:00', endTime: '17:00' }
    ]);

    // 1 único bloco fica com timeSlots=null (retrocompatibilidade limpa)
    const single = R.normalizeTimeSlots([{ startTime: '09:00', endTime: '13:00' }]);
    assert.equal(single.error, null);
    assert.equal(single.startTime, '09:00');
    assert.equal(single.endTime, '13:00');
    assert.equal(single.timeSlots, null);

    // Sobreposição rejeitada
    const overlapped = R.normalizeTimeSlots([
        { startTime: '08:00', endTime: '12:00' },
        { startTime: '11:30', endTime: '15:00' }
    ]);
    assert.match(overlapped.error, /sobrepor/);

    // Fim <= início rejeitado
    const inverted = R.normalizeTimeSlots([{ startTime: '15:00', endTime: '14:00' }]);
    assert.match(inverted.error, /após o início/);
});

test('horários escalonados bloqueiam estoque continuamente do 1º início ao último término (inclusive na pausa)', () => {
    const staggered = {
        id: 201,
        date: '2026-12-10',
        startTime: '08:00',
        endTime: '17:00',
        timeSlots: JSON.stringify([
            { startTime: '08:00', endTime: '11:00' },
            { startTime: '14:00', endTime: '17:00' }
        ]),
        items: [{ toyId: 7, quantity: 1 }]
    };
    // Durante a pausa (11:00–14:00) os equipamentos continuam ocupados
    assert.equal(R.reserved(7, request('2026-12-10T11:30', '2026-12-10T13:30'), [staggered]), 1);
    // Antes do 1º início e após o último término ficam livres
    assert.equal(R.reserved(7, request('2026-12-10T06:00', '2026-12-10T08:00'), [staggered]), 0);
    assert.equal(R.reserved(7, request('2026-12-10T17:00', '2026-12-10T20:00'), [staggered]), 0);

    // Formatação para UI e contrato
    assert.equal(R.formatTimeSlots(staggered, 'short'), '08:00 às 11:00 · 14:00 às 17:00');
    assert.equal(R.formatTimeSlots(staggered, 'contract'), 'das 08:00 às 11:00 e das 14:00 às 17:00');
});

test('multi-dia com override escalonado por dia respeita blocos específicos e volta para 1 bloco quando sobrescrito', () => {
    const multi = {
        id: 202,
        date: '2026-12-10',
        endDate: '2026-12-12',
        startTime: '08:00',
        endTime: '17:00',
        timeSlots: JSON.stringify([
            { startTime: '08:00', endTime: '11:00' },
            { startTime: '14:00', endTime: '17:00' }
        ]),
        dateOverrides: JSON.stringify({
            '2026-12-11': {
                startTime: '09:00',
                endTime: '13:00',
                timeSlots: [{ startTime: '09:00', endTime: '13:00' }]
            },
            '2026-12-12': {
                startTime: '07:30',
                endTime: '20:00',
                timeSlots: [
                    { startTime: '07:30', endTime: '10:00' },
                    { startTime: '13:00', endTime: '15:00' },
                    { startTime: '18:00', endTime: '20:00' }
                ]
            }
        }),
        items: [{ toyId: 7, quantity: 1 }]
    };

    const d10 = R.getEffectiveTimeSlots(multi, '2026-12-10');
    assert.equal(d10.isStaggered, true);
    assert.equal(d10.isOverridden, false);
    assert.equal(d10.slots.length, 2);

    const d11 = R.getEffectiveTimeSlots(multi, '2026-12-11');
    assert.equal(d11.isStaggered, false);
    assert.equal(d11.isOverridden, true);
    assert.equal(d11.startTime, '09:00');
    assert.equal(d11.endTime, '13:00');
    // Dia 11 termina 13:00, então 14:00–16:00 está livre
    assert.equal(R.reserved(7, request('2026-12-11T14:00', '2026-12-11T16:00'), [multi]), 0);

    const d12 = R.getEffectiveTimeSlots(multi, '2026-12-12');
    assert.equal(d12.isStaggered, true);
    assert.equal(d12.slots.length, 3);
    assert.equal(R.formatTimeSlots(multi, 'contract', '2026-12-12'), 'das 07:30 às 10:00, das 13:00 às 15:00 e das 18:00 às 20:00');
    // Dia 12 bloqueia continuamente das 07:30 às 20:00
    assert.equal(R.reserved(7, request('2026-12-12T16:00', '2026-12-12T17:00'), [multi]), 1);
});

test('EventService.updatePublicEvent persiste timeSlots escalonados e registra clientChangeNote', async () => {
    let updatedPayload = null;
    const before = {
        id: 500,
        date: '2026-12-15',
        endDate: null,
        startTime: '08:00',
        endTime: '12:00',
        timeSlots: null,
        items: [{ toyId: 7, quantity: 1 }],
        signedAt: null
    };
    const service = serviceWith({
        event: {
            findUnique: async () => before,
            findMany: async () => [],
            update: async ({ data }) => { updatedPayload = data; return { ...before, ...data }; }
        },
        toy: { findMany: async () => [{ id: 7, name: 'Castelo', quantity: 2 }] },
        pushSubscription: { findMany: async () => [] }
    });

    await service.updatePublicEvent(500, {
        clientType: 'PF',
        clientName: 'Maria Teste',
        date: '2026-12-15',
        timeSlots: JSON.stringify([
            { startTime: '08:00', endTime: '11:00' },
            { startTime: '14:00', endTime: '17:00' }
        ])
    });

    assert.equal(updatedPayload.startTime, '08:00');
    assert.equal(updatedPayload.endTime, '17:00');
    assert.deepEqual(JSON.parse(updatedPayload.timeSlots), [
        { startTime: '08:00', endTime: '11:00' },
        { startTime: '14:00', endTime: '17:00' }
    ]);
    assert.match(updatedPayload.clientChangeNote, /08:00 às 12:00 → 08:00 às 11:00 · 14:00 às 17:00/);
});

test('EventService.checkAvailability considera envelope contínuo de timeSlots na consulta pública', async () => {
    const existing = {
        id: 600,
        date: '2026-12-20',
        startTime: '12:00',
        endTime: '13:30',
        timeSlots: null,
        eventType: 'event'
    };
    const service = serviceWith({
        event: { findMany: async () => [existing] }
    });
    const res = await service.checkAvailability({
        date: '2026-12-20',
        timeSlots: JSON.stringify([
            { startTime: '08:00', endTime: '11:00' },
            { startTime: '14:00', endTime: '17:00' }
        ])
    });
    // O envelope 08:00–17:00 colide com o evento 12:00–13:30
    assert.equal(res.available, false);
});

// --- TESTES DE PERÍODO CONTÍNUO MULTI-DIA (ex.: 24/12 17:00 → 26/12 09:00) ---

test('normalizeTimeSlots contínuo aceita 17:00 → 09:00 em multi-dia e rejeita em 1 dia', () => {
    const ok = R.normalizeTimeSlots({ mode: 'continuous' }, '17:00', '09:00', { allowContinuous: true, continuous: true });
    assert.equal(ok.error, null);
    assert.equal(ok.isContinuous, true);
    assert.equal(ok.startTime, '17:00');
    assert.equal(ok.endTime, '09:00');
    assert.deepEqual(JSON.parse(ok.timeSlots), { mode: 'continuous' });

    // Mesmo se timeSlots vier null/array em multi-dia, endTime <= startTime vira contínuo quando allowContinuous=true
    const autoMulti = R.normalizeTimeSlots([{ startTime: '17:00', endTime: '09:00' }], undefined, undefined, { allowContinuous: true });
    assert.equal(autoMulti.error, null);
    assert.equal(autoMulti.isContinuous, true);
    assert.deepEqual(JSON.parse(autoMulti.timeSlots), { mode: 'continuous' });

    // Em evento de 1 dia (allowContinuous=false), 17:00 → 09:00 continua sendo rejeitado
    const singleDayErr = R.normalizeTimeSlots({ mode: 'continuous' }, '17:00', '09:00', { allowContinuous: false });
    assert.match(singleDayErr.error, /após o início/);
});

test('localIntervals e reserved reservam continuamente de 24/12 17:00 até 26/12 09:00', () => {
    const continuousEv = {
        id: 700,
        date: '2026-12-24',
        endDate: '2026-12-26',
        startTime: '17:00',
        endTime: '09:00',
        timeSlots: JSON.stringify({ mode: 'continuous' }),
        items: [{ toyId: 7, quantity: 1 }]
    };

    const intervals = R.localIntervals(continuousEv);
    assert.equal(intervals.length, 3);
    assert.equal(intervals[0].start, '2026-12-24T17:00');
    assert.equal(intervals[0].end, '2026-12-24T24:00');
    assert.equal(intervals[1].start, '2026-12-25T00:00');
    assert.equal(intervals[1].end, '2026-12-25T24:00');
    assert.equal(intervals[2].start, '2026-12-26T00:00');
    assert.equal(intervals[2].end, '2026-12-26T09:00');

    // Antes das 17:00 do dia 24 está livre
    assert.equal(R.reserved(7, request('2026-12-24T10:00', '2026-12-24T17:00'), [continuousEv]), 0);
    // Noite do dia 24, dia 25 inteiro e madrugada do dia 26 até 09:00 estão ocupados
    assert.equal(R.reserved(7, request('2026-12-24T18:00', '2026-12-24T22:00'), [continuousEv]), 1);
    assert.equal(R.reserved(7, request('2026-12-25T10:00', '2026-12-25T18:00'), [continuousEv]), 1);
    assert.equal(R.reserved(7, request('2026-12-26T07:00', '2026-12-26T09:00'), [continuousEv]), 1);
    // A partir das 09:00 do dia 26 está livre
    assert.equal(R.reserved(7, request('2026-12-26T09:00', '2026-12-26T15:00'), [continuousEv]), 0);
});

test('formatTimeSlots formata período contínuo no geral e por dia específico', () => {
    const continuousEv = {
        date: '2026-12-24',
        endDate: '2026-12-26',
        startTime: '17:00',
        endTime: '09:00',
        timeSlots: JSON.stringify({ mode: 'continuous' })
    };
    assert.equal(R.formatTimeSlots(continuousEv, 'short'), '24/12 às 17:00 até 26/12 às 09:00');
    assert.equal(R.formatTimeSlots(continuousEv, 'contract'), 'com início em 24/12 às 17:00 e término em 26/12 às 09:00');
    assert.equal(R.formatTimeSlots(continuousEv, 'short', '2026-12-24'), 'Início às 17:00 (até 26/12 às 09:00)');
    assert.equal(R.formatTimeSlots(continuousEv, 'short', '2026-12-25'), 'Contínuo (24/12 17:00 → 26/12 09:00)');
    assert.equal(R.formatTimeSlots(continuousEv, 'short', '2026-12-26'), 'Até às 09:00 (desde 24/12 às 17:00)');
});

test('EventService.upsertEvent e checkAvailability suportam período contínuo multi-dia', async () => {
    let upsertedData = null;
    const service = serviceWith({
        event: {
            findUnique: async () => null,
            findMany: async () => [],
            aggregate: async () => ({ _max: { code: 1000 } }),
            upsert: async ({ create }) => { upsertedData = create; return { ...create, items: [], externalRentals: [], route: null, assignments: [] }; }
        },
        toy: { findMany: async () => [{ id: 7, name: 'Castelo', quantity: 1 }] }
    });

    await service.upsertEvent({
        date: '2026-12-24',
        endDate: '2026-12-26',
        startTime: '17:00',
        endTime: '09:00',
        timeSlots: JSON.stringify({ mode: 'continuous' }),
        items: [{ id: 7, quantity: 1, price: 520 }],
        subtotal: 520,
        price: 520
    }, { id: 'admin-1' });

    assert.equal(upsertedData.startTime, '17:00');
    assert.equal(upsertedData.endTime, '09:00');
    assert.deepEqual(JSON.parse(upsertedData.timeSlots), { mode: 'continuous' });

    // Disponibilidade contra um evento já existente no dia 25/12 (meio do período)
    const availService = serviceWith({
        event: {
            findMany: async () => [{
                id: 801,
                date: '2026-12-25',
                endDate: null,
                startTime: '10:00',
                endTime: '14:00',
                timeSlots: null,
                eventType: 'event'
            }]
        }
    });
    const clash = await availService.checkAvailability({
        date: '2026-12-24',
        endDate: '2026-12-26',
        startTime: '17:00',
        endTime: '09:00',
        timeSlots: JSON.stringify({ mode: 'continuous' })
    });
    assert.equal(clash.available, false);
    assert.deepEqual(clash.conflictDates, ['2026-12-25']);

    // Livre no dia 26 após 09:00 quando o evento anterior só ocupa 26/12 10:00–14:00
    const availServiceEndFree = serviceWith({
        event: {
            findMany: async () => [{
                id: 802,
                date: '2026-12-26',
                endDate: null,
                startTime: '10:00',
                endTime: '14:00',
                timeSlots: null,
                eventType: 'event'
            }]
        }
    });
    const okEnd = await availServiceEndFree.checkAvailability({
        date: '2026-12-24',
        endDate: '2026-12-26',
        startTime: '17:00',
        endTime: '09:00',
        timeSlots: JSON.stringify({ mode: 'continuous' })
    });
    assert.equal(okEnd.available, true);
});

// --- TESTES DE DURAÇÃO CONTRATADA (HORÁRIO A DEFINIR PELO CLIENTE) ---

test('computeSlotsDurationMinutes e formatDurationPT calculam e formatam corretamente', () => {
    assert.equal(R.computeSlotsDurationMinutes([{ startTime: '14:00', endTime: '18:00' }]), 240);
    assert.equal(R.computeSlotsDurationMinutes({
        startTime: '08:00',
        endTime: '17:00',
        timeSlots: JSON.stringify([
            { startTime: '08:00', endTime: '10:30' },
            { startTime: '14:00', endTime: '16:00' }
        ])
    }), 270);
    assert.equal(R.formatDurationPT(240), '4h');
    assert.equal(R.formatDurationPT(270), '4h30');
    assert.equal(R.formatDurationPT(45), '45min');
});

test('EventService.upsertEvent salva contractedHours e rejeita valores fora da faixa', async () => {
    let upsertedData = null;
    const service = serviceWith({
        event: {
            findUnique: async () => null,
            findMany: async () => [],
            aggregate: async () => ({ _max: { code: 1000 } }),
            upsert: async ({ create }) => { upsertedData = create; return { ...create, items: [], externalRentals: [], route: null, assignments: [] }; }
        },
        toy: { findMany: async () => [{ id: 7, name: 'Castelo', quantity: 1 }] }
    });

    await service.upsertEvent({
        date: '2026-12-28',
        startTime: null,
        endTime: null,
        timeSlots: null,
        contractedHours: 4,
        items: [{ id: 7, quantity: 1, price: 300 }],
        subtotal: 300,
        price: 300
    }, { id: 'admin-1' });

    assert.equal(upsertedData.contractedHours, 4);
    assert.equal(upsertedData.startTime, null);
    assert.equal(upsertedData.endTime, null);

    for (const invalid of [0, -1, 30]) {
        await assert.rejects(
            service.upsertEvent({
                date: '2026-12-28',
                contractedHours: invalid,
                items: [{ id: 7, quantity: 1, price: 300 }]
            }, { id: 'admin-1' }),
            e => e.status === 400
        );
    }
});

test('EventService.updatePublicEvent valida período contratado e não gera clientChangeNote quando horário era a definir', async () => {
    let updatedPayload = null;
    const before = {
        id: 900,
        date: '2026-12-28',
        endDate: null,
        startTime: null,
        endTime: null,
        timeSlots: null,
        contractedHours: 4,
        items: [{ toyId: 7, quantity: 1 }],
        signedAt: null
    };
    const service = serviceWith({
        event: {
            findUnique: async () => before,
            findMany: async () => [],
            update: async ({ data }) => { updatedPayload = data; return { ...before, ...data }; }
        },
        toy: { findMany: async () => [{ id: 7, name: 'Castelo', quantity: 2 }] },
        pushSubscription: { findMany: async () => [] }
    });

    // Exceder as 4h contratadas deve retornar 400
    await assert.rejects(
        service.updatePublicEvent(900, {
            clientType: 'PF',
            clientName: 'Cliente Teste',
            date: '2026-12-28',
            startTime: '14:00',
            endTime: '19:00',
            timeSlots: null
        }),
        e => e.status === 400 && /ultrapassa o período contratado/.test(e.message)
    );

    // 4h exatas (14:00-18:00) passa e não gera clientChangeNote
    await service.updatePublicEvent(900, {
        clientType: 'PF',
        clientName: 'Cliente Teste',
        date: '2026-12-28',
        startTime: '14:00',
        endTime: '18:00',
        timeSlots: null
    });
    assert.equal(updatedPayload.startTime, '14:00');
    assert.equal(updatedPayload.endTime, '18:00');
    assert.equal(updatedPayload.clientChangeNote, undefined);
});

test('EventService.checkAvailability com excludeEventId checa conflito real de estoque por brinquedo', async () => {
    const currentEvent = {
        id: 950,
        date: '2026-12-29',
        endDate: null,
        startTime: null,
        endTime: null,
        timeSlots: null,
        contractedHours: 4,
        items: [{ toyId: 7, quantity: 1 }]
    };
    const otherSameToy = {
        id: 951,
        date: '2026-12-29',
        endDate: null,
        startTime: '14:00',
        endTime: '18:00',
        timeSlots: null,
        eventType: 'event',
        items: [{ toyId: 7, quantity: 1 }]
    };
    const otherDifferentToy = {
        id: 952,
        date: '2026-12-29',
        endDate: null,
        startTime: '14:00',
        endTime: '18:00',
        timeSlots: null,
        eventType: 'event',
        items: [{ toyId: 9, quantity: 1 }]
    };

    // Estoque = 1 do brinquedo 7 e outro evento já usa o brinquedo 7 às 14h-18h → indisponível
    const busyService = serviceWith({
        event: {
            findUnique: async () => currentEvent,
            findMany: async () => [otherSameToy]
        },
        toy: {
            findMany: async () => [
                { id: 7, name: 'Castelo', quantity: 1 },
                { id: 9, name: 'Touro', quantity: 1 }
            ]
        }
    });
    const busyRes = await busyService.checkAvailability({
        date: '2026-12-29',
        startTime: '15:00',
        endTime: '19:00',
        excludeEventId: 950
    });
    assert.equal(busyRes.available, false);
    assert.equal(busyRes.conflictType, 'stock');
    assert.match(busyRes.reason, /Castelo/);

    // Se há 2 unidades ou o outro evento usa outro brinquedo (9) → disponível!
    const freeService = serviceWith({
        event: {
            findUnique: async () => currentEvent,
            findMany: async () => [otherDifferentToy]
        },
        toy: {
            findMany: async () => [
                { id: 7, name: 'Castelo', quantity: 1 },
                { id: 9, name: 'Touro', quantity: 1 }
            ]
        }
    });
    const freeRes = await freeService.checkAvailability({
        date: '2026-12-29',
        startTime: '15:00',
        endTime: '19:00',
        excludeEventId: 950
    });
    assert.equal(freeRes.available, true);
});

// --- TESTES DE BRINQUEDOS ALTERNADOS EM HORÁRIOS ALTERNADOS (PER-ITEM SCHEDULE) ---

test('normalizeItemTimeWindow valida faixas de horário por brinquedo corretamente', () => {
    assert.deepEqual(R.normalizeItemTimeWindow('', ''), { startTime: null, endTime: null, error: null });
    assert.deepEqual(R.normalizeItemTimeWindow(null, undefined), { startTime: null, endTime: null, error: null });
    assert.deepEqual(R.normalizeItemTimeWindow('12:00', '16:00'), { startTime: '12:00', endTime: '16:00', error: null });
    assert.match(R.normalizeItemTimeWindow('12:00', '').error, /Preencha o início e o término/);
    assert.match(R.normalizeItemTimeWindow('', '16:00').error, /Preencha o início e o término/);
    assert.match(R.normalizeItemTimeWindow('16:00', '12:00').error, /após o início/);
    assert.match(R.normalizeItemTimeWindow('16:00', '16:00').error, /após o início/);
    assert.match(R.normalizeItemTimeWindow('25:00', '26:00').error, /inválido/);
});

test('brinquedos alternados no mesmo evento (Touro 12h-16h e Futebol 16h-22h) bloqueiam apenas seus próprios horários', () => {
    const toys = [
        { id: 10, name: 'Touro Mecânico', quantity: 1 },
        { id: 20, name: 'Futebol de Sabão', quantity: 1 },
        { id: 30, name: 'Cama Elástica', quantity: 1 }
    ];
    const alternado = {
        id: 1001,
        date: '2026-12-30',
        startTime: '12:00',
        endTime: '22:00',
        items: [
            { toyId: 10, quantity: 1, startTime: '12:00', endTime: '16:00' },
            { toyId: 20, quantity: 1, startTime: '16:00', endTime: '22:00' },
            { toyId: 30, quantity: 1, startTime: null, endTime: null } // herda 12:00–22:00
        ]
    };

    const ints = R.localIntervals(alternado);
    assert.equal(ints.length, 3);
    assert.deepEqual(ints[0], { start: '2026-12-30T12:00', end: '2026-12-30T16:00', quantities: { 10: 1 } });
    assert.deepEqual(ints[1], { start: '2026-12-30T12:00', end: '2026-12-30T22:00', quantities: { 30: 1 } });
    assert.deepEqual(ints[2], { start: '2026-12-30T16:00', end: '2026-12-30T22:00', quantities: { 20: 1 } });

    // Touro ocupado 12h-16h e LIVRE 16h-22h
    assert.equal(R.reserved(10, request('2026-12-30T12:00', '2026-12-30T16:00'), [alternado]), 1);
    assert.equal(R.reserved(10, request('2026-12-30T16:00', '2026-12-30T22:00'), [alternado]), 0);

    // Futebol LIVRE 12h-16h e ocupado 16h-22h
    assert.equal(R.reserved(20, request('2026-12-30T12:00', '2026-12-30T16:00'), [alternado]), 0);
    assert.equal(R.reserved(20, request('2026-12-30T16:00', '2026-12-30T22:00'), [alternado]), 1);

    // Cama Elástica (sem horário específico) bloqueia continuamente 12h-22h
    assert.equal(R.reserved(30, request('2026-12-30T14:00', '2026-12-30T18:00'), [alternado]), 1);

    // Outro evento pegando Touro 16h-20h e Futebol 10h-16h NÃO conflita
    const outroSemConflito = {
        id: 1002,
        date: '2026-12-30',
        startTime: '10:00',
        endTime: '20:00',
        items: [
            { toyId: 20, quantity: 1, startTime: '10:00', endTime: '16:00' },
            { toyId: 10, quantity: 1, startTime: '16:00', endTime: '20:00' }
        ]
    };
    assert.equal(R.conflict(outroSemConflito, [alternado], toys), null);

    // Outro evento tentando Touro 15h-19h conflita (15h-16h)
    const outroComConflito = {
        id: 1003,
        date: '2026-12-30',
        startTime: '15:00',
        endTime: '19:00',
        items: [{ toyId: 10, quantity: 1 }]
    };
    assert.match(R.conflict(outroComConflito, [alternado], toys), /Touro Mecânico/);
});

test('mesmo brinquedo em dois horários no mesmo evento: permite sem sobreposição e bloqueia com sobreposição', () => {
    const toys = [{ id: 10, name: 'Touro Mecânico', quantity: 1 }];

    const okTwoTurns = {
        id: 1010,
        date: '2026-12-30',
        startTime: '10:00',
        endTime: '18:00',
        items: [
            { toyId: 10, quantity: 1, startTime: '10:00', endTime: '12:00' },
            { toyId: 10, quantity: 1, startTime: '16:00', endTime: '18:00' }
        ]
    };
    assert.equal(R.conflict(okTwoTurns, [], toys), null);

    // Em viagem, dois turnos sequenciais no mesmo evento só precisam de 1 unidade embarcada
    const travelTwoTurns = {
        ...okTwoTurns,
        departureAt: '2026-12-30T08:00',
        availableAt: '2026-12-30T20:00'
    };
    assert.equal(R.conflict(travelTwoTurns, [], toys), null);
    assert.equal(R.reserved(10, request('2026-12-30T13:00', '2026-12-30T15:00'), [travelTwoTurns]), 1);

    // Com sobreposição (12:00-16:00 e 14:00-18:00) e estoque = 1 → auto-conflito bloqueado!
    const overlappingSelf = {
        id: 1011,
        date: '2026-12-30',
        startTime: '12:00',
        endTime: '18:00',
        items: [
            { toyId: 10, quantity: 1, startTime: '12:00', endTime: '16:00' },
            { toyId: 10, quantity: 1, startTime: '14:00', endTime: '18:00' }
        ]
    };
    assert.match(R.conflict(overlappingSelf, [], toys), /Estoque insuficiente de Touro Mecânico/);
});

test('EventService.upsertEvent salva horários por item, deriva envelope e rejeita conflito ou janela inválida', async () => {
    let createdPayload = null;
    const otherEvents = [
        {
            id: 2001,
            date: '2026-12-31',
            startTime: '16:00',
            endTime: '20:00',
            items: [{ toyId: 10, quantity: 1 }] // Touro ocupado 16h-20h
        },
        {
            id: 2002,
            date: '2026-12-31',
            startTime: '10:00',
            endTime: '16:00',
            items: [{ toyId: 20, quantity: 1 }] // Futebol ocupado 10h-16h
        }
    ];
    const inventory = [
        { id: 10, name: 'Touro Mecânico', quantity: 1 },
        { id: 20, name: 'Futebol de Sabão', quantity: 1 }
    ];
    const service = serviceWith({
        event: {
            findUnique: async () => null,
            findMany: async () => otherEvents,
            aggregate: async () => ({ _max: { code: 1000 } }),
            upsert: async ({ create }) => { createdPayload = create; return { ...create, items: create.items.create, externalRentals: [], route: null, assignments: [] }; }
        },
        toy: { findMany: async () => inventory }
    });

    // Touro 12h-16h + Futebol 16h-22h passa SEM conflito contra os dois eventos existentes!
    await service.upsertEvent({
        date: '2026-12-31',
        startTime: null,
        endTime: null,
        items: [
            { id: 10, quantity: 1, price: 600, startTime: '12:00', endTime: '16:00' },
            { id: 20, quantity: 1, price: 700, startTime: '16:00', endTime: '22:00' }
        ],
        subtotal: 1300,
        price: 1300
    }, { id: 'admin-1' });

    // Envelope derivado automaticamente: 12:00 a 22:00
    assert.equal(createdPayload.startTime, '12:00');
    assert.equal(createdPayload.endTime, '22:00');
    assert.equal(createdPayload.items.create[0].startTime, '12:00');
    assert.equal(createdPayload.items.create[0].endTime, '16:00');
    assert.equal(createdPayload.items.create[1].startTime, '16:00');
    assert.equal(createdPayload.items.create[1].endTime, '22:00');

    // Se Touro invadir 16h30, deve rejeitar com 409
    await assert.rejects(
        service.upsertEvent({
            date: '2026-12-31',
            startTime: '12:00',
            endTime: '22:00',
            items: [
                { id: 10, quantity: 1, price: 600, startTime: '12:00', endTime: '16:30' },
                { id: 20, quantity: 1, price: 700, startTime: '16:00', endTime: '22:00' }
            ]
        }, { id: 'admin-1' }),
        e => e.status === 409 && /Touro Mecânico/.test(e.message)
    );

    // Horário incompleto no item retorna 400
    await assert.rejects(
        service.upsertEvent({
            date: '2026-12-31',
            startTime: '12:00',
            endTime: '22:00',
            items: [{ id: 10, quantity: 1, price: 600, startTime: '12:00', endTime: '' }]
        }, { id: 'admin-1' }),
        e => e.status === 400
    );
});

test('EventService.checkAvailability e updatePublicEvent suportam itemSchedules alternados por brinquedo', async () => {
    const currentEvent = {
        id: 3000,
        date: '2027-01-10',
        endDate: null,
        startTime: '12:00',
        endTime: '16:00',
        timeSlots: null,
        contractedHours: null,
        signedAt: null,
        items: [
            { id: 1, toyId: 10, quantity: 1, price: 600, startTime: null, endTime: null, toy: { id: 10, name: 'Touro Mecânico' } },
            { id: 2, toyId: 20, quantity: 1, price: 700, startTime: null, endTime: null, toy: { id: 20, name: 'Futebol de Sabão' } }
        ]
    };
    const otherEvents = [
        { id: 3001, date: '2027-01-10', startTime: '16:00', endTime: '20:00', eventType: 'event', items: [{ toyId: 10, quantity: 1 }] },
        { id: 3002, date: '2027-01-10', startTime: '10:00', endTime: '16:00', eventType: 'event', items: [{ toyId: 20, quantity: 1 }] }
    ];
    const inventory = [
        { id: 10, name: 'Touro Mecânico', quantity: 1 },
        { id: 20, name: 'Futebol de Sabão', quantity: 1 }
    ];

    let updatedEventData = null;
    const itemUpdates = [];
    const service = serviceWith({
        event: {
            findUnique: async () => currentEvent,
            findMany: async () => otherEvents,
            update: async ({ data }) => { updatedEventData = data; return { ...currentEvent, ...data }; }
        },
        eventItem: {
            update: async ({ where, data }) => { itemUpdates.push({ id: where.id, ...data }); }
        },
        toy: { findMany: async () => inventory },
        pushSubscription: { findMany: async () => [] }
    });

    // Consulta pública com Touro 12h-16h e Futebol 16h-22h → DISPONÍVEL!
    const okAvail = await service.checkAvailability({
        date: '2027-01-10',
        startTime: '12:00',
        endTime: '22:00',
        excludeEventId: 3000,
        itemSchedules: [
            { itemId: 1, startTime: '12:00', endTime: '16:00' },
            { itemId: 2, startTime: '16:00', endTime: '22:00' }
        ]
    });
    assert.equal(okAvail.available, true);

    // Se inverter (Futebol 12h-16h e Touro 16h-22h) → INDISPONÍVEL!
    const badAvail = await service.checkAvailability({
        date: '2027-01-10',
        startTime: '12:00',
        endTime: '22:00',
        excludeEventId: 3000,
        itemSchedules: [
            { itemId: 1, startTime: '16:00', endTime: '22:00' },
            { itemId: 2, startTime: '12:00', endTime: '16:00' }
        ]
    });
    assert.equal(badAvail.available, false);
    assert.equal(badAvail.conflictType, 'stock');

    // updatePublicEvent persiste horários individuais nos EventItems e gera clientChangeNote
    await service.updatePublicEvent(3000, {
        clientType: 'PF',
        clientName: 'Cliente Alternada',
        date: '2027-01-10',
        startTime: '12:00',
        endTime: '22:00',
        itemSchedules: [
            { itemId: 1, startTime: '12:00', endTime: '16:00' },
            { itemId: 2, startTime: '16:00', endTime: '22:00' }
        ]
    });
    assert.equal(updatedEventData.startTime, '12:00');
    assert.equal(updatedEventData.endTime, '22:00');
    assert.equal(itemUpdates.length, 2);
    assert.deepEqual(itemUpdates[0], { id: 1, startTime: '12:00', endTime: '16:00' });
    assert.deepEqual(itemUpdates[1], { id: 2, startTime: '16:00', endTime: '22:00' });
    assert.match(updatedEventData.clientChangeNote, /Touro Mecânico \(12:00–16:00\)/);
    assert.match(updatedEventData.clientChangeNote, /Futebol de Sabão \(16:00–22:00\)/);
});

// --- TESTES DE BRINDE (isGift) E ESPECIFICIDADE (specification) ---

test('EventService.upsertEvent normaliza isGift (força price=0) e specification em items, externalRentals e dateOverrides', async () => {
    let savedPayload = null;
    const service = serviceWith({
        event: {
            findUnique: async () => null,
            findMany: async () => [],
            aggregate: async () => ({ _max: { code: 1500 } }),
            upsert: async ({ create }) => {
                savedPayload = create;
                return {
                    ...create,
                    items: create.items.create,
                    externalRentals: create.externalRentals.create
                };
            }
        },
        toy: { findMany: async () => [{ id: 10, name: 'Algodão Doce', quantity: 5 }, { id: 20, name: 'Pula-Pula', quantity: 5 }] },
        eventItem: { deleteMany: async () => {} },
        eventExternalRental: { deleteMany: async () => {} }
    });

    await service.upsertEvent({
        date: '2027-02-10',
        endDate: '2027-02-11',
        startTime: '14:00',
        endTime: '18:00',
        eventObservations: 'Montagem no 2º andar (recado interno)',
        items: [
            { id: 10, quantity: 1, price: 350, isGift: false, specification: '  sem açúcar   e monitor  ' },
            { id: 20, quantity: 1, price: 250, isGift: true, specification: 'pula-pula pequeno' }
        ],
        externalRentals: [
            { description: 'Pipoqueira', quantity: 1, cost: 150, price: 300, isGift: true, specification: 'sem sal' }
        ],
        dateOverrides: {
            '2027-02-11': {
                items: [
                    { id: 10, quantity: 1, price: 999, isGift: true, specification: '  sem açúcar  ' }
                ]
            }
        }
    }, { id: 'u1' });

    assert.equal(savedPayload.eventObservations, 'Montagem no 2º andar (recado interno)');
    assert.equal(savedPayload.items.create.length, 2);
    assert.equal(savedPayload.items.create[0].isGift, false);
    assert.equal(savedPayload.items.create[0].price, 350);
    assert.equal(savedPayload.items.create[0].specification, 'sem açúcar e monitor');
    assert.equal(savedPayload.items.create[1].isGift, true);
    assert.equal(savedPayload.items.create[1].price, 0);
    assert.equal(savedPayload.items.create[1].specification, 'pula-pula pequeno');

    assert.equal(savedPayload.externalRentals.create.length, 1);
    assert.equal(savedPayload.externalRentals.create[0].cost, 150);
    assert.equal(savedPayload.externalRentals.create[0].price, 0);
    assert.equal(savedPayload.externalRentals.create[0].isGift, true);
    assert.equal(savedPayload.externalRentals.create[0].specification, 'sem sal');

    const overridesParsed = JSON.parse(savedPayload.dateOverrides);
    assert.equal(overridesParsed['2027-02-11'].items[0].isGift, true);
    assert.equal(overridesParsed['2027-02-11'].items[0].price, 0);
    assert.equal(overridesParsed['2027-02-11'].items[0].specification, 'sem açúcar');

    // Especificidade longa demais (> 300 chars) é rejeitada com 400 antes de gravar
    await assert.rejects(
        service.upsertEvent({
            date: '2027-02-12',
            startTime: '14:00',
            endTime: '18:00',
            items: [{ id: 10, quantity: 1, price: 100, specification: 'a'.repeat(301) }]
        }, { id: 'u1' }),
        e => e.status === 400
    );
});

test('EventService.getPublicEvent expõe isGift/specification sem vazar eventObservations e updatePublicEvent protege newItems', async () => {
    const mockEvent = {
        id: 4001,
        date: '2027-03-01',
        endDate: null,
        startTime: '14:00',
        endTime: '18:00',
        timeSlots: null,
        contractedHours: null,
        excludedDates: null,
        dateOverrides: null,
        eventObservations: 'RECADO INTERNO SECRETO',
        subtotal: 350,
        price: 350,
        items: [
            { id: 1, toyId: 10, quantity: 1, price: 350, isGift: false, specification: 'sem açúcar e monitor', startTime: null, endTime: null, toy: { id: 10, name: 'Algodão Doce' } },
            { id: 2, toyId: 20, quantity: 1, price: 0, isGift: true, specification: null, startTime: null, endTime: null, toy: { id: 20, name: 'Piscina de Bolinhas' } },
            { id: 3, toyId: 30, quantity: 1, price: null, isGift: false, specification: null, startTime: null, endTime: null, toy: { id: 30, name: 'Pula-Pula' } }
        ],
        company: null
    };

    let createdNewItems = null;
    const service = serviceWith({
        event: {
            findUnique: async () => mockEvent,
            findMany: async () => [],
            update: async ({ data }) => ({ ...mockEvent, ...data })
        },
        eventItem: {
            createMany: async ({ data }) => { createdNewItems = data; }
        },
        toy: { findMany: async () => [{ id: 10, name: 'Algodão Doce', quantity: 5 }, { id: 20, name: 'Piscina de Bolinhas', quantity: 5 }, { id: 30, name: 'Pula-Pula', quantity: 5 }] },
        pushSubscription: { findMany: async () => [] }
    });

    const pub = await service.getPublicEvent(4001);
    assert.equal('eventObservations' in pub, false);
    assert.equal(pub.items[0].isGift, false);
    assert.equal(pub.items[0].specification, 'sem açúcar e monitor');
    assert.equal(pub.items[0].adicionadoPeloCliente, false);
    assert.equal(pub.items[1].isGift, true);
    assert.equal(pub.items[1].precoUnitario, 0);
    assert.equal(pub.items[1].adicionadoPeloCliente, false);
    assert.equal(pub.items[2].adicionadoPeloCliente, true);

    // Tentativa de cliente injetar isGift=true ou specification em newItems é neutralizada
    await service.updatePublicEvent(4001, {
        clientType: 'PF',
        clientName: 'Cliente Teste',
        date: '2027-03-01',
        startTime: '14:00',
        endTime: '18:00',
        newItems: [{ id: 30, quantity: 1, isGift: true, specification: 'tentativa cliente' }]
    });
    assert.equal(createdNewItems.length, 1);
    assert.equal(createdNewItems[0].isGift, false);
    assert.equal(createdNewItems[0].specification, null);
    assert.equal(createdNewItems[0].price, null);
});

test('PropostaService suporta isGift (zera no subtotal/total) e specification em upsert, duplicação e view pública', async () => {
    const fs = require('node:fs');
    const vm = require('node:vm');
    let savedCreate = null;
    let duplicatedCreate = null;
    const mod = { exports: {} };
    vm.runInNewContext(fs.readFileSync(require.resolve('../services/PropostaService'), 'utf8'), {
        module: mod, console, process,
        require: name => {
            if (name === '../prisma/client') {
                return {
                    proposta: {
                        findUnique: async ({ where }) => {
                            if (where.slug === 'festa-teste-1234') {
                                return {
                                    id: 9001,
                                    slug: 'festa-teste-1234',
                                    status: 'sent',
                                    viewedAt: null,
                                    clientName: 'Maria',
                                    showPrices: true,
                                    subtotal: 400,
                                    total: 400,
                                    template: null,
                                    items: [
                                        { id: 1, toyId: 10, quantity: 1, unitPrice: 400, isGift: false, specification: 'sem açúcar e monitor', order: 0, toyNameSnapshot: 'Algodão Doce', toyImageSnapshot: null, toy: null },
                                        { id: 2, toyId: 20, quantity: 1, unitPrice: 0, isGift: true, specification: null, order: 1, toyNameSnapshot: 'Pula-Pula', toyImageSnapshot: null, toy: null }
                                    ]
                                };
                            }
                            if (where.id === 9001) {
                                return {
                                    id: 9001,
                                    slug: 'festa-teste-1234',
                                    status: 'draft',
                                    clientName: 'Maria',
                                    showPrices: true,
                                    subtotal: 400,
                                    total: 400,
                                    items: [
                                        { id: 1, toyId: 10, quantity: 1, unitPrice: 400, isGift: false, specification: 'sem açúcar e monitor', order: 0, toyNameSnapshot: 'Algodão Doce', toyImageSnapshot: null },
                                        { id: 2, toyId: 20, quantity: 1, unitPrice: 0, isGift: true, specification: null, order: 1, toyNameSnapshot: 'Pula-Pula', toyImageSnapshot: null }
                                    ]
                                };
                            }
                            return null;
                        },
                        upsert: async ({ create }) => {
                            savedCreate = create;
                            return { ...create, items: create.items.create };
                        },
                        create: async ({ data }) => {
                            duplicatedCreate = data;
                            return { ...data, items: data.items.create };
                        },
                        update: async () => ({})
                    },
                    propostaItem: { deleteMany: async () => {} },
                    toy: {
                        findMany: async () => [
                            { id: 10, name: 'Algodão Doce', imageUrl: null, photos: [] },
                            { id: 20, name: 'Pula-Pula', imageUrl: null, photos: [] }
                        ]
                    }
                };
            }
            if (name === './audit') return { logAudit() {}, computeChanges() { return []; } };
            if (name === './PropostaTemplateService') return {};
            return require(name);
        }
    });
    const PropostaService = mod.exports;

    await PropostaService.upsertProposta({
        clientName: 'Maria',
        showPrices: true,
        items: [
            { toyId: 10, quantity: 1, unitPrice: 400, isGift: false, specification: '  sem açúcar e monitor ' },
            { toyId: 20, quantity: 1, unitPrice: 300, isGift: true, specification: '' }
        ]
    }, { id: 'u1' });

    assert.equal(savedCreate.subtotal, 400);
    assert.equal(savedCreate.total, 400);
    assert.equal(savedCreate.items.create[0].isGift, false);
    assert.equal(savedCreate.items.create[0].specification, 'sem açúcar e monitor');
    assert.equal(savedCreate.items.create[1].isGift, true);
    assert.equal(savedCreate.items.create[1].unitPrice, 0);
    assert.equal(savedCreate.items.create[1].specification, null);

    await PropostaService.duplicateProposta(9001, { id: 'u1' });
    assert.equal(duplicatedCreate.items.create[0].specification, 'sem açúcar e monitor');
    assert.equal(duplicatedCreate.items.create[1].isGift, true);
    assert.equal(duplicatedCreate.items.create[1].unitPrice, 0);

    const pub = await PropostaService.getPublicProposta('festa-teste-1234');
    assert.equal(pub.items[0].specification, 'sem açúcar e monitor');
    assert.equal(pub.items[0].isGift, false);
    assert.equal(pub.items[1].isGift, true);
    assert.equal(pub.items[1].unitPrice, 0);
});

test('EventService.upsertEvent preserva pixKey em saves parciais que nao enviam o campo e atualiza quando enviado', async () => {
    let lastUpdate = null;
    const existing = {
        id: 5001,
        code: 1600,
        date: '2027-04-10',
        startTime: '14:00',
        endTime: '18:00',
        pixKey: '62999998888',
        items: [{ toyId: 10, quantity: 1, price: 300 }]
    };
    const service = serviceWith({
        event: {
            findUnique: async () => existing,
            findMany: async () => [],
            upsert: async ({ update }) => {
                lastUpdate = update;
                return { ...existing, ...update, items: update.items.create, externalRentals: [] };
            }
        },
        toy: { findMany: async () => [{ id: 10, name: 'Algodão Doce', quantity: 5 }] },
        eventItem: { deleteMany: async () => {} },
        eventExternalRental: { deleteMany: async () => {} }
    });

    // Save sem pixKey no payload -> campo não deve ser zerado
    await service.upsertEvent({
        id: 5001,
        date: '2027-04-10',
        startTime: '14:00',
        endTime: '18:00',
        items: [{ id: 10, quantity: 1, price: 300, specification: 'sem açúcar' }]
    }, { id: 'u1' });
    assert.equal('pixKey' in lastUpdate, false);

    // Save com pixKey explícita (edição do link de cadastro) -> atualiza pixKey
    await service.upsertEvent({
        id: 5001,
        date: '2027-04-10',
        startTime: '14:00',
        endTime: '18:00',
        pixKey: 'contato@aerofestas.com.br',
        items: [{ id: 10, quantity: 1, price: 0, isGift: true }]
    }, { id: 'u1' });
    assert.equal(lastUpdate.pixKey, 'contato@aerofestas.com.br');
});
