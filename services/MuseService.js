const crypto = require('crypto');
const prisma = require('../prisma/client');
const reservations = require('../js/eventReservations');
const EventService = require('./EventService');
const AIService = require('./AIService');
const { logAudit } = require('./audit');
const { uploadReceipt, normalizeReceiptMime, ALLOWED_RECEIPT_MIME } = require('./ReceiptUploadService');
const {
    MAX_DIAS_PERIODO,
    isIsoDate,
    countDaysInRange,
    eventActiveDates,
    parseExcludedDates
} = require('../utils/eventDates');

const MAX_RANGE_DAYS = 90;
const SAO_PAULO_TZ = 'America/Sao_Paulo';

/**
 * Cria um Error com status HTTP associado.
 * @param {number} status
 * @param {string} message
 */
function httpError(status, message) {
    const err = new Error(message);
    err.status = status;
    return err;
}

/**
 * Retorna a data civil atual (YYYY-MM-DD) no fuso America/Sao_Paulo.
 * @param {Date} [now]
 * @returns {string}
 */
function getTodaySaoPaulo(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: SAO_PAULO_TZ,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(now);

    const map = {};
    for (const p of parts) map[p.type] = p.value;
    return `${map.year}-${map.month}-${map.day}`;
}

/**
 * Retorna ano e mês (1-12) atuais no fuso America/Sao_Paulo.
 * @param {Date} [now]
 * @returns {{ mes: number, ano: number }}
 */
function getCurrentMonthYearSaoPaulo(now = new Date()) {
    const today = getTodaySaoPaulo(now);
    const [ano, mes] = today.split('-').map(Number);
    return { mes, ano };
}

/**
 * Soma N dias a uma data ISO (YYYY-MM-DD) usando aritmética UTC ao meio-dia (sem shift de fuso).
 * @param {string} isoDate
 * @param {number} deltaDays
 * @returns {string}
 */
function addDaysIso(isoDate, deltaDays) {
    const d = new Date(`${isoDate}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + deltaDays);
    return d.toISOString().slice(0, 10);
}

/**
 * Valida e normaliza uma janela [inicio, fim] com teto de MAX_RANGE_DAYS dias.
 * @param {string|undefined} rawInicio
 * @param {string|undefined} rawFim
 * @param {{ defaultDays?: number, defaultToCurrentMonth?: boolean }} [opts]
 * @returns {{ inicio: string, fim: string }}
 */
function resolveDateRange(rawInicio, rawFim, opts = {}) {
    let inicio = rawInicio ? String(rawInicio).trim() : '';
    let fim = rawFim ? String(rawFim).trim() : '';

    if (!inicio && !fim) {
        if (opts.defaultToCurrentMonth) {
            const { mes, ano } = getCurrentMonthYearSaoPaulo();
            return getMonthBounds(mes, ano);
        }
        inicio = getTodaySaoPaulo();
        fim = addDaysIso(inicio, opts.defaultDays ?? 7);
    } else if (inicio && !fim) {
        if (!isIsoDate(inicio)) throw httpError(400, 'Parâmetro "inicio" inválido. Use o formato YYYY-MM-DD.');
        fim = addDaysIso(inicio, opts.defaultDays ?? 7);
    } else if (!inicio && fim) {
        if (!isIsoDate(fim)) throw httpError(400, 'Parâmetro "fim" inválido. Use o formato YYYY-MM-DD.');
        inicio = addDaysIso(fim, -(opts.defaultDays ?? 7));
    } else {
        if (!isIsoDate(inicio)) throw httpError(400, 'Parâmetro "inicio" inválido. Use o formato YYYY-MM-DD.');
        if (!isIsoDate(fim)) throw httpError(400, 'Parâmetro "fim" inválido. Use o formato YYYY-MM-DD.');
    }

    if (inicio > fim) {
        throw httpError(400, 'A data "inicio" não pode ser posterior à data "fim".');
    }
    if (countDaysInRange(inicio, fim) > MAX_RANGE_DAYS) {
        throw httpError(400, `Período muito longo (máximo de ${MAX_RANGE_DAYS} dias por consulta).`);
    }

    return { inicio, fim };
}

/**
 * Retorna os limites YYYY-MM-DD de um mês/ano (1-12).
 * @param {number} mes
 * @param {number} ano
 */
function getMonthBounds(mes, ano) {
    const mStr = String(mes).padStart(2, '0');
    const lastDay = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
    return {
        inicio: `${ano}-${mStr}-01`,
        fim: `${ano}-${mStr}-${String(lastDay).padStart(2, '0')}`
    };
}

/**
 * Valida e resolve mês (1-12) e ano (2000-2100).
 */
function resolveMonthYear(rawMes, rawAno) {
    const current = getCurrentMonthYearSaoPaulo();
    const mes = (rawMes !== undefined && rawMes !== '') ? Number(rawMes) : current.mes;
    const ano = (rawAno !== undefined && rawAno !== '') ? Number(rawAno) : current.ano;

    if (!Number.isInteger(mes) || mes < 1 || mes > 12) {
        throw httpError(400, 'Parâmetro "mes" inválido (use 1 a 12).');
    }
    if (!Number.isInteger(ano) || ano < 2000 || ano > 2100) {
        throw httpError(400, 'Parâmetro "ano" inválido (use 2000 a 2100).');
    }

    const { inicio, fim } = getMonthBounds(mes, ano);
    return { mes, ano, inicio, fim, monthStr: `${ano}-${String(mes).padStart(2, '0')}` };
}

function isEventActive(ev) {
    return !!ev && ev.eventType !== 'meeting' && ev.status !== 'cancelado' && ev.paymentStatus !== 'Cancelado';
}

function isNotCancelled(ev) {
    return !!ev && ev.status !== 'cancelado' && ev.paymentStatus !== 'Cancelado';
}

/**
 * DTO sanitizado de evento para a API do Muse (whitelist estrita).
 * Exclui CPF, CNPJ, RG, nascimento, redes sociais, contratos, assinaturas, PIX e IPs.
 */
function formatMuseEvent(ev, rangeStart = null, rangeEnd = null) {
    if (!ev) return null;

    const endDate = ev.endDate && ev.endDate > ev.date ? ev.endDate : ev.date;
    const isMultiDay = Boolean(ev.endDate && ev.endDate > ev.date);

    return {
        id: ev.id,
        codigo: ev.code != null ? `#${ev.code}` : null,
        tipo: ev.eventType || 'event',
        status: ev.status || null,
        situacaoPrefeitura: ev.municipalityStatus || null,
        cliente: {
            nome: ev.clientName || null,
            tipo: ev.clientType || null,
            telefone: ev.clientPhone || null,
            telefoneReserva: ev.clientPhoneBackup || null,
            representanteNome: ev.repName || null,
            representanteTelefone: ev.repPhone || null
        },
        datas: {
            inicio: ev.date,
            fim: endDate,
            multiDia: isMultiDay,
            diasAtivos: eventActiveDates(ev, rangeStart, rangeEnd),
            datasExcluidas: parseExcludedDates(ev.excludedDates),
            saidaDeposito: ev.departureAt || null,
            liberacaoDeposito: ev.availableAt || null
        },
        horarios: {
            inicio: ev.startTime || null,
            fim: ev.endTime || null,
            formatado: reservations.formatTimeSlots(ev, 'short') || null,
            duracaoContratadaHoras: ev.contractedHours ?? null,
            blocos: reservations.parseTimeSlots(ev.timeSlots)
        },
        local: {
            endereco: ev.clientAddress || null,
            complemento: ev.complemento || null,
            referencia: ev.referencia || null,
            bairro: ev.bairro || null,
            cidade: ev.cidade || null,
            uf: ev.uf || null,
            cep: ev.cep || null
        },
        aniversariante: ev.isBirthday ? { nome: ev.birthdayPersonName || null } : null,
        brinquedos: (ev.items || []).map(i => ({
            toyId: i.toyId ?? null,
            nome: i.toy?.name || 'Item',
            quantidade: i.quantity || 1,
            ...(i.isGift ? { brinde: true } : {}),
            ...(i.specification ? { especificidade: i.specification } : {}),
            ...(i.startTime && i.endTime ? { horaInicio: i.startTime, horaFim: i.endTime } : {})
        })),
        locacoesExternas: (ev.externalRentals || []).map(r => ({
            descricao: r.description,
            quantidade: r.quantity || 1,
            fornecedor: r.supplier || null,
            custo: Number(r.cost) || 0,
            ...(r.isGift ? { brinde: true } : {}),
            ...(r.specification ? { especificidade: r.specification } : {}),
            ...(r.startTime && r.endTime ? { horaInicio: r.startTime, horaFim: r.endTime } : {})
        })),
        equipe: {
            monitoresEscalados: (ev.assignments || []).map(a => ({
                monitorId: a.monitorId,
                nome: a.monitor?.nome || 'Monitor',
                papel: a.papel || 'monitor',
                dia: a.dia || null,
                horaChegadaGalpao: a.horaChegadaGalpao || null
            })),
            textoLegado: ev.monitor || null
        },
        rota: ev.route ? {
            id: ev.route.id,
            baseCity: ev.route.baseCity,
            departureAt: ev.route.departureAt,
            availableAt: ev.route.availableAt,
            veiculos: (ev.route.vehicles || []).map(v => ({
                nome: v.vehicleName,
                placa: v.vehiclePlate || null,
                temCarreta: Boolean(v.hasTrailer)
            }))
        } : null,
        financeiro: {
            valorTotal: ev.price ?? null,
            subtotal: ev.subtotal ?? null,
            taxaEntrega: ev.deliveryFee ?? null,
            desconto: ev.discountValue ?? null,
            tipoDesconto: ev.discountType || null,
            sinal: ev.signalAmount ?? null,
            sinalRecebido: Boolean(ev.signalReceived),
            statusPagamento: ev.paymentStatus || null,
            vendaIngresso: Boolean(ev.isTicketSale),
            valorEstimado: ev.estimatedValue ?? null,
            liquidoIngresso: ev.ticketNetTotal ?? null
        },
        observacoes: ev.eventObservations || null,
        pedidoAlteracaoCliente: ev.clientChangeNote || null
    };
}

const EVENT_MUSE_INCLUDE = {
    items: {
        include: {
            toy: { select: { id: true, name: true, quantity: true } }
        }
    },
    assignments: {
        include: {
            monitor: { select: { id: true, nome: true } }
        }
    },
    externalRentals: true,
    route: {
        include: {
            vehicles: { orderBy: { order: 'asc' } }
        }
    }
};

/**
 * Calcula intervalos ocupados por uma alocação de monitor em um evento.
 */
function assignmentIntervals(ev, dia) {
    if (ev.eventType === 'meeting') {
        const d = dia || ev.date;
        if (!d) return [];
        return [{ start: `${d}T${ev.startTime || '00:00'}`, end: `${d}T${ev.endTime || '24:00'}` }];
    }

    const baseIntervals = reservations.localIntervals(ev);
    if (dia) {
        const filtered = baseIntervals.filter(i => i.start.slice(0, 10) === dia);
        if (filtered.length > 0) return filtered;
        return [{ start: `${dia}T${ev.startTime || '00:00'}`, end: `${dia}T${ev.endTime || '24:00'}` }];
    }
    return reservations.intervals(ev);
}

/**
 * Detecta conflitos de escala de monitores e eventos sem equipe no período.
 */
function computeAgendaAlerts(activeEvents, inventory) {
    const semEquipe = [];
    for (const ev of activeEvents) {
        if (ev.eventType === 'meeting') continue;
        const temEscalados = Array.isArray(ev.assignments) && ev.assignments.length > 0;
        const temLegado = Boolean(ev.monitor && String(ev.monitor).trim());
        if (!temEscalados && !temLegado) {
            semEquipe.push({
                eventoId: ev.id,
                codigo: ev.code != null ? `#${ev.code}` : null,
                clienteNome: ev.clientName || null,
                data: ev.date
            });
        }
    }

    // Conflitos de monitor: mesmo monitorId em dois eventos diferentes com horários sobrepostos
    const byMonitor = new Map();
    for (const ev of activeEvents) {
        for (const a of (ev.assignments || [])) {
            if (!a.monitorId) continue;
            const list = byMonitor.get(a.monitorId) || [];
            list.push({
                ev,
                monitorNome: a.monitor?.nome || 'Monitor',
                dia: a.dia || null,
                intervals: assignmentIntervals(ev, a.dia)
            });
            byMonitor.set(a.monitorId, list);
        }
    }

    const conflitosMonitor = [];
    const seenPairs = new Set();
    for (const [monitorId, entries] of byMonitor.entries()) {
        for (let i = 0; i < entries.length; i++) {
            for (let j = i + 1; j < entries.length; j++) {
                const a = entries[i];
                const b = entries[j];
                if (a.ev.id === b.ev.id) continue;

                const hasOverlap = a.intervals.some(ia =>
                    b.intervals.some(ib => reservations.overlap(ia, ib))
                );
                if (!hasOverlap) continue;

                const pairIds = [a.ev.id, b.ev.id].sort((x, y) => x - y);
                const pairKey = `${monitorId}:${pairIds[0]}:${pairIds[1]}`;
                if (seenPairs.has(pairKey)) continue;
                seenPairs.add(pairKey);

                conflitosMonitor.push({
                    monitorId,
                    monitorNome: a.monitorNome,
                    eventos: [
                        {
                            eventoId: a.ev.id,
                            codigo: a.ev.code != null ? `#${a.ev.code}` : null,
                            clienteNome: a.ev.clientName || null,
                            data: a.ev.date,
                            horario: reservations.formatTimeSlots(a.ev, 'short') || null
                        },
                        {
                            eventoId: b.ev.id,
                            codigo: b.ev.code != null ? `#${b.ev.code}` : null,
                            clienteNome: b.ev.clientName || null,
                            data: b.ev.date,
                            horario: reservations.formatTimeSlots(b.ev, 'short') || null
                        }
                    ]
                });
            }
        }
    }

    // Conflitos de estoque entre os eventos ativos de locação
    const conflitosEstoque = [];
    const rentalEvents = activeEvents.filter(isEventActive);
    for (let i = 0; i < rentalEvents.length; i++) {
        const ev = rentalEvents[i];
        const others = rentalEvents.filter((_, idx) => idx !== i);
        const stockErr = reservations.conflict(ev, others, inventory);
        if (stockErr) {
            conflitosEstoque.push({
                eventoId: ev.id,
                codigo: ev.code != null ? `#${ev.code}` : null,
                clienteNome: ev.clientName || null,
                data: ev.date,
                detalhe: stockErr
            });
        }
    }

    return { semEquipe, conflitosMonitor, conflitosEstoque };
}

/**
 * Lista eventos da agenda no período com alertas operacionais.
 */
async function listAgenda({ inicio, fim, incluirCancelados = false, tipo } = {}) {
    const range = resolveDateRange(inicio, fim, { defaultDays: 7 });

    if (tipo && !['event', 'meeting'].includes(tipo)) {
        throw httpError(400, 'Parâmetro "tipo" inválido (use "event" ou "meeting").');
    }

    const candidates = await prisma.event.findMany({
        where: {
            OR: [
                { date: { lte: range.fim }, OR: [{ endDate: { gte: range.inicio } }, { date: { gte: range.inicio } }] },
                { departureAt: { lte: `${range.fim}T24:00` }, availableAt: { gt: `${range.inicio}T00:00` } }
            ]
        },
        include: EVENT_MUSE_INCLUDE,
        orderBy: [{ date: 'asc' }, { startTime: 'asc' }]
    });

    const filtered = candidates.filter(ev => {
        if (!incluirCancelados && !isNotCancelled(ev)) return false;
        if (tipo && (ev.eventType || 'event') !== tipo) return false;
        return true;
    });

    filtered.sort((a, b) => {
        const dc = String(a.date || '').localeCompare(String(b.date || ''));
        if (dc !== 0) return dc;
        return String(a.startTime || '').localeCompare(String(b.startTime || ''));
    });

    const activeForAlerts = candidates.filter(isNotCancelled);
    const inventory = await prisma.toy.findMany({
        select: { id: true, name: true, quantity: true }
    });
    const alertas = computeAgendaAlerts(activeForAlerts, inventory);

    return {
        periodo: { inicio: range.inicio, fim: range.fim },
        total: filtered.length,
        eventos: filtered.map(ev => formatMuseEvent(ev, range.inicio, range.fim)),
        alertas
    };
}

/**
 * Busca um único evento por ID numérico ou código (#1001 / 1001).
 */
async function getAgendaById(idOrCode) {
    const raw = String(idOrCode || '').trim();
    if (!raw) throw httpError(400, 'Identificador do evento obrigatório.');

    const cleanCode = raw.startsWith('#') ? raw.slice(1).trim() : raw;
    let ev = null;

    if (!raw.startsWith('#') && /^\d+(\.\d+)?$/.test(raw)) {
        const numId = parseFloat(raw);
        if (Number.isFinite(numId)) {
            ev = await prisma.event.findUnique({
                where: { id: numId },
                include: EVENT_MUSE_INCLUDE
            });
        }
    }

    if (!ev && /^\d+$/.test(cleanCode)) {
        const codeInt = parseInt(cleanCode, 10);
        if (Number.isSafeInteger(codeInt)) {
            ev = await prisma.event.findUnique({
                where: { code: codeInt },
                include: EVENT_MUSE_INCLUDE
            });
        }
    }

    if (!ev) return null;
    return formatMuseEvent(ev);
}

/**
 * Interpreta o parâmetro `brinquedos` (JSON ou "toyId:qty,toyId:qty").
 */
function parseBrinquedosQuery(raw) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return [];
    const text = String(raw).trim();

    if (text.startsWith('[')) {
        let parsed;
        try {
            parsed = JSON.parse(text);
        } catch {
            throw httpError(400, 'Parâmetro "brinquedos" JSON inválido.');
        }
        if (!Array.isArray(parsed)) {
            throw httpError(400, 'Parâmetro "brinquedos" deve ser uma lista.');
        }
        return parsed.map(item => {
            const toyId = Number(item.toyId ?? item.id);
            const quantity = parseInt(item.quantity ?? item.quantidade ?? 1, 10);
            if (!Number.isFinite(toyId) || !Number.isInteger(quantity) || quantity < 1) {
                throw httpError(400, 'Item inválido em "brinquedos".');
            }
            return { toyId, quantity };
        });
    }

    return text.split(',').map(part => {
        const [idStr, qtyStr] = part.trim().split(':');
        const toyId = Number(idStr);
        const quantity = qtyStr !== undefined ? parseInt(qtyStr, 10) : 1;
        if (!Number.isFinite(toyId) || !Number.isInteger(quantity) || quantity < 1) {
            throw httpError(400, 'Formato inválido em "brinquedos". Use JSON ou "id:qtd,id:qtd".');
        }
        return { toyId, quantity };
    });
}

/**
 * Consulta disponibilidade de data/horário e estoque por brinquedo.
 */
async function checkAvailability({ data, dataFim, horaInicio, horaFim, brinquedos } = {}) {
    if (!data || !isIsoDate(String(data).trim())) {
        throw httpError(400, 'Parâmetro "data" obrigatório no formato YYYY-MM-DD.');
    }
    const startDate = String(data).trim();
    const endDate = dataFim && String(dataFim).trim() ? String(dataFim).trim() : null;
    if (endDate && !isIsoDate(endDate)) {
        throw httpError(400, 'Parâmetro "dataFim" inválido. Use o formato YYYY-MM-DD.');
    }
    if (endDate && endDate < startDate) {
        throw httpError(400, 'A data "dataFim" não pode ser anterior à "data".');
    }
    if (countDaysInRange(startDate, endDate) > MAX_DIAS_PERIODO) {
        throw httpError(400, `Período muito longo (máximo de ${MAX_DIAS_PERIODO} dias).`);
    }

    const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
    const effStart = horaInicio ? String(horaInicio).trim() : null;
    const effEnd = horaFim ? String(horaFim).trim() : null;
    if (effStart && !timeRe.test(effStart)) throw httpError(400, 'Parâmetro "horaInicio" inválido (use HH:MM).');
    if (effEnd && !timeRe.test(effEnd)) throw httpError(400, 'Parâmetro "horaFim" inválido (use HH:MM).');

    const requestedItems = parseBrinquedosQuery(brinquedos);

    const scheduleCheck = await EventService.checkAvailability({
        date: startDate,
        endDate: endDate || undefined,
        startTime: effStart || undefined,
        endTime: effEnd || undefined
    });

    const requestedDays = eventActiveDates({ date: startDate, endDate });
    const rangeStart = requestedDays[0];
    const rangeEnd = requestedDays[requestedDays.length - 1];

    const candidates = await prisma.event.findMany({
        where: {
            OR: [
                { date: { lte: rangeEnd }, OR: [{ endDate: { gte: rangeStart } }, { date: { gte: rangeStart } }] },
                { departureAt: { lte: `${rangeEnd}T24:00` }, availableAt: { gt: `${rangeStart}T00:00` } }
            ],
            status: { not: 'cancelado' }
        },
        include: EVENT_MUSE_INCLUDE,
        orderBy: [{ date: 'asc' }, { startTime: 'asc' }]
    });

    const activeCandidates = candidates.filter(isNotCancelled);
    const inventory = await prisma.toy.findMany({
        select: { id: true, name: true, quantity: true },
        orderBy: { name: 'asc' }
    });

    const isMultiDay = Boolean(endDate && endDate > startDate);
    const isContinuous = Boolean(isMultiDay && effStart && effEnd && effEnd <= effStart);
    const windows = requestedDays.map((iso, idx) => ({
        start: `${iso}T${(isContinuous && requestedDays.length >= 2) ? (idx === 0 ? effStart : '00:00') : (effStart || '00:00')}`,
        end: `${iso}T${(isContinuous && requestedDays.length >= 2) ? (idx === requestedDays.length - 1 ? effEnd : '24:00') : (effEnd || '24:00')}`
    }));

    const requestedMap = new Map(requestedItems.map(i => [i.toyId, i.quantity]));
    const estoque = [];
    const conflitosBrinquedos = [];

    for (const toy of inventory) {
        if (requestedMap.size > 0 && !requestedMap.has(toy.id)) continue;

        let peakReserved = 0;
        for (const win of windows) {
            const resQty = reservations.reserved(toy.id, win, activeCandidates);
            if (resQty > peakReserved) peakReserved = resQty;
        }
        const total = toy.quantity || 0;
        const disponivelQtd = Math.max(0, total - peakReserved);

        const entry = {
            toyId: toy.id,
            nome: toy.name,
            total,
            reservado: peakReserved,
            disponivel: disponivelQtd
        };

        if (requestedMap.has(toy.id)) {
            const solicitado = requestedMap.get(toy.id);
            entry.solicitado = solicitado;
            entry.atende = solicitado <= disponivelQtd;
            if (!entry.atende) {
                conflitosBrinquedos.push({
                    toyId: toy.id,
                    nome: toy.name,
                    solicitado,
                    disponivel: disponivelQtd,
                    total
                });
            }
        }

        estoque.push(entry);
    }

    for (const reqItem of requestedItems) {
        if (!inventory.some(t => t.id === reqItem.toyId)) {
            conflitosBrinquedos.push({
                toyId: reqItem.toyId,
                nome: 'Brinquedo não encontrado',
                solicitado: reqItem.quantity,
                disponivel: 0,
                total: 0
            });
        }
    }

    // Quando brinquedos específicos são consultados, a disponibilidade real depende do estoque deles
    // (dois eventos no mesmo horário são permitidos se houver estoque suficiente).
    const disponivel = requestedItems.length > 0
        ? conflitosBrinquedos.length === 0
        : Boolean(scheduleCheck.available);

    let motivo = scheduleCheck.reason || null;
    if (requestedItems.length > 0) {
        motivo = conflitosBrinquedos.length > 0
            ? `Estoque insuficiente para: ${conflitosBrinquedos.map(c => `${c.nome} (pedido ${c.solicitado}, disponível ${c.disponivel})`).join('; ')}.`
            : null;
    }

    return {
        disponivel,
        motivo,
        datasConflito: scheduleCheck.conflictDates || [],
        periodo: {
            inicio: startDate,
            fim: endDate || startDate,
            horaInicio: effStart,
            horaFim: effEnd
        },
        eventosNoPeriodo: activeCandidates.map(ev => ({
            id: ev.id,
            codigo: ev.code != null ? `#${ev.code}` : null,
            tipo: ev.eventType || 'event',
            clienteNome: ev.clientName || null,
            inicio: ev.date,
            fim: ev.endDate && ev.endDate > ev.date ? ev.endDate : ev.date,
            horario: reservations.formatTimeSlots(ev, 'short') || null
        })),
        estoque,
        conflitosBrinquedos
    };
}

/**
 * Lista o catálogo de brinquedos e quantidades em estoque.
 */
async function listToys() {
    const toys = await prisma.toy.findMany({
        select: { id: true, name: true, quantity: true, defaultPrice: true },
        orderBy: { name: 'asc' }
    });

    return {
        total: toys.length,
        brinquedos: toys.map(t => ({
            id: t.id,
            nome: t.name,
            quantidadeTotal: t.quantity,
            precoSugerido: t.defaultPrice ?? null
        }))
    };
}

// --- HELPERS FINANCEIROS (fiel a routes/finance.js, sem alterar o arquivo original) ---

function parseExcludedDatesFin(evt) {
    if (!evt.excludedDates) return [];
    if (Array.isArray(evt.excludedDates)) return evt.excludedDates;
    try { return JSON.parse(evt.excludedDates) || []; } catch { return []; }
}

function eventActiveDatesFin(evt) {
    const start = evt.date;
    if (!start) return [];
    const end = (evt.endDate && evt.endDate >= start) ? evt.endDate : start;
    if (evt.eventType === 'meeting' || end === start) return [start];
    const excluded = new Set(parseExcludedDatesFin(evt));
    const out = [];
    const d = new Date(start + 'T00:00:00');
    const ed = new Date(end + 'T00:00:00');
    while (d <= ed) {
        const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        if (!excluded.has(iso)) out.push(iso);
        d.setDate(d.getDate() + 1);
    }
    return out;
}

function subtotalOfItemsFin(items) {
    return (items || []).reduce((a, i) => a + ((i.price != null ? Number(i.price) : 0) * (i.quantity || 1)), 0);
}

function parseOverridesFin(evt) {
    if (!evt.dateOverrides) return {};
    if (typeof evt.dateOverrides === 'object') return evt.dateOverrides;
    try { return JSON.parse(evt.dateOverrides) || {}; } catch { return {}; }
}

function dayValueFin(dayIso, basePerDay, overrides) {
    const ov = overrides[dayIso];
    if (ov && Array.isArray(ov.items)) return (ov.subtotal != null) ? Number(ov.subtotal) : subtotalOfItemsFin(ov.items);
    return basePerDay;
}

function eventFractionInRange(evt, startStr, endStr) {
    const active = eventActiveDatesFin(evt);
    if (!active.length) return 0;
    if (evt.isTicketSale || (evt.revenueMode || 'perDay') === 'upfront') {
        return (evt.date >= startStr && evt.date <= endStr) ? 1 : 0;
    }
    const overrides = parseOverridesFin(evt);
    const basePerDay = subtotalOfItemsFin(evt.items);
    const weights = active.map(d => dayValueFin(d, basePerDay, overrides));
    let totalW = weights.reduce((a, b) => a + b, 0);
    const useCount = totalW <= 0;
    if (useCount) totalW = active.length;
    let rangeW = 0;
    active.forEach((d, i) => { if (d >= startStr && d <= endStr) rangeW += (useCount ? 1 : weights[i]); });
    return totalW > 0 ? rangeW / totalW : 0;
}

function eventRevenueInRange(evt, startStr, endStr) {
    if (evt.isTicketSale) {
        if (evt.ticketNetTotal == null) return 0;
        return (evt.date >= startStr && evt.date <= endStr) ? (Number(evt.ticketNetTotal) || 0) : 0;
    }
    return (Number(evt.price) || 0) * eventFractionInRange(evt, startStr, endStr);
}

function eventRentalsInRange(evt, startStr, endStr) {
    const rentals = (evt.externalRentals || []).reduce((s, r) => s + (Number(r.cost) || 0), 0);
    if (!rentals) return 0;
    return rentals * eventFractionInRange(evt, startStr, endStr);
}

function parseInstallmentDatesFE(fe) {
    const raw = fe.installmentDates;
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    try { return JSON.parse(raw) || []; } catch { return []; }
}

function isFixedExpenseActiveInMonth(fe, ano, mes, monthStr) {
    const installmentDates = parseInstallmentDatesFE(fe);
    if (installmentDates.length) {
        return installmentDates.some(d => (d || '').slice(0, 7) === monthStr);
    }
    if (fe.recurrenceType === 'parcelada' && fe.startDate) {
        const [startYear, startMonth] = fe.startDate.split('-').map(Number);
        const monthsDiff = (ano - startYear) * 12 + (mes - startMonth);
        return monthsDiff >= 0 && monthsDiff < (fe.installments || 0);
    }
    if (fe.startDate) {
        const [startYear, startMonth] = fe.startDate.split('-').map(Number);
        const monthsDiff = (ano - startYear) * 12 + (mes - startMonth);
        return monthsDiff >= 0;
    }
    return true;
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Resumo financeiro consolidado de um mês/ano (somente leitura, sem dados sensíveis).
 */
async function getFinanceSummary({ mes, ano } = {}) {
    const { mes: m, ano: y, inicio: startStr, fim: endStr, monthStr } = resolveMonthYear(mes, ano);

    const [events, transactions, monitorPayments, fixedExpenses, employees, commissionScales] = await Promise.all([
        prisma.event.findMany({
            where: {
                date: { lte: endStr },
                OR: [
                    { endDate: { gte: startStr } },
                    { date: { gte: startStr } }
                ]
            },
            include: { externalRentals: true, items: true }
        }),
        prisma.transaction.findMany({
            where: { date: { gte: startStr, lte: endStr } }
        }),
        prisma.pagamentoMonitor.findMany({
            where: { data: { gte: startStr, lte: endStr } }
        }),
        prisma.fixedExpense.findMany({ orderBy: { dueDay: 'asc' } }),
        prisma.funcionario.findMany(),
        prisma.faixaComissao.findMany({ orderBy: { ateValor: 'asc' } })
    ]);

    const eventosDoMes = events.filter(evt => evt.status !== 'cancelado' && evt.paymentStatus !== 'Cancelado');
    const receitaEventos = eventosDoMes.reduce((acc, evt) => acc + eventRevenueInRange(evt, startStr, endStr), 0);
    const externalRentalsExpense = eventosDoMes.reduce((acc, evt) => acc + eventRentalsInRange(evt, startStr, endStr), 0);

    const recebimentosMap = new Map();
    for (const evt of eventosDoMes) {
        const status = evt.paymentStatus || 'Não informado';
        const val = eventRevenueInRange(evt, startStr, endStr);
        const cur = recebimentosMap.get(status) || { status, quantidade: 0, valor: 0 };
        cur.quantidade += 1;
        cur.valor += val;
        recebimentosMap.set(status, cur);
    }

    const revenueTransactions = transactions.filter(t => t.type === 'REVENUE');
    const expenseTransactions = transactions.filter(t => t.type === 'EXPENSE');

    // Recebimento de cliente vinculado a evento NÃO entra na receita manual:
    // o preço do evento já é somado em receitaEventos; contar os dois duplicaria.
    const isRecebimentoEvento = (t) => t.eventId !== null && t.eventId !== undefined
        && (t.category === 'Recebimento de evento'
            || String(t.description || '').includes('[recebimento-evento]'));
    const receitaManual = revenueTransactions
        .filter(t => !isRecebimentoEvento(t))
        .reduce((acc, t) => acc + (t.amount || 0), 0);
    const recebimentosEventosRealizados = revenueTransactions
        .filter(isRecebimentoEvento)
        .reduce((acc, t) => acc + (t.amount || 0), 0);
    const receitaTotal = receitaEventos + receitaManual;

    const expensesFromTransactions = expenseTransactions.reduce((acc, t) => acc + (t.amount || 0), 0);

    const categoryMap = new Map();
    for (const t of expenseTransactions) {
        const cat = t.category || 'Sem categoria';
        const cur = categoryMap.get(cat) || { categoria: cat, quantidade: 0, valor: 0 };
        cur.quantidade += 1;
        cur.valor += Number(t.amount) || 0;
        categoryMap.set(cat, cur);
    }

    const monitorPaid = monitorPayments
        .filter(p => p.statusPagamento === 'Executado')
        .reduce((acc, p) => acc + (p.pagamento || 0), 0);

    const monitorPendingDetails = monitorPayments
        .filter(p => p.statusPagamento !== 'Executado')
        .map(p => ({
            id: p.id,
            descricao: `Monitor: ${p.nome}`,
            valor: round2(p.pagamento || 0),
            tipo: 'monitor'
        }));
    const monitorPending = monitorPendingDetails.reduce((acc, p) => acc + p.valor, 0);

    const fixedPendingDetails = [];
    for (const fe of fixedExpenses) {
        if (!isFixedExpenseActiveInMonth(fe, y, m, monthStr)) continue;
        const alreadyPaid = expenseTransactions.some(t =>
            t.description && t.description.includes(fe.description) && t.description.includes('[Conta Fixa]')
        );
        if (!alreadyPaid) {
            fixedPendingDetails.push({
                id: fe.id,
                descricao: fe.description,
                valor: round2(fe.amount || 0),
                diaVencimento: fe.dueDay,
                tipo: 'conta_fixa'
            });
        }
    }
    const fixedPending = fixedPendingDetails.reduce((acc, p) => acc + p.valor, 0);

    let percentualComissao = 0;
    if (commissionScales.length > 0) {
        const faixa = commissionScales.find(f => receitaTotal <= f.ateValor) || commissionScales[commissionScales.length - 1];
        percentualComissao = faixa ? faixa.percentual : 0;
    }

    const salaryPendingDetails = [];
    for (const emp of employees) {
        const totalAlreadyPaid = expenseTransactions
            .filter(t => t.description && t.description.includes(`Salário: ${emp.nome}`))
            .reduce((acc, t) => acc + (t.amount || 0), 0);

        const comissao = receitaTotal * percentualComissao;
        const totalExpected = (emp.salarioFixo || 0) + (emp.va || 0) + (emp.vt || 0) + comissao;
        if (totalAlreadyPaid < totalExpected - 0.01) {
            salaryPendingDetails.push({
                id: emp.id,
                descricao: `Salário: ${emp.nome} (Restante)`,
                valor: round2(totalExpected - totalAlreadyPaid),
                totalEsperado: round2(totalExpected),
                jaPago: round2(totalAlreadyPaid),
                tipo: 'salario'
            });
        }
    }
    const salaryPending = salaryPendingDetails.reduce((acc, p) => acc + p.valor, 0);

    const despesaTotal = expensesFromTransactions + monitorPaid + externalRentalsExpense;
    const pendingTotal = monitorPending + fixedPending + salaryPending;

    return {
        periodo: { mes: m, ano: y, inicio: startStr, fim: endStr },
        receitas: {
            total: round2(receitaTotal),
            eventos: round2(receitaEventos),
            receitasManuais: round2(receitaManual),
            recebimentosEventosRealizados: round2(recebimentosEventosRealizados),
            quantidadeEventosAtivos: eventosDoMes.length
        },
        despesasRealizadas: {
            total: round2(despesaTotal),
            transacoes: round2(expensesFromTransactions),
            monitoresPagos: round2(monitorPaid),
            locacoesExternas: round2(externalRentalsExpense)
        },
        saldoRealizado: round2(receitaTotal - despesaTotal),
        pendentes: {
            total: round2(pendingTotal),
            monitores: round2(monitorPending),
            contasFixas: round2(fixedPending),
            salarios: round2(salaryPending),
            itens: [...monitorPendingDetails, ...fixedPendingDetails, ...salaryPendingDetails]
        },
        saldoProjetado: round2(receitaTotal - despesaTotal - pendingTotal),
        recebimentosEventos: Array.from(recebimentosMap.values())
            .map(r => ({ status: r.status, quantidade: r.quantidade, valor: round2(r.valor) }))
            .sort((a, b) => b.valor - a.valor),
        despesasPorCategoria: Array.from(categoryMap.values())
            .map(c => ({ categoria: c.categoria, quantidade: c.quantidade, valor: round2(c.valor) }))
            .sort((a, b) => b.valor - a.valor)
    };
}

/**
 * Lista lançamentos financeiros (receitas e despesas) no período, sem comprovantes nem dados bancários.
 */
async function listFinanceTransactions({ inicio, fim, tipo, categoria, limite } = {}) {
    const range = resolveDateRange(inicio, fim, { defaultToCurrentMonth: true });

    let normalizedType;
    if (tipo && String(tipo).trim() && String(tipo).trim().toUpperCase() !== 'ALL') {
        const up = String(tipo).trim().toUpperCase();
        if (!['REVENUE', 'EXPENSE'].includes(up)) {
            throw httpError(400, 'Parâmetro "tipo" inválido (use REVENUE, EXPENSE ou ALL).');
        }
        normalizedType = up;
    }

    let take = 100;
    if (limite !== undefined && limite !== '') {
        const parsed = parseInt(limite, 10);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
            throw httpError(400, 'Parâmetro "limite" inválido (use 1 a 200).');
        }
        take = parsed;
    }

    const where = {
        date: { gte: range.inicio, lte: range.fim },
        ...(normalizedType ? { type: normalizedType } : {}),
        ...(categoria && String(categoria).trim() ? { category: String(categoria).trim() } : {})
    };

    const rows = await prisma.transaction.findMany({
        where,
        include: {
            account: { select: { name: true, bank: true } }
        },
        orderBy: { date: 'desc' },
        take
    });

    return {
        periodo: { inicio: range.inicio, fim: range.fim },
        total: rows.length,
        lancamentos: rows.map(t => ({
            id: t.id,
            data: t.date,
            tipo: t.type,
            descricao: t.description,
            valor: round2(t.amount),
            categoria: t.category || null,
            formaPagamento: t.paymentMethod || null,
            detalhe: t.expenseDetail || null,
            declaradoPor: t.declaredBy || null,
            eventoId: t.eventId ?? null,
            conta: t.account ? { nome: t.account.name, banco: t.account.bank } : null
        }))
    };
}

/**
 * Lista contas fixas e indica se estão ativas e pagas no mês consultado.
 */
async function listFixedExpenses({ mes, ano } = {}) {
    const { mes: m, ano: y, inicio: startStr, fim: endStr, monthStr } = resolveMonthYear(mes, ano);

    const [fixedExpenses, expenseTransactions] = await Promise.all([
        prisma.fixedExpense.findMany({ orderBy: { dueDay: 'asc' } }),
        prisma.transaction.findMany({
            where: { type: 'EXPENSE', date: { gte: startStr, lte: endStr } },
            select: { description: true }
        })
    ]);

    const contas = fixedExpenses.map(fe => {
        const ativaNoMes = isFixedExpenseActiveInMonth(fe, y, m, monthStr);
        const pagoNoMes = ativaNoMes && expenseTransactions.some(t =>
            t.description && t.description.includes(fe.description) && t.description.includes('[Conta Fixa]')
        );
        const datasParcelasNoMes = parseInstallmentDatesFE(fe).filter(d => (d || '').slice(0, 7) === monthStr);

        return {
            id: fe.id,
            descricao: fe.description,
            valor: round2(fe.amount),
            diaVencimento: fe.dueDay,
            datasParcelasNoMes,
            categoria: fe.category,
            recorrencia: fe.recurrenceType,
            ativaNoMes,
            pagoNoMes
        };
    });

    const ativas = contas.filter(c => c.ativaNoMes);
    return {
        periodo: { mes: m, ano: y, inicio: startStr, fim: endStr },
        totalAtivas: ativas.length,
        totalValorAtivas: round2(ativas.reduce((acc, c) => acc + c.valor, 0)),
        totalPendentesNoMes: round2(ativas.filter(c => !c.pagoNoMes).reduce((acc, c) => acc + c.valor, 0)),
        contas
    };
}

/**
 * Lista pagamentos de monitores no período, sem comprovantes nem CPF.
 */
async function listMonitorPayments({ inicio, fim, status } = {}) {
    const range = resolveDateRange(inicio, fim, { defaultToCurrentMonth: true });

    let statusFilter;
    if (status && String(status).trim() && String(status).trim().toLowerCase() !== 'todos') {
        const s = String(status).trim();
        if (!['Executado', 'Pendente'].includes(s)) {
            throw httpError(400, 'Parâmetro "status" inválido (use Executado, Pendente ou todos).');
        }
        statusFilter = s;
    }

    const rows = await prisma.pagamentoMonitor.findMany({
        where: {
            data: { gte: range.inicio, lte: range.fim },
            ...(statusFilter ? { statusPagamento: statusFilter } : {})
        },
        orderBy: [{ data: 'desc' }, { nome: 'asc' }]
    });

    const pagos = rows.filter(p => p.statusPagamento === 'Executado').reduce((acc, p) => acc + (p.pagamento || 0), 0);
    const pendentes = rows.filter(p => p.statusPagamento !== 'Executado').reduce((acc, p) => acc + (p.pagamento || 0), 0);

    return {
        periodo: { inicio: range.inicio, fim: range.fim },
        totalRegistros: rows.length,
        totalPago: round2(pagos),
        totalPendente: round2(pendentes),
        pagamentos: rows.map(p => ({
            id: p.id,
            data: p.data,
            dataPagamento: p.dataPagamento || null,
            monitorNome: p.nome,
            tipo: p.tipo,
            descricao: p.descricao || null,
            valorBase: round2(p.valorBase),
            adicional: round2(p.adicional),
            horasExtras: round2(p.horasExtras),
            indicacoes: p.indicacoes || 0,
            total: round2(p.pagamento),
            statusPagamento: p.statusPagamento,
            foiMotorista: Boolean(p.foiMotorista),
            monitorId: p.monitorId || null,
            eventoId: p.eventoId || null,
            temComprovante: Boolean(p.receiptUrl),
            observacoes: p.observacoes || null
        }))
    };
}

const MAX_RECEIPT_BYTES = 15 * 1024 * 1024;
const FORMAS_PAGAMENTO_PADRAO = ['PIX', 'Cartão de Crédito', 'Cartão de Débito', 'Dinheiro', 'Boleto', 'Transferência'];
const DETALHES_GASTO_PADRAO = ['Diesel', 'Gasolina', 'Etanol', 'Marmitex', 'Lanche', 'Outros'];

function normalizeStr(s) {
    return String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

function parseBooleanFlag(v, defaultValue = false) {
    if (v === undefined || v === null || v === '') return defaultValue;
    if (typeof v === 'boolean') return v;
    const s = String(v).trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'sim') return true;
    if (s === 'false' || s === '0' || s === 'nao' || s === 'não') return false;
    return defaultValue;
}

function detectMimeFromMagicBytes(buf, fallbackMime = '', originalname = '') {
    if (buf && buf.length >= 12) {
        if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
        if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
        if (buf.slice(0, 4).toString('ascii') === '%PDF') return 'application/pdf';
        if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
        const ftyp = buf.slice(4, 12).toString('ascii');
        if (ftyp.startsWith('ftyp')) {
            const brand = buf.slice(8, 12).toString('ascii').toLowerCase();
            if (brand === 'heic' || brand === 'heix' || brand === 'mif1' || brand === 'msf1') return 'image/heic';
            if (brand === 'avif' || brand === 'avis') return 'image/avif';
        }
    }
    return normalizeReceiptMime(fallbackMime, originalname);
}

function inferFilenameFromMime(mime) {
    const map = {
        'image/jpeg': 'comprovante.jpg',
        'image/png': 'comprovante.png',
        'image/webp': 'comprovante.webp',
        'image/avif': 'comprovante.avif',
        'image/heic': 'comprovante.heic',
        'image/heif': 'comprovante.heif',
        'application/pdf': 'comprovante.pdf'
    };
    return map[mime] || 'comprovante.jpg';
}

/**
 * Normaliza e valida comprovante enviado via multipart (multer) ou JSON base64.
 * Rejeita arquivos vazios, > 15 MB, base64 inválido ou MIME fora de ALLOWED_RECEIPT_MIME.
 */
function normalizeUploadedReceiptFile(file, base64Payload) {
    let buffer = null;
    let rawMime = '';
    let originalname = '';

    if (file && file.buffer) {
        buffer = file.buffer;
        rawMime = file.mimetype || '';
        originalname = file.originalname || '';
    } else if (base64Payload && base64Payload.comprovanteBase64) {
        let b64 = String(base64Payload.comprovanteBase64).trim();
        const dataUrlMatch = /^data:([^;]+);base64,(.+)$/is.exec(b64);
        if (dataUrlMatch) {
            rawMime = rawMime || dataUrlMatch[1];
            b64 = dataUrlMatch[2];
        }
        b64 = b64.replace(/\s+/g, '');
        if (!b64 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
            throw httpError(400, 'Conteúdo "comprovanteBase64" inválido.');
        }
        buffer = Buffer.from(b64, 'base64');
        if (base64Payload.comprovanteMimeType) rawMime = String(base64Payload.comprovanteMimeType).trim();
        if (base64Payload.comprovanteNomeArquivo) originalname = String(base64Payload.comprovanteNomeArquivo).trim().slice(0, 180);
    } else {
        return null;
    }

    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw httpError(400, 'O arquivo de comprovante está vazio.');
    }
    if (buffer.length > MAX_RECEIPT_BYTES) {
        throw httpError(400, 'Comprovante muito grande (máximo de 15 MB).');
    }

    const mime = detectMimeFromMagicBytes(buffer, rawMime, originalname);
    if (!ALLOWED_RECEIPT_MIME.includes(mime)) {
        throw httpError(400, `Formato de comprovante não suportado (${mime || 'desconhecido'}). Envie imagem (JPG, PNG, WebP, HEIC) ou PDF.`);
    }

    return {
        buffer,
        mimetype: mime,
        originalname: originalname || inferFilenameFromMime(mime)
    };
}

function formatMuseExpense(t) {
    return {
        id: t.id,
        data: t.date,
        tipo: t.type,
        descricao: t.description,
        valor: round2(t.amount),
        categoria: t.category || null,
        formaPagamento: t.paymentMethod || null,
        detalhe: t.expenseDetail || null,
        declaradoPor: t.declaredBy || null,
        eventoId: t.eventId ?? null,
        conta: t.account ? { nome: t.account.name, banco: t.account.bank } : null,
        temComprovante: Boolean(t.receiptUrl)
    };
}

/**
 * Retorna categorias, contas (sem agência/número) e opções válidas para lançar gastos.
 */
async function getFinanceOptions() {
    const [categories, accounts, monitors] = await Promise.all([
        prisma.expenseCategory.findMany({ orderBy: { name: 'asc' } }),
        prisma.bankAccount.findMany({ orderBy: { name: 'asc' } }),
        (prisma.monitor
            ? prisma.monitor.findMany({ orderBy: { nome: 'asc' }, select: { id: true, nome: true, status: true } })
            : Promise.resolve([])).catch(() => [])
    ]);

    return {
        categoriasGastos: categories.map(c => ({ id: c.id, nome: c.name })),
        contas: accounts.map(a => ({ id: a.id, nome: a.name, banco: a.bank, tipo: a.type })),
        // Somente id/nome/status para resolver monitorId ao lançar pagamento;
        // nenhum dado pessoal do monitor (CPF, telefone, endereço) é exposto.
        monitores: monitors
            .filter(m => m.status !== 'desqualificado')
            .map(m => ({ id: m.id, nome: m.nome, status: m.status || null })),
        formasPagamento: FORMAS_PAGAMENTO_PADRAO,
        detalhesGasto: DETALHES_GASTO_PADRAO,
        tiposPagamentoMonitor: ['diaria', 'diverso'],
        statusPagamentoMonitor: ['Executado', 'Pendente']
    };
}

/**
 * Verifica duplicidade de gasto por código de autenticação ou por valor + data próxima.
 */
async function checkExpenseDuplicate({ authCode, amount, date, excludeId = null }) {
    if (authCode) {
        const [exactTx, exactMon] = await Promise.all([
            prisma.transaction.findFirst({
                where: { receiptAuthCode: authCode },
                select: { id: true, date: true, description: true, amount: true, category: true }
            }),
            prisma.pagamentoMonitor.findFirst({
                where: { receiptAuthCode: authCode },
                select: { id: true, data: true, nome: true, pagamento: true, descricao: true }
            })
        ]);

        if (exactTx) {
            return {
                nivel: 'exato',
                destino: 'gasto',
                mensagem: 'Este comprovante (mesmo código de autenticação) já foi lançado em Gastos.',
                existente: {
                    id: exactTx.id,
                    data: exactTx.date,
                    descricao: exactTx.description,
                    valor: round2(exactTx.amount),
                    categoria: exactTx.category || null
                }
            };
        }

        if (exactMon) {
            return {
                nivel: 'exato',
                destino: 'monitor',
                mensagem: 'Este comprovante (mesmo código de autenticação) já foi lançado em Pagamentos de Monitores.',
                existente: {
                    id: exactMon.id,
                    data: exactMon.data,
                    descricao: `Monitor: ${exactMon.nome}${exactMon.descricao ? ' — ' + exactMon.descricao : ''}`,
                    valor: round2(exactMon.pagamento),
                    categoria: null
                }
            };
        }
    }

    if (amount != null && Number.isFinite(amount) && date && isIsoDate(date)) {
        const dateMin = addDaysIso(date, -1);
        const dateMax = addDaysIso(date, 1);
        const candidates = await prisma.transaction.findMany({
            where: {
                type: 'EXPENSE',
                date: { gte: dateMin, lte: dateMax },
                amount: { gte: amount - 0.01, lte: amount + 0.01 },
                ...(excludeId ? { id: { not: excludeId } } : {})
            },
            orderBy: { date: 'desc' },
            take: 3,
            select: { id: true, date: true, description: true, amount: true, category: true }
        });

        if (candidates.length > 0) {
            const first = candidates[0];
            return {
                nivel: 'possivel',
                destino: 'gasto',
                mensagem: 'Já existe um gasto com o mesmo valor próximo desta data. Confira para não duplicar.',
                existente: {
                    id: first.id,
                    data: first.date,
                    descricao: first.description,
                    valor: round2(first.amount),
                    categoria: first.category || null
                }
            };
        }
    }

    return null;
}

function parseMoneyValue(raw, fieldLabel) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const strVal = String(raw).trim();
    const normalizedVal = /^-?\d+,\d{1,2}$/.test(strVal) ? strVal.replace(',', '.') : strVal;
    const value = Number(normalizedVal);
    if (!Number.isFinite(value)) {
        throw httpError(400, `Parâmetro "${fieldLabel}" inválido. Informe um número.`);
    }
    return round2(value);
}

/**
 * Resolve a referência de evento de um payload de escrita.
 * Aceita eventoId/eventId (id numérico interno) ou eventoCodigo/codigoEvento
 * (código amigável, com ou sem "#", ex.: "#1215"). Retorna null quando nenhum
 * dos campos foi informado, ou { id, code, date } do evento existente.
 */
async function resolveEventoRef(payload = {}) {
    const rawCodigo = payload.eventoCodigo ?? payload.codigoEvento ?? payload.eventCode;
    if (rawCodigo !== undefined && rawCodigo !== null && String(rawCodigo).trim() !== '') {
        const codeNum = parseInt(String(rawCodigo).trim().replace(/^#/, ''), 10);
        if (!Number.isInteger(codeNum) || codeNum <= 0) {
            throw httpError(400, 'Parâmetro "eventoCodigo" inválido. Use o código do evento, ex.: 1215 ou #1215.');
        }
        const ev = await prisma.event.findUnique({
            where: { code: codeNum },
            select: { id: true, code: true, date: true }
        });
        if (!ev) {
            throw httpError(400, `Evento com código #${codeNum} não encontrado.`);
        }
        return ev;
    }

    const rawEventoId = payload.eventoId ?? payload.eventId;
    if (rawEventoId === undefined || rawEventoId === null || String(rawEventoId).trim() === '') {
        return null;
    }
    const evNum = parseFloat(rawEventoId);
    if (!Number.isFinite(evNum)) {
        throw httpError(400, 'Parâmetro "eventoId" inválido.');
    }
    const ev = await prisma.event.findUnique({
        where: { id: evNum },
        select: { id: true, code: true, date: true }
    });
    if (!ev) {
        throw httpError(400, 'Evento vinculado (eventoId) não encontrado. Se o número for o código amigável (#1215), envie em "eventoCodigo".');
    }
    return ev;
}

/**
 * Escala (ou atualiza) um monitor na equipe de um evento — escrita estreita
 * da agenda (escopo agenda:write). Só toca EventAssignment: não apaga outras
 * escalas nem altera campos do evento. Idempotente por evento+monitor+dia:
 * repetir a mesma escala retorna jaExistia; papel/hora diferentes atualizam
 * o registro existente e retornam atualizado.
 */
async function upsertEventAssignmentFromMuse({ payload = {} } = {}) {
    const evento = await resolveEventoRef(payload);
    if (!evento) {
        throw httpError(400, 'Informe o evento: "eventoCodigo" (ex.: "#1217") ou "eventoId".');
    }

    if (!prisma.monitor || !prisma.eventAssignment) {
        throw httpError(503, 'Escala de equipe indisponível neste servidor.');
    }

    const rawMonitorId = (payload.monitorId ?? '').toString().trim();
    const rawNome = (payload.nome ?? payload.monitorNome ?? payload.monitor ?? '').toString().trim();
    let monitor = null;
    if (rawMonitorId) {
        monitor = await prisma.monitor.findUnique({
            where: { id: rawMonitorId },
            select: { id: true, nome: true, status: true }
        });
        if (!monitor) throw httpError(400, 'Monitor informado (monitorId) não encontrado.');
    } else if (rawNome) {
        const all = await prisma.monitor.findMany({
            orderBy: { nome: 'asc' },
            select: { id: true, nome: true, status: true }
        });
        const matches = all.filter(m => normalizeStr(m.nome) === normalizeStr(rawNome));
        if (matches.length === 0) {
            throw httpError(400, `Monitor "${rawNome}" não encontrado no cadastro. Use o nome exato ou "monitorId" (veja financeiro/opcoes).`);
        }
        if (matches.length > 1) {
            throw httpError(400, `Nome de monitor ambíguo: "${rawNome}". Informe "monitorId".`);
        }
        monitor = matches[0];
    } else {
        throw httpError(400, 'Informe o monitor: "monitorId" ou "nome" exato do cadastro.');
    }
    if (monitor.status === 'desqualificado') {
        throw httpError(400, `Monitor "${monitor.nome}" está desqualificado e não pode ser escalado.`);
    }

    const papelRaw = (payload.papel ?? payload.role ?? 'monitor').toString().trim().toLowerCase();
    if (!['monitor', 'motorista'].includes(papelRaw)) {
        throw httpError(400, 'Parâmetro "papel" inválido. Use "monitor" ou "motorista".');
    }

    const diaRaw = payload.dia ?? payload.data ?? null;
    const dia = diaRaw === null || String(diaRaw).trim() === '' ? null : String(diaRaw).trim();
    if (dia !== null && !isIsoDate(dia)) {
        throw httpError(400, 'Parâmetro "dia" inválido. Use YYYY-MM-DD ou omita para valer para o evento todo.');
    }

    const horaRaw = payload.horaChegadaGalpao ?? null;
    const horaChegadaGalpao = horaRaw === null || String(horaRaw).trim() === '' ? null : String(horaRaw).trim();
    if (horaChegadaGalpao !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(horaChegadaGalpao)) {
        throw httpError(400, 'Parâmetro "horaChegadaGalpao" inválido. Use HH:MM.');
    }

    const existingList = await prisma.eventAssignment.findMany({
        where: { eventId: evento.id, monitorId: monitor.id }
    });
    const existing = existingList.find(a => (a.dia || null) === dia) || null;

    const formatEscala = (a) => ({
        id: a.id,
        eventoId: a.eventId,
        eventoCodigo: evento.code != null ? `#${evento.code}` : null,
        monitorId: a.monitorId,
        monitorNome: monitor.nome,
        papel: a.papel || 'monitor',
        dia: a.dia || null,
        horaChegadaGalpao: a.horaChegadaGalpao || null
    });

    if (existing) {
        const papelMudou = (existing.papel || 'monitor') !== papelRaw;
        const horaMudou = horaChegadaGalpao !== null && (existing.horaChegadaGalpao || null) !== horaChegadaGalpao;
        if (!papelMudou && !horaMudou) {
            return { jaExistia: true, atualizado: false, escala: formatEscala(existing) };
        }
        const updated = await prisma.eventAssignment.update({
            where: { id: existing.id },
            data: {
                papel: papelRaw,
                ...(horaMudou ? { horaChegadaGalpao } : {})
            }
        });
        try {
            Promise.resolve(logAudit({
                entityType: 'EventAssignment',
                entityId: updated.id,
                action: 'UPDATE',
                user: { id: 'muse-api', name: 'Muse (API)', email: 'muse@api.local' },
                snapshot: { ...formatEscala(updated), source: 'muse-api' }
            })).catch(err => console.error('[muse][audit] erro silencioso:', err));
        } catch (err) {
            console.error('[muse][audit] falha síncrona:', err);
        }
        return { jaExistia: true, atualizado: true, escala: formatEscala(updated) };
    }

    const created = await prisma.eventAssignment.create({
        data: {
            eventId: evento.id,
            monitorId: monitor.id,
            papel: papelRaw,
            dia,
            horaChegadaGalpao
        }
    });
    try {
        Promise.resolve(logAudit({
            entityType: 'EventAssignment',
            entityId: created.id,
            action: 'CREATE',
            user: { id: 'muse-api', name: 'Muse (API)', email: 'muse@api.local' },
            snapshot: { ...formatEscala(created), source: 'muse-api' }
        })).catch(err => console.error('[muse][audit] erro silencioso:', err));
    } catch (err) {
        console.error('[muse][audit] falha síncrona:', err);
    }
    return { jaExistia: false, atualizado: false, escala: formatEscala(created) };
}

function formatMuseMonitorPayment(p) {
    return {
        id: p.id,
        data: p.data,
        dataPagamento: p.dataPagamento || null,
        monitorId: p.monitorId || null,
        monitorNome: p.nome,
        tipo: p.tipo,
        descricao: p.descricao || null,
        valorBase: round2(p.valorBase),
        adicional: round2(p.adicional),
        horasExtras: round2(p.horasExtras),
        horasDiaria: p.horasDiaria ?? null,
        indicacoes: p.indicacoes || 0,
        total: round2(p.pagamento),
        statusPagamento: p.statusPagamento,
        foiMotorista: Boolean(p.foiMotorista),
        numEventos: p.numEventos ?? null,
        horaEntrada: p.horaEntrada || null,
        horaSaida: p.horaSaida || null,
        eventoId: p.eventoId || null,
        temComprovante: Boolean(p.receiptUrl),
        observacoes: p.observacoes || null
    };
}

/**
 * Duplicidade de pagamento de monitor: código de autenticação exato (em gastos
 * ou monitores) ou mesmo monitor + mesma data + mesmo total.
 */
async function checkMonitorPaymentDuplicate({ authCode, nome, data, total, excludeId = null }) {
    if (authCode) {
        const dup = await checkExpenseDuplicate({ authCode, amount: null, date: null });
        if (dup) return dup;
    }
    if (nome && data && isIsoDate(data) && total != null && Number.isFinite(total)) {
        const candidates = await prisma.pagamentoMonitor.findMany({
            where: {
                data,
                pagamento: { gte: total - 0.01, lte: total + 0.01 },
                ...(excludeId ? { id: { not: excludeId } } : {})
            },
            take: 10,
            select: { id: true, data: true, nome: true, pagamento: true, descricao: true, eventoId: true }
        });
        const normNome = normalizeStr(nome);
        const same = candidates.find(p => normalizeStr(p.nome) === normNome);
        if (same) {
            return {
                nivel: 'possivel',
                destino: 'monitor',
                mensagem: 'Já existe um pagamento deste monitor com o mesmo valor nesta data. Confira para não duplicar.',
                existente: {
                    id: same.id,
                    data: same.data,
                    descricao: `Monitor: ${same.nome}${same.descricao ? ' — ' + same.descricao : ''}`,
                    valor: round2(same.pagamento),
                    categoria: null,
                    eventoId: same.eventoId || null
                }
            };
        }
    }
    return null;
}

const VALOR_INDICACAO_MONITOR = 20;

/**
 * Lança um pagamento de monitor (PagamentoMonitor, mesmo modelo do sistema web)
 * a partir do Muse, com comprovante opcional, vínculo opcional a evento e a
 * monitor cadastrado, anti-duplicidade, idempotência e auditoria.
 * O modelo não tem conta/forma de pagamento: se informadas, são validadas e
 * registradas no início das observações para não se perder a informação.
 */
async function createMonitorPaymentFromMuse({ file, payload = {} } = {}) {
    const validatedFile = normalizeUploadedReceiptFile(file, payload);
    const forcarDuplicado = parseBooleanFlag(payload.forcarDuplicado, false);

    const rawIdemKey = payload.chaveIdempotencia ?? payload.idempotencyKey;
    const chaveIdempotencia = rawIdemKey !== undefined && rawIdemKey !== null
        ? String(rawIdemKey).trim().slice(0, 120)
        : '';

    let paymentId = null;
    if (chaveIdempotencia) {
        paymentId = 'muse_mon_' + crypto.createHash('sha256').update(chaveIdempotencia).digest('hex').slice(0, 24);
        const existing = await prisma.pagamentoMonitor.findUnique({ where: { id: paymentId } });
        if (existing) {
            return {
                jaExistia: true,
                comprovanteAnexado: Boolean(existing.receiptUrl),
                avisoStorage: null,
                pagamento: formatMuseMonitorPayment(existing)
            };
        }
    }

    // Monitor: cadastrado (monitorId) ou avulso (nome)
    const rawMonitorId = (payload.monitorId ?? '').toString().trim();
    let monitorIdFinal = null;
    let nomeFinal = (payload.nome ?? payload.monitorNome ?? payload.monitor ?? '').toString().trim().slice(0, 160);
    if (rawMonitorId) {
        if (!prisma.monitor) throw httpError(400, 'Cadastro de monitores indisponível para validar "monitorId".');
        const monitor = await prisma.monitor.findUnique({
            where: { id: rawMonitorId },
            select: { id: true, nome: true }
        });
        if (!monitor) throw httpError(400, 'Monitor informado (monitorId) não encontrado.');
        monitorIdFinal = monitor.id;
        nomeFinal = monitor.nome;
    }
    if (!nomeFinal) {
        throw httpError(400, 'Informe o monitor: "nome" (avulso) ou "monitorId" (cadastrado, veja financeiro/opcoes).');
    }

    // Evento vinculado (opcional)
    const evento = await resolveEventoRef(payload);
    const eventoIdFinal = evento ? String(evento.id) : null;

    // Datas: data = dia do evento/trabalho; dataPagamento = dia em que pagou
    const rawData = payload.data ?? payload.date;
    let dataFinal;
    if (rawData !== undefined && rawData !== null && String(rawData).trim() !== '') {
        dataFinal = String(rawData).trim();
        if (!isIsoDate(dataFinal)) throw httpError(400, 'Parâmetro "data" inválido. Use o formato YYYY-MM-DD.');
    } else if (evento?.date && isIsoDate(evento.date)) {
        dataFinal = evento.date;
    } else {
        dataFinal = getTodaySaoPaulo();
    }

    const rawStatus = (payload.statusPagamento ?? payload.status ?? 'Executado').toString().trim();
    const statusFinal = ['Executado', 'Pendente'].find(s => normalizeStr(s) === normalizeStr(rawStatus));
    if (!statusFinal) {
        throw httpError(400, 'Parâmetro "statusPagamento" inválido (use Executado ou Pendente).');
    }

    const rawDataPagamento = payload.dataPagamento ?? payload.paymentDate;
    let dataPagamentoFinal = null;
    if (rawDataPagamento !== undefined && rawDataPagamento !== null && String(rawDataPagamento).trim() !== '') {
        dataPagamentoFinal = String(rawDataPagamento).trim();
        if (!isIsoDate(dataPagamentoFinal)) throw httpError(400, 'Parâmetro "dataPagamento" inválido. Use o formato YYYY-MM-DD.');
    } else if (statusFinal === 'Executado') {
        dataPagamentoFinal = getTodaySaoPaulo();
    }

    // Tipo e descrição
    const rawTipo = (payload.tipo ?? payload.type ?? 'diaria').toString().trim().toLowerCase();
    if (!['diaria', 'diverso'].includes(rawTipo)) {
        throw httpError(400, 'Parâmetro "tipo" inválido (use diaria ou diverso).');
    }
    const descricaoFinal = (payload.descricao ?? payload.description ?? '').toString().trim().slice(0, 300) || null;
    if (rawTipo === 'diverso' && !descricaoFinal) {
        throw httpError(400, 'Informe "descricao" para pagamento do tipo diverso.');
    }

    // Valores: total informado (valor/total/pagamento) ou componentes.
    // Total do sistema = valorBase + adicional + horasExtras + indicacoes * R$ 20.
    const totalInformado = parseMoneyValue(payload.valor ?? payload.total ?? payload.pagamento ?? payload.amount, 'valor');
    let valorBase = parseMoneyValue(payload.valorBase ?? payload.base, 'valorBase');
    const adicional = parseMoneyValue(payload.adicional, 'adicional') ?? 0;
    const horasExtras = parseMoneyValue(payload.horasExtras, 'horasExtras') ?? 0;
    const rawIndicacoes = payload.indicacoes ?? payload.indicacoesPagas;
    let indicacoes = 0;
    if (rawIndicacoes !== undefined && rawIndicacoes !== null && String(rawIndicacoes).trim() !== '') {
        indicacoes = Number(rawIndicacoes);
        if (!Number.isInteger(indicacoes) || indicacoes < 0 || indicacoes > 100) {
            throw httpError(400, 'Parâmetro "indicacoes" inválido (inteiro de 0 a 100).');
        }
    }
    for (const [label, v] of [['adicional', adicional], ['horasExtras', horasExtras]]) {
        if (v < 0 || v > 1000000) throw httpError(400, `Parâmetro "${label}" inválido (de 0 a 1.000.000).`);
    }

    const componentesInformados = valorBase !== null
        || payload.adicional !== undefined || payload.horasExtras !== undefined || indicacoes > 0;
    let totalFinal;
    if (componentesInformados) {
        if (valorBase === null) valorBase = 0;
        if (valorBase < 0 || valorBase > 1000000) throw httpError(400, 'Parâmetro "valorBase" inválido (de 0 a 1.000.000).');
        totalFinal = round2(valorBase + adicional + horasExtras + indicacoes * VALOR_INDICACAO_MONITOR);
        if (totalInformado !== null && Math.abs(totalInformado - totalFinal) > 0.01) {
            throw httpError(400, `Total informado (R$ ${totalInformado}) não bate com os componentes (valorBase + adicional + horasExtras + indicações x R$ ${VALOR_INDICACAO_MONITOR} = R$ ${totalFinal}). Corrija um dos lados.`);
        }
    } else if (totalInformado !== null) {
        valorBase = totalInformado;
        totalFinal = totalInformado;
    } else {
        throw httpError(400, 'Informe o valor do pagamento: "valor" (total) ou os componentes "valorBase", "adicional", "horasExtras", "indicacoes".');
    }
    if (!Number.isFinite(totalFinal) || totalFinal <= 0 || totalFinal > 1000000) {
        throw httpError(400, 'Informe um valor válido para o pagamento (maior que zero e até 1.000.000).');
    }

    // Jornada / motorista
    const foiMotorista = parseBooleanFlag(payload.foiMotorista ?? payload.motorista, false);
    let numEventos = null;
    if (payload.numEventos !== undefined && payload.numEventos !== null && String(payload.numEventos).trim() !== '') {
        numEventos = Number(payload.numEventos);
        if (!Number.isFinite(numEventos) || numEventos < 0 || numEventos > 100) {
            throw httpError(400, 'Parâmetro "numEventos" inválido.');
        }
    }
    let horasDiaria = 11;
    if (payload.horasDiaria !== undefined && payload.horasDiaria !== null && String(payload.horasDiaria).trim() !== '') {
        horasDiaria = Number(payload.horasDiaria);
        if (!Number.isFinite(horasDiaria) || horasDiaria <= 0 || horasDiaria > 24) {
            throw httpError(400, 'Parâmetro "horasDiaria" inválido (de 0 a 24).');
        }
    }
    const parseHora = (raw, label) => {
        if (raw === undefined || raw === null || String(raw).trim() === '') return null;
        const h = String(raw).trim();
        if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(h)) throw httpError(400, `Parâmetro "${label}" inválido. Use HH:MM.`);
        return h;
    };
    const horaEntrada = parseHora(payload.horaEntrada, 'horaEntrada');
    const horaSaida = parseHora(payload.horaSaida, 'horaSaida');

    // Conta/forma de pagamento não têm coluna no modelo: validar e anotar.
    const rawContaId = (payload.contaId ?? payload.accountId ?? '').toString().trim();
    const rawContaNome = (payload.contaNome ?? '').toString().trim();
    let contaNomeFinal = null;
    if (rawContaId || rawContaNome) {
        const accounts = await prisma.bankAccount.findMany({ orderBy: { name: 'asc' } });
        let acc = null;
        if (rawContaId) {
            acc = accounts.find(a => a.id === rawContaId);
            if (!acc) throw httpError(400, 'Conta bancária informada (contaId) não encontrada.');
        } else {
            const normAcc = normalizeStr(rawContaNome);
            acc = accounts.find(a => normalizeStr(a.name) === normAcc)
                || accounts.find(a => normalizeStr(a.name).includes(normAcc));
            if (!acc) throw httpError(400, 'Conta bancária informada (contaNome) não encontrada.');
        }
        contaNomeFinal = acc.name;
    }
    const formaPagamentoFinal = (payload.formaPagamento ?? payload.paymentMethod ?? '').toString().trim().slice(0, 60) || null;

    let observacoesFinal = (payload.observacoes ?? payload.observacao ?? payload.notes ?? '').toString().trim().slice(0, 1000) || null;
    const anotacaoPagamento = [
        contaNomeFinal ? `Conta: ${contaNomeFinal}` : null,
        formaPagamentoFinal ? `Forma: ${formaPagamentoFinal}` : null,
        'Lançado via Muse'
    ].filter(Boolean).join(' · ');
    observacoesFinal = observacoesFinal ? `${anotacaoPagamento} — ${observacoesFinal}` : anotacaoPagamento;

    const receiptAuthCode = String(payload.codigoAutenticacao ?? payload.receiptAuthCode ?? '').trim().slice(0, 120) || null;

    if (!forcarDuplicado) {
        const dup = await checkMonitorPaymentDuplicate({
            authCode: receiptAuthCode,
            nome: nomeFinal,
            data: dataFinal,
            total: totalFinal
        });
        if (dup) {
            const err = httpError(409, dup.mensagem);
            err.duplicado = dup;
            throw err;
        }
    }

    let uploadResult = null;
    if (validatedFile) {
        uploadResult = await uploadReceipt({
            file: validatedFile,
            user: { name: 'Muse (API)', email: 'muse@api.local' }
        });
    }
    const receiptUrl = uploadResult?.url || null;

    const finalId = paymentId || (`muse_mon_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`);
    const created = await prisma.pagamentoMonitor.create({
        data: {
            id: finalId,
            data: dataFinal,
            dataPagamento: dataPagamentoFinal,
            eventoId: eventoIdFinal,
            monitorId: monitorIdFinal,
            nome: nomeFinal,
            valorBase,
            adicional,
            horasExtras,
            horasDiaria,
            pagamento: totalFinal,
            statusPagamento: statusFinal,
            horaEntrada,
            horaSaida,
            foiMotorista,
            numEventos,
            observacoes: observacoesFinal,
            tipo: rawTipo,
            descricao: descricaoFinal,
            indicacoes,
            receiptUrl,
            receiptAuthCode
        }
    });

    try {
        Promise.resolve(logAudit({
            entityType: 'PagamentoMonitor',
            entityId: created.id,
            action: 'CREATE',
            user: { id: 'muse-api', name: 'Muse (API)', email: 'muse@api.local' },
            snapshot: {
                id: created.id,
                data: created.data,
                dataPagamento: created.dataPagamento,
                nome: created.nome,
                monitorId: created.monitorId,
                eventoId: created.eventoId,
                pagamento: created.pagamento,
                statusPagamento: created.statusPagamento,
                tipo: created.tipo,
                hasReceipt: Boolean(receiptUrl),
                source: 'muse-api'
            }
        })).catch(err => console.error('[muse][audit] erro silencioso:', err));
    } catch (err) {
        console.error('[muse][audit] falha síncrona:', err);
    }

    return {
        jaExistia: false,
        comprovanteAnexado: Boolean(receiptUrl),
        avisoStorage: uploadResult?.warning || null,
        pagamento: formatMuseMonitorPayment(created)
    };
}


const FOLHA_PONTO_DESCRICAO = 'Folha de ponto diarista';
const FOLHA_PONTO_MARKER = '[folha-ponto]';
const MAX_FOLHA_PONTO_ITENS = 62;

function formatMinutesAsHours(minutes) {
    const m = Math.max(0, Math.round(Number(minutes) || 0));
    return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
}

function parseWorkedMinutes(payload = {}) {
    const rawMinutes = payload.minutosTrabalhados ?? payload.minutos ?? payload.workedMinutes;
    let minutesFromMinutes = null;
    if (rawMinutes !== undefined && rawMinutes !== null && String(rawMinutes).trim() !== '') {
        minutesFromMinutes = Number(String(rawMinutes).trim().replace(',', '.'));
        if (!Number.isFinite(minutesFromMinutes)) {
            throw httpError(400, 'Parâmetro "minutosTrabalhados" inválido. Informe os minutos trabalhados no dia.');
        }
        minutesFromMinutes = Math.round(minutesFromMinutes);
    }

    const rawHours = payload.horasTrabalhadas ?? payload.horas ?? payload.workedHours;
    let minutesFromHours = null;
    if (rawHours !== undefined && rawHours !== null && String(rawHours).trim() !== '') {
        if (typeof rawHours === 'number') {
            if (!Number.isFinite(rawHours)) throw httpError(400, 'Parâmetro "horasTrabalhadas" inválido.');
            minutesFromHours = Math.round(rawHours * 60);
        } else {
            const txt = String(rawHours).trim().toLowerCase().replace(/\s+/g, '');
            const hm = /^(\d{1,2})h(?:([0-5]?\d)(?:min)?)?$/.exec(txt)
                || /^(\d{1,2}):([0-5]\d)$/.exec(txt);
            if (hm) {
                minutesFromHours = Number(hm[1]) * 60 + Number(hm[2] || 0);
            } else {
                const decimal = Number(txt.replace(',', '.'));
                if (!Number.isFinite(decimal)) {
                    throw httpError(400, 'Parâmetro "horasTrabalhadas" inválido. Use minutosTrabalhados, horas decimais ou formato "7h59"/"7:59".');
                }
                minutesFromHours = Math.round(decimal * 60);
            }
        }
    }

    if (minutesFromMinutes !== null && minutesFromHours !== null
        && Math.abs(minutesFromMinutes - minutesFromHours) > 1) {
        throw httpError(400, 'minutosTrabalhados e horasTrabalhadas divergem. Informe apenas um deles ou corrija os valores.');
    }
    const minutes = minutesFromMinutes ?? minutesFromHours;
    if (minutes === null) {
        throw httpError(400, 'Informe as horas do dia: "minutosTrabalhados" ou "horasTrabalhadas" (ex.: "7h59").');
    }
    if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 24 * 60) {
        throw httpError(400, 'Horas trabalhadas inválidas (mais de zero e no máximo 24h por dia).');
    }
    return minutes;
}

function parseFolhaPontoMeta(observacoes) {
    const txt = String(observacoes || '');
    const grab = (key) => {
        const m = new RegExp(`${key}=([^;\\s]+)`).exec(txt);
        return m ? m[1] : null;
    };
    const minutosRaw = grab('minutos');
    const valorHoraRaw = grab('valorHora');
    return {
        minutosTrabalhados: minutosRaw !== null && Number.isFinite(Number(minutosRaw)) ? Number(minutosRaw) : null,
        valorHora: valorHoraRaw !== null && Number.isFinite(Number(valorHoraRaw)) ? Number(valorHoraRaw) : null
    };
}

function isFolhaPontoPayment(p) {
    return Boolean(p) && (
        String(p.descricao || '').trim() === FOLHA_PONTO_DESCRICAO
        || String(p.observacoes || '').includes(FOLHA_PONTO_MARKER)
    );
}

function formatMuseFolhaPontoItem(p) {
    const meta = parseFolhaPontoMeta(p.observacoes);
    return {
        id: p.id,
        data: p.data,
        dataPagamento: p.dataPagamento || null,
        monitorId: p.monitorId || null,
        monitorNome: p.nome,
        minutosTrabalhados: meta.minutosTrabalhados,
        horasTrabalhadas: meta.minutosTrabalhados !== null ? formatMinutesAsHours(meta.minutosTrabalhados) : null,
        valorHora: meta.valorHora,
        valorHoras: round2(p.valorBase),
        adicional: round2(p.adicional),
        total: round2(p.pagamento),
        statusPagamento: p.statusPagamento,
        horaEntrada: p.horaEntrada || null,
        horaSaida: p.horaSaida || null,
        eventoId: p.eventoId || null,
        temComprovante: Boolean(p.receiptUrl),
        observacoes: p.observacoes || null
    };
}

async function resolveMonitorRef(payload = {}) {
    const rawMonitorId = (payload.monitorId ?? '').toString().trim();
    let monitorIdFinal = null;
    let nomeFinal = (payload.nome ?? payload.monitorNome ?? payload.monitor ?? '').toString().trim().slice(0, 160);
    if (rawMonitorId) {
        if (!prisma.monitor) throw httpError(400, 'Cadastro de monitores indisponível para validar "monitorId".');
        const monitor = await prisma.monitor.findUnique({
            where: { id: rawMonitorId },
            select: { id: true, nome: true }
        });
        if (!monitor) throw httpError(400, 'Monitor informado (monitorId) não encontrado.');
        monitorIdFinal = monitor.id;
        nomeFinal = monitor.nome;
    }
    if (!nomeFinal) {
        throw httpError(400, 'Informe o monitor: "nome"/"monitorNome" (avulso) ou "monitorId" (cadastrado, veja financeiro/opcoes).');
    }
    return { monitorId: monitorIdFinal, nome: nomeFinal };
}

async function resolveContaPagamento(payload = {}) {
    const rawContaId = (payload.contaId ?? payload.accountId ?? '').toString().trim();
    const rawContaNome = (payload.contaNome ?? '').toString().trim();
    let contaNomeFinal = null;
    if (rawContaId || rawContaNome) {
        const accounts = await prisma.bankAccount.findMany({ orderBy: { name: 'asc' } });
        let acc = null;
        if (rawContaId) {
            acc = accounts.find(a => a.id === rawContaId);
            if (!acc) throw httpError(400, 'Conta bancária informada (contaId) não encontrada.');
        } else {
            const normAcc = normalizeStr(rawContaNome);
            acc = accounts.find(a => normalizeStr(a.name) === normAcc)
                || accounts.find(a => normalizeStr(a.name).includes(normAcc));
            if (!acc) throw httpError(400, 'Conta bancária informada (contaNome) não encontrada.');
        }
        contaNomeFinal = acc.name;
    }
    const formaPagamentoFinal = (payload.formaPagamento ?? payload.paymentMethod ?? '').toString().trim().slice(0, 60) || null;
    return { contaNome: contaNomeFinal, formaPagamento: formaPagamentoFinal };
}

function folhaPontoDeterministicId({ monitorId, nome, data }) {
    const identity = monitorId ? `id:${monitorId}` : `nome:${normalizeStr(nome)}`;
    return 'muse_folha_' + crypto.createHash('sha256')
        .update(`folha-ponto|${identity}|${data}`)
        .digest('hex').slice(0, 24);
}

async function createFolhaPontoItem(itemPayload, defaults, index, receiptContext = null) {
    const payload = { ...defaults, ...itemPayload };
    const { monitorId: monitorIdFinal, nome: nomeFinal } = await resolveMonitorRef(payload);
    const evento = await resolveEventoRef(payload);
    const eventoIdFinal = evento ? String(evento.id) : null;

    const rawData = payload.data ?? payload.date ?? payload.dia;
    if (rawData === undefined || rawData === null || String(rawData).trim() === '') {
        throw httpError(400, 'Informe a "data" do dia trabalhado (YYYY-MM-DD).');
    }
    const dataFinal = String(rawData).trim();
    if (!isIsoDate(dataFinal)) throw httpError(400, 'Parâmetro "data" inválido. Use o formato YYYY-MM-DD.');

    const minutosTrabalhados = parseWorkedMinutes(payload);

    const rawValorHora = payload.valorHora ?? payload.valorPorHora ?? payload.hourlyRate;
    let valorHora = null;
    if (rawValorHora !== undefined && rawValorHora !== null && String(rawValorHora).trim() !== '') {
        valorHora = Number(String(rawValorHora).trim().replace(',', '.'));
        if (!Number.isFinite(valorHora) || valorHora <= 0 || valorHora > 100000) {
            throw httpError(400, 'Parâmetro "valorHora" inválido (maior que zero).');
        }
    }
    let valorHoras = parseMoneyValue(payload.valorHoras ?? payload.valorDasHoras ?? payload.valorBase, 'valorHoras');
    if (valorHoras === null && valorHora === null) {
        throw httpError(400, 'Informe "valorHoras" (valor das horas do dia) ou "valorHora" para cálculo automático.');
    }
    if (valorHoras === null) {
        valorHoras = round2((minutosTrabalhados / 60) * valorHora);
    } else if (valorHora !== null) {
        const calculado = round2((minutosTrabalhados / 60) * valorHora);
        if (Math.abs(calculado - valorHoras) > 0.10) {
            throw httpError(400, `valorHoras informado (R$ ${valorHoras}) diverge do cálculo ${formatMinutesAsHours(minutosTrabalhados)} x R$ ${valorHora}/h = R$ ${calculado}. Corrija um dos lados.`);
        }
    }
    if (valorHoras < 0 || valorHoras > 1000000) {
        throw httpError(400, 'Parâmetro "valorHoras" inválido (de 0 a 1.000.000).');
    }

    const adicional = parseMoneyValue(payload.adicional, 'adicional') ?? 0;
    if (adicional < 0 || adicional > 1000000) {
        throw httpError(400, 'Parâmetro "adicional" inválido (de 0 a 1.000.000).');
    }
    const totalFinal = round2(valorHoras + adicional);
    const totalInformado = parseMoneyValue(payload.valor ?? payload.total ?? payload.pagamento ?? payload.amount, 'valor');
    if (totalInformado !== null && Math.abs(totalInformado - totalFinal) > 0.01) {
        throw httpError(400, `Total informado (R$ ${totalInformado}) não bate com valorHoras + adicional = R$ ${totalFinal}. Corrija um dos lados.`);
    }
    if (!Number.isFinite(totalFinal) || totalFinal <= 0 || totalFinal > 1000000) {
        throw httpError(400, 'Informe um valor válido para o dia (maior que zero e até 1.000.000).');
    }

    const rawStatus = (payload.statusPagamento ?? payload.status ?? 'Pendente').toString().trim();
    const statusFinal = ['Executado', 'Pendente'].find(s => normalizeStr(s) === normalizeStr(rawStatus));
    if (!statusFinal) {
        throw httpError(400, 'Parâmetro "statusPagamento" inválido (use Executado ou Pendente).');
    }
    const rawDataPagamento = payload.dataPagamento ?? payload.paymentDate;
    let dataPagamentoFinal = null;
    if (rawDataPagamento !== undefined && rawDataPagamento !== null && String(rawDataPagamento).trim() !== '') {
        dataPagamentoFinal = String(rawDataPagamento).trim();
        if (!isIsoDate(dataPagamentoFinal)) throw httpError(400, 'Parâmetro "dataPagamento" inválido. Use o formato YYYY-MM-DD.');
    } else if (statusFinal === 'Executado') {
        dataPagamentoFinal = getTodaySaoPaulo();
    }

    const parseHora = (raw, label) => {
        if (raw === undefined || raw === null || String(raw).trim() === '') return null;
        const h = String(raw).trim();
        if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(h)) throw httpError(400, `Parâmetro "${label}" inválido. Use HH:MM.`);
        return h;
    };
    const horaEntrada = parseHora(payload.horaEntrada, 'horaEntrada');
    const horaSaida = parseHora(payload.horaSaida, 'horaSaida');

    let numEventos = null;
    if (payload.numEventos !== undefined && payload.numEventos !== null && String(payload.numEventos).trim() !== '') {
        numEventos = Number(payload.numEventos);
        if (!Number.isFinite(numEventos) || numEventos < 0 || numEventos > 100) {
            throw httpError(400, 'Parâmetro "numEventos" inválido.');
        }
    }

    const { contaNome: contaNomeFinal, formaPagamento: formaPagamentoFinal } = await resolveContaPagamento(payload);
    const forcarDuplicado = parseBooleanFlag(payload.forcarDuplicado, false);

    const metaObs = [
        `${FOLHA_PONTO_MARKER} minutos=${minutosTrabalhados}; horas=${formatMinutesAsHours(minutosTrabalhados)};`,
        valorHora !== null ? `valorHora=${Number(valorHora.toFixed(6))};` : null,
        `valorHoras=${valorHoras.toFixed(2)}; adicional=${adicional.toFixed(2)}`
    ].filter(Boolean).join(' ');
    const anotacaoPagamento = [
        contaNomeFinal ? `Conta: ${contaNomeFinal}` : null,
        formaPagamentoFinal ? `Forma: ${formaPagamentoFinal}` : null,
        'Lançado via Muse'
    ].filter(Boolean).join(' · ');
    const userObs = (payload.observacoes ?? payload.observacao ?? payload.notes ?? '').toString().trim().slice(0, 800) || null;
    const observacoesFinal = [anotacaoPagamento, metaObs, userObs].filter(Boolean).join(' — ').slice(0, 1200);

    const rawIdemKey = itemPayload.chaveIdempotencia ?? itemPayload.idempotencyKey
        ?? (defaults.chaveIdempotencia ? `${defaults.chaveIdempotencia}:${index}:${dataFinal}` : null);
    const chaveIdempotencia = rawIdemKey !== undefined && rawIdemKey !== null
        ? String(rawIdemKey).trim().slice(0, 160)
        : '';

    let finalId;
    if (forcarDuplicado) {
        finalId = `muse_folha_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    } else if (chaveIdempotencia) {
        finalId = 'muse_folha_' + crypto.createHash('sha256')
            .update(`folha-ponto-idem|${chaveIdempotencia}`)
            .digest('hex').slice(0, 24);
    } else {
        finalId = folhaPontoDeterministicId({ monitorId: monitorIdFinal, nome: nomeFinal, data: dataFinal });
    }

    if (!forcarDuplicado) {
        const existingById = await prisma.pagamentoMonitor.findUnique({ where: { id: finalId } });
        const sameDay = existingById ? [] : await prisma.pagamentoMonitor.findMany({
            where: { data: dataFinal },
            take: 50
        });
        const existing = existingById || sameDay.find(p => isFolhaPontoPayment(p) && (
            (monitorIdFinal && p.monitorId === monitorIdFinal)
            || normalizeStr(p.nome) === normalizeStr(nomeFinal)
        ));
        if (existing) {
            const existingMeta = parseFolhaPontoMeta(existing.observacoes);
            const sameValues = Math.abs(round2(existing.pagamento) - totalFinal) <= 0.01
                && (existingMeta.minutosTrabalhados === null || existingMeta.minutosTrabalhados === minutosTrabalhados)
                && Math.abs(round2(existing.adicional) - adicional) <= 0.01;
            if (sameValues) {
                return { status: 'jaExistia', jaExistia: true, lancamento: formatMuseFolhaPontoItem(existing) };
            }
            return {
                status: 'conflito',
                jaExistia: true,
                erro: `Já existe folha de ponto de ${nomeFinal} em ${dataFinal} com valores diferentes (existente R$ ${round2(existing.pagamento)}; novo R$ ${totalFinal}). Não sobrescrevi; confira e, se for outro lançamento mesmo, reenvie com forcarDuplicado.`,
                lancamento: formatMuseFolhaPontoItem(existing)
            };
        }
    }

    // Comprovante consolidado do lote (ex.: um Pix pagando vários dias):
    // upload único, mesmo receiptUrl/código em todos os itens criados.
    // O mesmo código entre itens da folha NÃO é duplicidade.
    let receiptUrl = null;
    let receiptAuthCode = String(payload.codigoAutenticacao ?? payload.receiptAuthCode ?? '').trim().slice(0, 120) || null;
    if (receiptContext) {
        const receipt = await receiptContext.ensureUploaded();
        receiptUrl = receipt?.url || null;
        receiptAuthCode = receiptAuthCode || receiptContext.authCode || null;
    }

    const created = await prisma.pagamentoMonitor.create({
        data: {
            id: finalId,
            data: dataFinal,
            dataPagamento: dataPagamentoFinal,
            eventoId: eventoIdFinal,
            monitorId: monitorIdFinal,
            nome: nomeFinal,
            valorBase: valorHoras,
            adicional,
            horasExtras: 0,
            horasDiaria: round2(minutosTrabalhados / 60),
            pagamento: totalFinal,
            statusPagamento: statusFinal,
            horaEntrada,
            horaSaida,
            foiMotorista: parseBooleanFlag(payload.foiMotorista ?? payload.motorista, false),
            numEventos,
            observacoes: observacoesFinal,
            tipo: 'diaria',
            descricao: FOLHA_PONTO_DESCRICAO,
            indicacoes: 0,
            receiptUrl,
            receiptAuthCode
        }
    });

    try {
        Promise.resolve(logAudit({
            entityType: 'PagamentoMonitor',
            entityId: created.id,
            action: 'CREATE',
            user: { id: 'muse-api', name: 'Muse (API)', email: 'muse@api.local' },
            snapshot: {
                id: created.id,
                data: created.data,
                dataPagamento: created.dataPagamento,
                nome: created.nome,
                monitorId: created.monitorId,
                eventoId: created.eventoId,
                pagamento: created.pagamento,
                statusPagamento: created.statusPagamento,
                tipo: created.tipo,
                descricao: created.descricao,
                minutosTrabalhados,
                valorHora,
                valorHoras,
                adicional,
                hasReceipt: Boolean(receiptUrl),
                source: 'muse-api-folha-ponto'
            }
        })).catch(err => console.error('[muse][audit] erro silencioso:', err));
    } catch (err) {
        console.error('[muse][audit] falha síncrona:', err);
    }

    return { status: 'criado', jaExistia: false, lancamento: formatMuseFolhaPontoItem(created) };
}

/**
 * Lança folha de ponto de diarista(s) em lote (um PagamentoMonitor por dia,
 * tipo "diaria", descricao "Folha de ponto diarista"). Sem migração: minutos
 * e valor-hora ficam estruturados em observacoes ([folha-ponto] ...).
 * Resultado por item (criado/jaExistia/conflito/erro): um item inválido ou
 * conflitante não derruba os demais. Reenvio do mesmo monitor+data com os
 * mesmos valores é idempotente; com valores diferentes vira conflito, sem
 * sobrescrever. Campos no nível do lote (monitor, status, conta, valorHora...)
 * valem como padrão e podem ser sobrescritos por item.
 */
async function createFolhaPontoFromMuse({ file, payload = {} } = {}) {
    const rawItens = payload.itens ?? payload.lancamentos ?? payload.folha ?? payload.items;
    let itens;
    if (Array.isArray(rawItens)) {
        itens = rawItens;
    } else if (payload.data || payload.dia || payload.date) {
        itens = [payload];
    } else {
        throw httpError(400, 'Informe "itens" (lista de dias da folha de ponto) ou um único dia com "data".');
    }
    if (itens.length === 0) throw httpError(400, 'A lista "itens" da folha de ponto está vazia.');
    if (itens.length > MAX_FOLHA_PONTO_ITENS) {
        throw httpError(400, `Lote muito grande (máximo de ${MAX_FOLHA_PONTO_ITENS} dias por chamada).`);
    }

    const defaults = { ...payload };
    delete defaults.itens;
    delete defaults.lancamentos;
    delete defaults.folha;
    delete defaults.items;
    delete defaults.comprovanteBase64;
    delete defaults.comprovanteMimeType;
    delete defaults.comprovanteNomeArquivo;

    // Comprovante consolidado opcional do lote (multipart ou base64):
    // sobe uma única vez, só se algum item for realmente criado, e o mesmo
    // arquivo/código é anexado a todos os dias pagos por esse Pix.
    const validatedFile = normalizeUploadedReceiptFile(file, payload);
    const batchAuthCode = String(payload.codigoAutenticacao ?? payload.receiptAuthCode ?? '').trim().slice(0, 120) || null;
    if (batchAuthCode) {
        const [exactTx, exactMon] = await Promise.all([
            prisma.transaction.findFirst({
                where: { receiptAuthCode: batchAuthCode },
                select: { id: true }
            }),
            prisma.pagamentoMonitor.findFirst({
                where: { receiptAuthCode: batchAuthCode },
                select: { id: true, nome: true, descricao: true, observacoes: true }
            })
        ]);
        const folhaDoMesmoMonitor = exactMon && isFolhaPontoPayment(exactMon)
            && normalizeStr(exactMon.nome) === normalizeStr(defaults.nome ?? defaults.monitorNome ?? defaults.monitor ?? exactMon.nome);
        if (exactTx || (exactMon && !folhaDoMesmoMonitor)) {
            throw httpError(409, 'Este código de autenticação já foi lançado fora desta folha de ponto. Confira para não duplicar o pagamento.');
        }
    }
    let uploadPromise = null;
    const receiptContext = (validatedFile || batchAuthCode) ? {
        authCode: batchAuthCode,
        ensureUploaded: async () => {
            if (!validatedFile) return null;
            if (!uploadPromise) {
                uploadPromise = uploadReceipt({
                    file: validatedFile,
                    user: { name: 'Muse (API)', email: 'muse@api.local' }
                });
            }
            return uploadPromise;
        }
    } : null;

    const resultados = [];
    for (let i = 0; i < itens.length; i++) {
        const item = itens[i];
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            resultados.push({ indice: i, status: 'erro', erro: 'Item inválido: esperado objeto com data e horas.' });
            continue;
        }
        try {
            const r = await createFolhaPontoItem(item, defaults, i, receiptContext);
            resultados.push({ indice: i, ...r });
        } catch (err) {
            resultados.push({
                indice: i,
                status: 'erro',
                erro: err?.message || 'Erro ao lançar item da folha de ponto.',
                ...(err?.status ? { httpStatus: err.status } : {})
            });
        }
    }

    const criados = resultados.filter(r => r.status === 'criado');
    const existentes = resultados.filter(r => r.status === 'jaExistia');
    const conflitos = resultados.filter(r => r.status === 'conflito');
    const erros = resultados.filter(r => r.status === 'erro');
    const totalLancado = round2(criados.reduce((acc, r) => acc + (r.lancamento?.total || 0), 0));

    return {
        totalItens: itens.length,
        criados: criados.length,
        jaExistiam: existentes.length,
        conflitos: conflitos.length,
        erros: erros.length,
        totalLancado,
        resultados
    };
}

/**
 * Lista a folha de ponto (PagamentoMonitor marcados como folha) no período,
 * com filtro opcional por monitor (id ou nome) e status.
 */
async function listFolhaPonto({ inicio, fim, status, monitorId, monitorNome } = {}) {
    const range = resolveDateRange(inicio, fim, { defaultToCurrentMonth: true });

    let statusFilter;
    if (status && String(status).trim() && String(status).trim().toLowerCase() !== 'todos') {
        const s = String(status).trim();
        const found = ['Executado', 'Pendente'].find(v => normalizeStr(v) === normalizeStr(s));
        if (!found) throw httpError(400, 'Parâmetro "status" inválido (use Executado, Pendente ou todos).');
        statusFilter = found;
    }

    const rows = await prisma.pagamentoMonitor.findMany({
        where: {
            data: { gte: range.inicio, lte: range.fim },
            ...(statusFilter ? { statusPagamento: statusFilter } : {})
        },
        orderBy: [{ data: 'asc' }, { nome: 'asc' }]
    });

    const normNome = monitorNome ? normalizeStr(monitorNome) : null;
    const folha = rows
        .filter(isFolhaPontoPayment)
        .filter(p => !monitorId || p.monitorId === String(monitorId))
        .filter(p => !normNome || normalizeStr(p.nome).includes(normNome))
        .map(formatMuseFolhaPontoItem);

    const pagos = folha.filter(p => p.statusPagamento === 'Executado').reduce((acc, p) => acc + p.total, 0);
    const pendentes = folha.filter(p => p.statusPagamento !== 'Executado').reduce((acc, p) => acc + p.total, 0);
    const minutos = folha.reduce((acc, p) => acc + (p.minutosTrabalhados || 0), 0);

    return {
        periodo: { inicio: range.inicio, fim: range.fim },
        totalRegistros: folha.length,
        totalMinutos: minutos,
        totalHoras: formatMinutesAsHours(minutos),
        totalPago: round2(pagos),
        totalPendente: round2(pendentes),
        lancamentos: folha
    };
}


const RECEBIMENTO_EVENTO_CATEGORIA = 'Recebimento de evento';
const RECEBIMENTO_EVENTO_MARKER = '[recebimento-evento]';
const MAX_RECEBIMENTO_EVENTOS = 20;
const MAX_RECEBIMENTO_PARCELAS = 24;

function isEventRecebimentoTx(t) {
    return Boolean(t) && t.type === 'REVENUE' && t.eventId !== null && t.eventId !== undefined
        && (t.category === RECEBIMENTO_EVENTO_CATEGORIA
            || String(t.description || '').includes(RECEBIMENTO_EVENTO_MARKER));
}

function normalizeFormaPagamentoRecebimento(raw, fieldLabel = 'formaPagamento') {
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const norm = normalizeStr(raw);
    const aliases = {
        pix: 'PIX',
        dinheiro: 'Dinheiro',
        boleto: 'Boleto',
        transferencia: 'Transferência',
        ted: 'Transferência',
        doc: 'Transferência',
        'cartao de credito': 'Cartão de Crédito',
        credito: 'Cartão de Crédito',
        'cartao de debito': 'Cartão de Débito',
        debito: 'Cartão de Débito'
    };
    if (aliases[norm]) return aliases[norm];
    const found = FORMAS_PAGAMENTO_PADRAO.find(f => normalizeStr(f) === norm);
    if (!found) {
        throw httpError(400, `Parâmetro "${fieldLabel}" inválido. Use uma destas formas: ${FORMAS_PAGAMENTO_PADRAO.join(', ')}.`);
    }
    return found;
}

async function resolveContaRecebimento(payload = {}) {
    const rawContaId = (payload.contaId ?? payload.accountId ?? payload.contaPrevistaId ?? '').toString().trim();
    const rawContaNome = (payload.contaNome ?? payload.contaPrevista ?? payload.conta ?? '').toString().trim();
    if (!rawContaId && !rawContaNome) return { id: null, nome: null };
    const accounts = await prisma.bankAccount.findMany({ orderBy: { name: 'asc' } });
    let acc = null;
    if (rawContaId) {
        acc = accounts.find(a => a.id === rawContaId);
        if (!acc) throw httpError(400, 'Conta bancária informada (contaId) não encontrada.');
    } else {
        const normAcc = normalizeStr(rawContaNome);
        acc = accounts.find(a => normalizeStr(a.name) === normAcc)
            || accounts.find(a => normalizeStr(a.name).includes(normAcc));
        if (!acc) throw httpError(400, 'Conta bancária informada (contaNome) não encontrada.');
    }
    return { id: acc.id, nome: acc.name };
}

function parseParcelaRecebimento(rawParcela, defaults = {}) {
    const payload = { ...defaults, ...(rawParcela || {}) };
    const rawStatus = normalizeStr(payload.status ?? payload.situacao ?? payload.tipoStatus ?? '');
    let status;
    if (['recebido', 'pago', 'executado', 'quitado', 'recebida'].includes(rawStatus)) status = 'recebido';
    else if (['pendente', 'previsto', 'previsao', 'a receber', 'aberto'].includes(rawStatus)) status = 'pendente';
    else if (!rawStatus && (payload.dataRecebimento || payload.dataPagamento)) status = 'recebido';
    else if (!rawStatus && (payload.previsao || payload.dataPrevisao || payload.vencimento)) status = 'pendente';
    else throw httpError(400, 'Informe o "status" da parcela: "recebido" ou "pendente".');

    const valor = parseMoneyValue(payload.valor ?? payload.amount ?? payload.total, 'valor');
    if (valor === null || valor <= 0 || valor > 1000000) {
        throw httpError(400, 'Informe um "valor" válido para a parcela (maior que zero e até 1.000.000).');
    }

    const rawTipo = normalizeStr(payload.tipoParcela ?? payload.tipo ?? payload.natureza ?? '');
    const ehSinal = parseBooleanFlag(payload.ehSinal ?? payload.sinal, false)
        || ['sinal', 'entrada'].includes(rawTipo);
    const tipoParcela = ehSinal ? 'sinal' : (rawTipo || 'parcela');

    const descricao = (payload.descricao ?? payload.description ?? '').toString().trim().slice(0, 240) || null;
    const observacoes = (payload.observacoes ?? payload.observacao ?? payload.notes ?? '').toString().trim().slice(0, 800) || null;
    const codigoAutenticacao = String(payload.codigoAutenticacao ?? payload.receiptAuthCode ?? '').trim().slice(0, 120) || null;
    const rawIdem = payload.chaveIdempotencia ?? payload.idempotencyKey;
    const chaveIdempotencia = rawIdem !== undefined && rawIdem !== null && String(rawIdem).trim() !== ''
        ? String(rawIdem).trim().slice(0, 160) : null;
    const forcarDuplicado = parseBooleanFlag(payload.forcarDuplicado, false);

    if (status === 'recebido') {
        const rawData = payload.dataRecebimento ?? payload.dataPagamento ?? payload.data ?? payload.date;
        let data = rawData !== undefined && rawData !== null && String(rawData).trim() !== ''
            ? String(rawData).trim() : getTodaySaoPaulo();
        if (!isIsoDate(data)) throw httpError(400, 'Parâmetro "data" da parcela recebida inválido. Use YYYY-MM-DD.');
        const formaPagamento = normalizeFormaPagamentoRecebimento(
            payload.formaPagamento ?? payload.forma ?? payload.paymentMethod, 'formaPagamento');
        if (!formaPagamento) {
            throw httpError(400, 'Informe "formaPagamento" da parcela recebida (como o cliente pagou).');
        }
        return {
            status, valor, data, formaPagamento, tipoParcela, ehSinal,
            descricao, observacoes, codigoAutenticacao, chaveIdempotencia, forcarDuplicado,
            contaPayload: payload
        };
    }

    const rawPrevisao = payload.previsao ?? payload.dataPrevisao ?? payload.vencimento ?? payload.data ?? payload.date;
    if (rawPrevisao === undefined || rawPrevisao === null || String(rawPrevisao).trim() === '') {
        throw httpError(400, 'Informe a "previsao" (YYYY-MM-DD) da parcela pendente.');
    }
    const previsao = String(rawPrevisao).trim();
    if (!isIsoDate(previsao)) throw httpError(400, 'Parâmetro "previsao" inválido. Use YYYY-MM-DD.');
    const formaPrevista = normalizeFormaPagamentoRecebimento(
        payload.formaPrevista ?? payload.formaPagamento ?? payload.forma ?? payload.paymentMethod, 'formaPrevista');
    return {
        status, valor, previsao, formaPrevista, tipoParcela, ehSinal,
        descricao, observacoes, codigoAutenticacao: null, chaveIdempotencia, forcarDuplicado,
        contaPayload: payload
    };
}

function formatParcelaRecebidaTx(t) {
    return {
        id: t.id,
        status: 'recebido',
        valor: round2(t.amount),
        data: t.date,
        formaPagamento: t.paymentMethod || null,
        conta: t.account ? { nome: t.account.name, banco: t.account.bank } : null,
        descricao: t.description || null,
        temComprovante: Boolean(t.receiptUrl)
    };
}

function formatParcelaPendenteReceivable(r) {
    return {
        id: r.id,
        status: 'pendente',
        valor: round2(r.amount),
        previsao: r.dueDate,
        formaPrevista: r.paymentMethod || null,
        contaPrevista: r.account ? { nome: r.account.name, banco: r.account.bank } : null,
        descricao: r.description || null,
        observacoes: r.notes || null
    };
}

async function loadRecebimentoState(eventId) {
    const [txs, receivables] = await Promise.all([
        prisma.transaction.findMany({
            where: { type: 'REVENUE', eventId },
            include: { account: { select: { name: true, bank: true } } },
            orderBy: { date: 'asc' }
        }),
        (prisma.eventReceivable
            ? prisma.eventReceivable.findMany({
                where: { eventId, status: 'Pendente' },
                include: { account: { select: { name: true, bank: true } } },
                orderBy: { dueDate: 'asc' }
            })
            : Promise.resolve([])).catch(() => [])
    ]);
    return { txs, receivables };
}

function deriveRecebimentoStatus({ contratado, recebido, pendente, signalAmount, signalReceivedAtual, paymentStatusAtual, temSinalRecebido }) {
    const sinalRecebido = Boolean(signalReceivedAtual)
        || Boolean(temSinalRecebido)
        || (signalAmount > 0 && recebido >= signalAmount - 0.01)
        || (contratado > 0 && recebido >= contratado - 0.01);
    let paymentStatus = paymentStatusAtual || null;
    if (normalizeStr(paymentStatusAtual || '') !== 'cancelado') {
        if (contratado > 0 && recebido >= contratado - 0.01) paymentStatus = 'Quitado';
        else if (recebido > 0.01) {
            paymentStatus = (signalAmount > 0 && recebido <= signalAmount + 0.01 && pendente > 0.01)
                ? 'Sinal Recebido' : 'Pago Parcial';
        } else if (signalAmount > 0 || normalizeStr(paymentStatusAtual || '').includes('sinal')) {
            paymentStatus = 'Aguardando Sinal';
        }
    }
    return { sinalRecebido, paymentStatus };
}

async function createRecebimentosEventoItem(eventPayload, batchDefaults, receiptContext) {
    const defaults = { ...batchDefaults, ...(eventPayload || {}) };
    delete defaults.parcelas;
    delete defaults.recebidos;
    delete defaults.pendentes;
    delete defaults.eventos;

    const ref = await resolveEventoRef(defaults);
    if (!ref) throw httpError(400, 'Informe o evento: "eventoCodigo" (ex.: "#1211") ou "eventoId".');
    const evento = await prisma.event.findUnique({
        where: { id: ref.id },
        select: {
            id: true, code: true, date: true, endDate: true, price: true,
            signalAmount: true, signalReceived: true, paymentStatus: true
        }
    });
    if (!evento) throw httpError(400, 'Evento não encontrado.');

    let rawParcelas = [];
    if (Array.isArray(eventPayload?.parcelas)) rawParcelas = eventPayload.parcelas;
    else if (Array.isArray(eventPayload?.recebidos) || Array.isArray(eventPayload?.pendentes)) {
        rawParcelas = [
            ...(eventPayload.recebidos || []).map(p => ({ status: 'recebido', ...p })),
            ...(eventPayload.pendentes || []).map(p => ({ status: 'pendente', ...p }))
        ];
    } else if (eventPayload?.valor !== undefined) rawParcelas = [eventPayload];
    if (rawParcelas.length === 0) {
        throw httpError(400, `Informe "parcelas" do evento #${evento.code ?? evento.id} (recebidas e/ou pendentes).`);
    }
    if (rawParcelas.length > MAX_RECEBIMENTO_PARCELAS) {
        throw httpError(400, `Parcelas demais para um evento (máximo de ${MAX_RECEBIMENTO_PARCELAS}).`);
    }

    const parcelas = [];
    for (const raw of rawParcelas) {
        const parcela = parseParcelaRecebimento(raw, defaults);
        parcela.conta = await resolveContaRecebimento(parcela.contaPayload);
        delete parcela.contaPayload;
        parcelas.push(parcela);
    }

    const contratado = round2(evento.price || 0);
    const { txs: txsExistentes, receivables: pendentesExistentes } = await loadRecebimentoState(evento.id);
    const recebidoExistente = round2(txsExistentes.reduce((acc, t) => acc + (Number(t.amount) || 0), 0));
    const pendenteExistente = round2(pendentesExistentes.reduce((acc, r) => acc + (Number(r.amount) || 0), 0));

    // Classifica duplicidade/idempotência antes de validar o total, para o
    // reenvio idêntico não estourar o contratado.
    for (const parcela of parcelas) {
        parcela.acao = 'criar';
        parcela.existente = null;
        if (parcela.forcarDuplicado) continue;
        if (parcela.status === 'recebido') {
            let existing = null;
            if (parcela.chaveIdempotencia) {
                const detId = 'muse_rec_' + crypto.createHash('sha256')
                    .update(`recebimento|${parcela.chaveIdempotencia}`).digest('hex').slice(0, 24);
                parcela.deterministicId = detId;
                existing = txsExistentes.find(t => t.id === detId)
                    || await prisma.transaction.findUnique({ where: { id: detId } });
            }
            if (!existing && parcela.codigoAutenticacao) {
                const byCode = txsExistentes.find(t => t.receiptAuthCode === parcela.codigoAutenticacao);
                if (byCode) existing = byCode;
                else {
                    const [otherTx, otherMon] = await Promise.all([
                        prisma.transaction.findFirst({ where: { receiptAuthCode: parcela.codigoAutenticacao }, select: { id: true } }),
                        prisma.pagamentoMonitor.findFirst({ where: { receiptAuthCode: parcela.codigoAutenticacao }, select: { id: true } })
                    ]);
                    if (otherTx || otherMon) {
                        parcela.acao = 'conflito';
                        parcela.erro = 'Este código de autenticação já foi lançado fora deste recebimento. Confira para não duplicar.';
                        continue;
                    }
                }
            }
            if (!existing) {
                existing = txsExistentes.find(t => isEventRecebimentoTx(t)
                    && Math.abs(round2(t.amount) - parcela.valor) <= 0.01
                    && t.date === parcela.data
                    && normalizeStr(t.paymentMethod || '') === normalizeStr(parcela.formaPagamento));
            }
            if (existing) {
                const same = Math.abs(round2(existing.amount) - parcela.valor) <= 0.01
                    && existing.date === parcela.data
                    && Number(existing.eventId) === Number(evento.id);
                parcela.acao = same ? 'jaExistia' : 'conflito';
                parcela.existente = existing;
                if (!same) parcela.erro = 'Já existe lançamento com este código/chave, mas com valores diferentes. Não sobrescrevi.';
            }
        } else {
            let existing = null;
            if (parcela.chaveIdempotencia && prisma.eventReceivable) {
                existing = pendentesExistentes.find(r => r.idempotencyKey === parcela.chaveIdempotencia)
                    || await prisma.eventReceivable.findFirst({ where: { idempotencyKey: parcela.chaveIdempotencia } }).catch(() => null);
                if (existing && Number(existing.eventId) !== Number(evento.id)) {
                    parcela.acao = 'conflito';
                    parcela.erro = 'Esta chave de idempotência já foi usada em outro evento.';
                    continue;
                }
            }
            if (!existing) {
                existing = pendentesExistentes.find(r => Math.abs(round2(r.amount) - parcela.valor) <= 0.01
                    && r.dueDate === parcela.previsao
                    && normalizeStr(r.paymentMethod || '') === normalizeStr(parcela.formaPrevista || ''));
            }
            if (existing) {
                const same = Math.abs(round2(existing.amount) - parcela.valor) <= 0.01
                    && existing.dueDate === parcela.previsao;
                parcela.acao = same ? 'jaExistia' : 'conflito';
                parcela.existente = existing;
                if (!same) parcela.erro = 'Já existe parcela pendente com esta chave, mas com valores diferentes. Não sobrescrevi.';
            }
        }
    }

    // Baixa automática: parcela recebida nova com o mesmo valor de uma pendente
    // existente baixa essa pendente (status "Recebido"), para pendente+recebido
    // não contar o mesmo dinheiro duas vezes.
    const pendentesParaBaixa = pendentesExistentes.slice();
    for (const parcela of parcelas) {
        if (parcela.acao !== 'criar' || parcela.status !== 'recebido') continue;
        const idx = pendentesParaBaixa.findIndex(r => Math.abs(round2(r.amount) - parcela.valor) <= 0.01);
        if (idx >= 0) {
            parcela.baixaReceivableId = pendentesParaBaixa[idx].id;
            pendentesParaBaixa.splice(idx, 1);
        }
    }
    const totalBaixas = parcelas
        .filter(p => p.baixaReceivableId)
        .reduce((acc, p) => acc + p.valor, 0);

    const novasRecebidas = parcelas.filter(p => p.acao === 'criar' && p.status === 'recebido')
        .reduce((acc, p) => acc + p.valor, 0);
    const novasPendentes = parcelas.filter(p => p.acao === 'criar' && p.status === 'pendente')
        .reduce((acc, p) => acc + p.valor, 0);
    const permitirAcima = parseBooleanFlag(defaults.permitirAcimaContratado ?? defaults.forcarAcimaContratado, false);
    if (contratado > 0 && !permitirAcima
        && recebidoExistente + (pendenteExistente - totalBaixas) + novasRecebidas + novasPendentes > contratado + 0.01) {
        throw httpError(400,
            `Recebido + pendente passaria do contratado do evento #${evento.code ?? evento.id} `
            + `(contratado R$ ${contratado}; já lançado R$ ${round2(recebidoExistente + pendenteExistente)}; `
            + `novo R$ ${round2(novasRecebidas + novasPendentes)}). `
            + 'Corrija os valores ou reenvie com "permitirAcimaContratado": true após confirmação.');
    }

    const resultados = [];
    let temSinalRecebido = txsExistentes.some(t => isEventRecebimentoTx(t)
        && /sinal|entrada/i.test(String(t.description || '')));

    for (const parcela of parcelas) {
        if (parcela.acao === 'jaExistia') {
            resultados.push({
                status: 'jaExistia', jaExistia: true,
                parcela: parcela.status === 'recebido'
                    ? formatParcelaRecebidaTx(parcela.existente)
                    : formatParcelaPendenteReceivable(parcela.existente)
            });
            if (parcela.ehSinal && parcela.status === 'recebido') temSinalRecebido = true;
            continue;
        }
        if (parcela.acao === 'conflito') {
            resultados.push({ status: 'conflito', jaExistia: true, erro: parcela.erro });
            continue;
        }

        if (parcela.status === 'recebido') {
            let receiptUrl = null;
            let authCode = parcela.codigoAutenticacao;
            if (receiptContext) {
                const receipt = await receiptContext.ensureUploaded();
                receiptUrl = receipt?.url || null;
                authCode = authCode || receiptContext.authCode || null;
            }
            const finalId = parcela.deterministicId
                || `muse_rec_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
            const descricaoBase = parcela.descricao
                || (parcela.ehSinal ? 'Sinal de recebimento' : 'Recebimento de cliente');
            const created = await prisma.transaction.create({
                data: {
                    id: finalId,
                    description: `${descricaoBase} — evento #${evento.code ?? evento.id} ${RECEBIMENTO_EVENTO_MARKER}`
                        + (parcela.observacoes ? ` — ${parcela.observacoes}` : ''),
                    amount: parcela.valor,
                    type: 'REVENUE',
                    date: parcela.data,
                    category: RECEBIMENTO_EVENTO_CATEGORIA,
                    paymentMethod: parcela.formaPagamento,
                    eventId: evento.id,
                    accountId: parcela.conta.id,
                    declaredBy: 'Muse',
                    receiptUrl,
                    receiptAuthCode: authCode,
                    createdBy: 'Muse (API)'
                },
                include: { account: { select: { name: true, bank: true } } }
            });
            if (parcela.ehSinal) temSinalRecebido = true;
            if (parcela.baixaReceivableId && prisma.eventReceivable?.update) {
                await prisma.eventReceivable.update({
                    where: { id: parcela.baixaReceivableId },
                    data: { status: 'Recebido', updatedBy: 'Muse (API)' }
                }).catch(err => console.error('[muse][recebimento] falha ao baixar pendente:', err));
            }
            try {
                Promise.resolve(logAudit({
                    entityType: 'Transaction',
                    entityId: created.id,
                    action: 'CREATE',
                    user: { id: 'muse-api', name: 'Muse (API)', email: 'muse@api.local' },
                    snapshot: {
                        id: created.id, date: created.date, amount: created.amount,
                        type: 'REVENUE', category: created.category, eventId: evento.id,
                        eventoCodigo: evento.code ?? null, tipoParcela: parcela.tipoParcela,
                        paymentMethod: created.paymentMethod, accountId: created.accountId,
                        hasReceipt: Boolean(receiptUrl), source: 'muse-api-recebimento-evento'
                    }
                })).catch(err => console.error('[muse][audit] erro silencioso:', err));
            } catch (err) { console.error('[muse][audit] falha síncrona:', err); }
            resultados.push({ status: 'criado', jaExistia: false, parcela: formatParcelaRecebidaTx(created) });
        } else {
            if (!prisma.eventReceivable) {
                throw httpError(503, 'Tabela de parcelas pendentes (EventReceivable) indisponível. Rode a migração do backend.');
            }
            const finalId = parcela.chaveIdempotencia
                ? 'muse_pend_' + crypto.createHash('sha256')
                    .update(`recebimento-pendente|${parcela.chaveIdempotencia}`).digest('hex').slice(0, 24)
                : `muse_pend_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
            const created = await prisma.eventReceivable.create({
                data: {
                    id: finalId,
                    eventId: evento.id,
                    amount: parcela.valor,
                    dueDate: parcela.previsao,
                    paymentMethod: parcela.formaPrevista,
                    accountId: parcela.conta.id,
                    description: parcela.descricao
                        || (parcela.ehSinal ? 'Sinal pendente' : 'Parcela pendente de recebimento'),
                    notes: parcela.observacoes,
                    status: 'Pendente',
                    source: 'muse-api',
                    idempotencyKey: parcela.chaveIdempotencia,
                    createdBy: 'Muse (API)'
                },
                include: { account: { select: { name: true, bank: true } } }
            });
            try {
                Promise.resolve(logAudit({
                    entityType: 'EventReceivable',
                    entityId: created.id,
                    action: 'CREATE',
                    user: { id: 'muse-api', name: 'Muse (API)', email: 'muse@api.local' },
                    snapshot: {
                        id: created.id, eventId: evento.id, eventoCodigo: evento.code ?? null,
                        amount: created.amount, dueDate: created.dueDate,
                        paymentMethod: created.paymentMethod, accountId: created.accountId,
                        tipoParcela: parcela.tipoParcela, source: 'muse-api-recebimento-evento'
                    }
                })).catch(err => console.error('[muse][audit] erro silencioso:', err));
            } catch (err) { console.error('[muse][audit] falha síncrona:', err); }
            resultados.push({ status: 'criado', jaExistia: false, parcela: formatParcelaPendenteReceivable(created) });
        }
    }

    const recebidoTotal = round2(recebidoExistente + novasRecebidas);
    const pendenteTotal = round2(pendenteExistente - totalBaixas + novasPendentes);
    const derived = deriveRecebimentoStatus({
        contratado,
        recebido: recebidoTotal,
        pendente: pendenteTotal,
        signalAmount: round2(evento.signalAmount || 0),
        signalReceivedAtual: evento.signalReceived,
        paymentStatusAtual: evento.paymentStatus,
        temSinalRecebido
    });

    let eventoAtualizado = false;
    const updateData = {};
    if (derived.sinalRecebido !== Boolean(evento.signalReceived)) updateData.signalReceived = derived.sinalRecebido;
    if (derived.paymentStatus && derived.paymentStatus !== evento.paymentStatus) {
        updateData.paymentStatus = derived.paymentStatus;
    }
    if (Object.keys(updateData).length > 0 && prisma.event.update) {
        updateData.updatedBy = 'Muse (API)';
        await prisma.event.update({ where: { id: evento.id }, data: updateData });
        eventoAtualizado = true;
        try {
            Promise.resolve(logAudit({
                entityType: 'Event',
                entityId: String(evento.id),
                action: 'UPDATE',
                user: { id: 'muse-api', name: 'Muse (API)', email: 'muse@api.local' },
                snapshot: {
                    eventoCodigo: evento.code ?? null,
                    signalReceived: { old: Boolean(evento.signalReceived), new: derived.sinalRecebido },
                    paymentStatus: { old: evento.paymentStatus || null, new: derived.paymentStatus },
                    recebido: recebidoTotal, pendente: pendenteTotal, contratado,
                    source: 'muse-api-recebimento-evento'
                }
            })).catch(err => console.error('[muse][audit] erro silencioso:', err));
        } catch (err) { console.error('[muse][audit] falha síncrona:', err); }
    }

    return {
        eventoCodigo: evento.code ?? null,
        eventoId: evento.id,
        dataEvento: evento.date,
        contratado,
        recebido: recebidoTotal,
        pendente: pendenteTotal,
        saldoSemParcela: round2(contratado - recebidoTotal - pendenteTotal),
        sinal: round2(evento.signalAmount || 0),
        sinalRecebido: derived.sinalRecebido,
        statusPagamento: derived.paymentStatus,
        eventoAtualizado,
        resultados
    };
}

/**
 * Lança recebimentos de clientes por evento, em lote: parcelas recebidas
 * viram Transaction REVENUE vinculada ao evento (categoria "Recebimento de
 * evento", excluída dos resumos que já somam o preço do evento para não
 * duplicar); parcelas pendentes vão para EventReceivable (previsão/forma
 * prevista), fora da receita realizada. Atualiza signalReceived/paymentStatus
 * de forma derivada, sem tocar paymentDetails. Resultado por evento/parcela.
 */
async function createEventRecebimentosFromMuse({ file, payload = {} } = {}) {
    let eventosPayload;
    if (Array.isArray(payload.eventos)) eventosPayload = payload.eventos;
    else if (payload.eventoCodigo || payload.eventoId || payload.parcelas || payload.recebidos || payload.pendentes) {
        eventosPayload = [payload];
    } else {
        throw httpError(400, 'Informe "eventos" (lista) ou um evento com "eventoCodigo" e "parcelas".');
    }
    if (eventosPayload.length === 0) throw httpError(400, 'A lista "eventos" está vazia.');
    if (eventosPayload.length > MAX_RECEBIMENTO_EVENTOS) {
        throw httpError(400, `Lote muito grande (máximo de ${MAX_RECEBIMENTO_EVENTOS} eventos por chamada).`);
    }

    const batchDefaults = { ...payload };
    delete batchDefaults.eventos;
    delete batchDefaults.parcelas;
    delete batchDefaults.recebidos;
    delete batchDefaults.pendentes;
    delete batchDefaults.comprovanteBase64;
    delete batchDefaults.comprovanteMimeType;
    delete batchDefaults.comprovanteNomeArquivo;

    const validatedFile = normalizeUploadedReceiptFile(file, payload);
    const batchAuthCode = String(payload.codigoAutenticacao ?? payload.receiptAuthCode ?? '').trim().slice(0, 120) || null;
    let uploadPromise = null;
    const receiptContext = (validatedFile || batchAuthCode) ? {
        authCode: batchAuthCode,
        ensureUploaded: async () => {
            if (!validatedFile) return null;
            if (!uploadPromise) {
                uploadPromise = uploadReceipt({
                    file: validatedFile,
                    user: { name: 'Muse (API)', email: 'muse@api.local' }
                });
            }
            return uploadPromise;
        }
    } : null;

    const eventos = [];
    for (let i = 0; i < eventosPayload.length; i++) {
        const item = eventosPayload[i];
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            eventos.push({ indice: i, status: 'erro', erro: 'Item inválido: esperado objeto com eventoCodigo e parcelas.' });
            continue;
        }
        try {
            const r = await createRecebimentosEventoItem(item, batchDefaults, receiptContext);
            const criadas = r.resultados.filter(x => x.status === 'criado').length;
            eventos.push({ indice: i, status: criadas > 0 ? 'criado' : 'jaExistia', ...r });
        } catch (err) {
            eventos.push({
                indice: i,
                status: 'erro',
                eventoCodigo: item.eventoCodigo ?? item.codigoEvento ?? null,
                erro: err?.message || 'Erro ao lançar recebimentos do evento.',
                ...(err?.status ? { httpStatus: err.status } : {})
            });
        }
    }

    const criados = eventos.reduce((acc, e) => acc + (e.resultados || []).filter(r => r.status === 'criado').length, 0);
    return {
        totalEventos: eventosPayload.length,
        parcelasCriadas: criados,
        eventos
    };
}

/**
 * Consulta recebimentos por período (data do evento) e/ou evento específico:
 * contratado, recebido, pendente, saldo, parcelas e próxima previsão.
 * Base do balanço de caixa semanal.
 */
async function listEventRecebimentos({ inicio, fim, eventoCodigo, eventoId } = {}) {
    let eventos;
    let periodo = null;
    if (eventoCodigo || eventoId) {
        const ref = await resolveEventoRef({ eventoCodigo, eventoId });
        const ev = await prisma.event.findUnique({
            where: { id: ref.id },
            select: {
                id: true, code: true, date: true, endDate: true, price: true,
                signalAmount: true, signalReceived: true, paymentStatus: true, eventType: true, status: true
            }
        });
        eventos = ev ? [ev] : [];
    } else {
        const range = resolveDateRange(inicio, fim, { defaultToCurrentMonth: true });
        periodo = { inicio: range.inicio, fim: range.fim };
        eventos = await prisma.event.findMany({
            where: {
                date: { lte: range.fim },
                OR: [
                    { endDate: { gte: range.inicio } },
                    { date: { gte: range.inicio } }
                ]
            },
            select: {
                id: true, code: true, date: true, endDate: true, price: true,
                signalAmount: true, signalReceived: true, paymentStatus: true, eventType: true, status: true
            },
            orderBy: { date: 'asc' }
        });
        eventos = eventos.filter(ev => ev.eventType !== 'meeting'
            && normalizeStr(ev.status || '') !== 'cancelado');
    }

    const resultado = [];
    for (const evento of eventos) {
        const { txs, receivables } = await loadRecebimentoState(evento.id);
        const contratado = round2(evento.price || 0);
        const recebido = round2(txs.reduce((acc, t) => acc + (Number(t.amount) || 0), 0));
        const pendente = round2(receivables.reduce((acc, r) => acc + (Number(r.amount) || 0), 0));
        const temSinalRecebido = txs.some(t => isEventRecebimentoTx(t)
            && /sinal|entrada/i.test(String(t.description || '')));
        const derived = deriveRecebimentoStatus({
            contratado, recebido, pendente,
            signalAmount: round2(evento.signalAmount || 0),
            signalReceivedAtual: evento.signalReceived,
            paymentStatusAtual: evento.paymentStatus,
            temSinalRecebido
        });
        const proxima = receivables.length > 0 ? receivables[0] : null;
        resultado.push({
            eventoCodigo: evento.code ?? null,
            eventoId: evento.id,
            dataEvento: evento.date,
            contratado,
            recebido,
            pendente,
            saldoSemParcela: round2(contratado - recebido - pendente),
            sinal: round2(evento.signalAmount || 0),
            sinalRecebido: derived.sinalRecebido,
            statusPagamento: derived.paymentStatus,
            proximaPrevisao: proxima ? proxima.dueDate : null,
            formaPrevista: proxima ? (proxima.paymentMethod || null) : null,
            parcelasRecebidas: txs.map(formatParcelaRecebidaTx),
            parcelasPendentes: receivables.map(formatParcelaPendenteReceivable)
        });
    }

    return {
        periodo,
        totalEventos: resultado.length,
        totais: {
            contratado: round2(resultado.reduce((acc, e) => acc + e.contratado, 0)),
            recebido: round2(resultado.reduce((acc, e) => acc + e.recebido, 0)),
            pendente: round2(resultado.reduce((acc, e) => acc + e.pendente, 0)),
            saldoSemParcela: round2(resultado.reduce((acc, e) => acc + e.saldoSemParcela, 0))
        },
        eventos: resultado
    };
}

/**
 * Lê e extrai dados de um comprovante com IA (dry-run, sem gravar no banco nem fazer upload).
 */
async function analyzeReceiptForMuse({ file, base64Payload, descricao, destino } = {}) {
    const validatedFile = normalizeUploadedReceiptFile(file, base64Payload);
    if (!validatedFile) {
        throw httpError(400, 'Envie uma foto, print ou PDF do comprovante.');
    }

    if (!AIService.isConfigured()) {
        throw httpError(503, 'Leitura automática de comprovante (GEMINI_API_KEY) não configurada no servidor.');
    }

    const destinoFinal = String(destino ?? base64Payload?.destino ?? 'gasto').trim().toLowerCase();
    if (!['gasto', 'monitor'].includes(destinoFinal)) {
        throw httpError(400, 'Parâmetro "destino" inválido (use gasto ou monitor).');
    }

    const [categories, accounts, vehicles, monitors] = await Promise.all([
        prisma.expenseCategory.findMany({ orderBy: { name: 'asc' } }),
        prisma.bankAccount.findMany({ orderBy: { name: 'asc' } }),
        prisma.vehicle.findMany({ where: { active: true }, orderBy: { name: 'asc' } }).catch(() => []),
        destinoFinal === 'monitor' && prisma.monitor
            ? prisma.monitor.findMany({ orderBy: { nome: 'asc' }, select: { id: true, nome: true } }).catch(() => [])
            : Promise.resolve([])
    ]);

    const hint = descricao ? String(descricao).trim().slice(0, 500) : '';
    const aiResult = await AIService.parseReceipt({
        buffer: validatedFile.buffer,
        mimetype: validatedFile.mimetype,
        originalname: validatedFile.originalname,
        hint,
        targetHint: destinoFinal,
        categories,
        accounts,
        vehicles,
        monitors,
        pendingMonitorPayments: [],
        userName: 'Muse',
        todayIso: getTodaySaoPaulo()
    });

    const parsed = aiResult.parsed;
    const duplicado = destinoFinal === 'monitor'
        ? await checkMonitorPaymentDuplicate({
            authCode: parsed.authCode,
            nome: hint || null,
            data: parsed.date,
            total: parsed.amount
        })
        : await checkExpenseDuplicate({
            authCode: parsed.authCode,
            amount: parsed.amount,
            date: parsed.date
        });

    return {
        destino: destinoFinal,
        dadosExtraidos: {
            descricao: parsed.description || null,
            valor: parsed.amount ?? null,
            data: parsed.date || null,
            categoria: parsed.category || null,
            formaPagamento: parsed.paymentMethod || null,
            contaSugeridaId: parsed.suggestedAccountId || null,
            detalhe: parsed.expenseDetail || null,
            codigoAutenticacao: parsed.authCode || null,
            observacoes: parsed.notes || null
        },
        duplicado
    };
}

/**
 * Lança um novo gasto (type: 'EXPENSE') no financeiro a partir do Muse,
 * com suporte opcional a comprovante (multipart ou base64), leitura IA,
 * idempotência e proteção anti-duplicidade.
 */
async function createExpenseFromMuse({ file, payload = {} } = {}) {
    const validatedFile = normalizeUploadedReceiptFile(file, payload);
    const forcarDuplicado = parseBooleanFlag(payload.forcarDuplicado, false);

    const rawIdemKey = payload.chaveIdempotencia ?? payload.idempotencyKey;
    const chaveIdempotencia = rawIdemKey !== undefined && rawIdemKey !== null
        ? String(rawIdemKey).trim().slice(0, 120)
        : '';

    let txId = null;
    if (chaveIdempotencia) {
        txId = 'muse_' + crypto.createHash('sha256').update(chaveIdempotencia).digest('hex').slice(0, 24);
        const existing = await prisma.transaction.findUnique({
            where: { id: txId },
            include: { account: { select: { name: true, bank: true } } }
        });
        if (existing) {
            return {
                jaExistia: true,
                comprovanteAnexado: Boolean(existing.receiptUrl),
                avisoStorage: null,
                extraidoPorIA: false,
                lancamento: formatMuseExpense(existing)
            };
        }
    }

    const rawDescricao = (payload.descricao ?? payload.description ?? '').toString().trim();
    const rawValor = payload.valor ?? payload.amount;
    const hasExplicitValue = rawValor !== undefined && rawValor !== null && String(rawValor).trim() !== '';

    const shouldParseWithAI = validatedFile
        ? parseBooleanFlag(payload.extrairComIA, !hasExplicitValue)
        : false;

    const [categories, accounts] = await Promise.all([
        prisma.expenseCategory.findMany({ orderBy: { name: 'asc' } }),
        prisma.bankAccount.findMany({ orderBy: { name: 'asc' } })
    ]);

    let parsed = null;
    if (shouldParseWithAI && validatedFile) {
        if (!AIService.isConfigured()) {
            if (!hasExplicitValue) {
                throw httpError(503, 'Leitura automática de comprovante (GEMINI_API_KEY) não configurada no servidor. Informe valor e descrição manualmente.');
            }
        } else {
            const vehicles = await prisma.vehicle.findMany({ where: { active: true }, orderBy: { name: 'asc' } }).catch(() => []);
            const aiResult = await AIService.parseReceipt({
                buffer: validatedFile.buffer,
                mimetype: validatedFile.mimetype,
                originalname: validatedFile.originalname,
                hint: rawDescricao.slice(0, 500),
                targetHint: 'gasto',
                categories,
                accounts,
                vehicles,
                monitors: [],
                pendingMonitorPayments: [],
                userName: 'Muse',
                todayIso: getTodaySaoPaulo()
            });
            parsed = aiResult.parsed;
        }
    }

    // Valor: explícito sempre vence o extraído pela IA
    let valor = null;
    if (hasExplicitValue) {
        const strVal = String(rawValor).trim();
        const normalizedVal = /^\d+,\d{1,2}$/.test(strVal) ? strVal.replace(',', '.') : strVal;
        valor = Number(normalizedVal);
    } else if (parsed && parsed.amount != null) {
        valor = Number(parsed.amount);
    }
    if (!Number.isFinite(valor) || valor <= 0 || valor > 1000000) {
        throw httpError(400, 'Informe um valor válido para o gasto (maior que zero e até 1.000.000).');
    }
    valor = round2(valor);

    // Descrição: preserva a descrição enviada pelo usuário se preenchida
    const descricaoFinal = (rawDescricao || (parsed?.description ? String(parsed.description).trim() : '')).slice(0, 300);
    if (!descricaoFinal) {
        throw httpError(400, 'Informe uma descrição para o gasto.');
    }

    // Data
    const rawData = payload.data ?? payload.date;
    let dataFinal;
    if (rawData !== undefined && rawData !== null && String(rawData).trim() !== '') {
        const trimmedDate = String(rawData).trim();
        if (!isIsoDate(trimmedDate)) {
            throw httpError(400, 'Parâmetro "data" inválido. Use o formato YYYY-MM-DD.');
        }
        dataFinal = trimmedDate;
    } else {
        dataFinal = (parsed?.date && isIsoDate(parsed.date)) ? parsed.date : getTodaySaoPaulo();
    }

    // Categoria
    const rawCategoria = (payload.categoria ?? payload.category ?? parsed?.category ?? '').toString().trim();
    let categoriaFinal = 'Outros';
    if (rawCategoria) {
        const normCat = normalizeStr(rawCategoria);
        const matchCat = categories.find(c => normalizeStr(c.name) === normCat)
            || categories.find(c => normalizeStr(c.name).includes(normCat) || normCat.includes(normalizeStr(c.name)));
        categoriaFinal = matchCat ? matchCat.name : rawCategoria.slice(0, 80);
    }

    // Conta bancária
    const rawContaId = (payload.contaId ?? payload.accountId ?? '').toString().trim();
    const rawContaNome = (payload.contaNome ?? '').toString().trim();
    let accountIdFinal = null;
    if (rawContaId) {
        const acc = accounts.find(a => a.id === rawContaId);
        if (!acc) throw httpError(400, 'Conta bancária informada (contaId) não encontrada.');
        accountIdFinal = acc.id;
    } else if (rawContaNome) {
        const normAcc = normalizeStr(rawContaNome);
        const acc = accounts.find(a => normalizeStr(a.name) === normAcc)
            || accounts.find(a => normalizeStr(a.name).includes(normAcc));
        if (!acc) throw httpError(400, 'Conta bancária informada (contaNome) não encontrada.');
        accountIdFinal = acc.id;
    } else if (parsed?.suggestedAccountId && accounts.some(a => a.id === parsed.suggestedAccountId)) {
        accountIdFinal = parsed.suggestedAccountId;
    }

    // Forma de pagamento, detalhe, declarante
    const formaPagamentoFinal = (payload.formaPagamento ?? payload.paymentMethod ?? parsed?.paymentMethod ?? '').toString().trim().slice(0, 60) || null;
    const detalheFinal = (payload.detalhe ?? payload.expenseDetail ?? parsed?.expenseDetail ?? '').toString().trim().slice(0, 80) || null;
    const declaradoPorFinal = (payload.declaradoPor ?? payload.declaredBy ?? 'Muse').toString().trim().slice(0, 120) || 'Muse';

    // Evento vinculado (opcional): eventoId (id interno) ou eventoCodigo (#1215)
    const eventoVinculado = await resolveEventoRef(payload);
    const eventoIdFinal = eventoVinculado ? eventoVinculado.id : null;

    const rawAuthCode = payload.codigoAutenticacao ?? payload.receiptAuthCode ?? parsed?.authCode ?? '';
    const receiptAuthCode = String(rawAuthCode).trim().slice(0, 120) || null;

    // Checagem anti-duplicidade ANTES de fazer upload ou gravar no banco
    if (!forcarDuplicado) {
        const dup = await checkExpenseDuplicate({
            authCode: receiptAuthCode,
            amount: valor,
            date: dataFinal
        });
        if (dup) {
            const err = httpError(409, dup.mensagem);
            err.duplicado = dup;
            throw err;
        }
    }

    // Upload do comprovante para o Firebase Storage
    let uploadResult = null;
    if (validatedFile) {
        uploadResult = await uploadReceipt({
            file: validatedFile,
            user: { name: 'Muse (API)', email: 'muse@api.local' }
        });
    }
    const receiptUrl = uploadResult?.url || null;

    const finalId = txId || (`muse_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`);
    const created = await prisma.transaction.create({
        data: {
            id: finalId,
            description: descricaoFinal,
            amount: valor,
            type: 'EXPENSE',
            date: dataFinal,
            category: categoriaFinal,
            paymentMethod: formaPagamentoFinal,
            accountId: accountIdFinal,
            declaredBy: declaradoPorFinal,
            expenseDetail: detalheFinal,
            eventId: eventoIdFinal,
            receiptUrl,
            receiptAuthCode,
            createdBy: 'Muse (API)'
        },
        include: {
            account: { select: { name: true, bank: true } }
        }
    });

    try {
        Promise.resolve(logAudit({
            entityType: 'Transaction',
            entityId: created.id,
            action: 'CREATE',
            user: { id: 'muse-api', name: 'Muse (API)', email: 'muse@api.local' },
            snapshot: {
                id: created.id,
                date: created.date,
                description: created.description,
                amount: created.amount,
                category: created.category,
                accountId: created.accountId,
                eventId: created.eventId ?? null,
                hasReceipt: Boolean(receiptUrl),
                source: 'muse-api'
            }
        })).catch(err => console.error('[muse][audit] erro silencioso:', err));
    } catch (err) {
        console.error('[muse][audit] falha síncrona:', err);
    }

    return {
        jaExistia: false,
        comprovanteAnexado: Boolean(receiptUrl),
        avisoStorage: uploadResult?.warning || null,
        extraidoPorIA: Boolean(parsed),
        lancamento: formatMuseExpense(created)
    };
}

/**
 * Edita um gasto existente (type: 'EXPENSE') a partir do Muse.
 * Apenas campos seguros são editáveis; tipo, comprovante e código de
 * autenticação não mudam, e receitas não podem ser editadas por esta rota.
 */
async function updateExpenseFromMuse({ id, payload = {} } = {}) {
    const txId = String(id || '').trim();
    if (!txId) {
        throw httpError(400, 'Informe o id do gasto a editar.');
    }

    const existing = await prisma.transaction.findUnique({
        where: { id: txId },
        include: { account: { select: { name: true, bank: true } } }
    });
    if (!existing) {
        throw httpError(404, 'Gasto não encontrado.');
    }
    if (existing.type !== 'EXPENSE') {
        throw httpError(400, 'Somente gastos (EXPENSE) podem ser editados por esta rota.');
    }

    const rawTipo = payload.tipo ?? payload.type;
    if (rawTipo !== undefined && rawTipo !== null && String(rawTipo).trim().toUpperCase() !== 'EXPENSE') {
        throw httpError(400, 'Não é permitido alterar o tipo do lançamento.');
    }

    const has = (...keys) => keys.some(k => Object.prototype.hasOwnProperty.call(payload, k) && payload[k] !== undefined);
    const data = {};

    if (has('descricao', 'description')) {
        const descricao = String(payload.descricao ?? payload.description ?? '').trim().slice(0, 300);
        if (!descricao) throw httpError(400, 'Informe uma descrição para o gasto.');
        data.description = descricao;
    }

    if (has('valor', 'amount')) {
        const rawValor = payload.valor ?? payload.amount;
        const strVal = String(rawValor).trim();
        const normalizedVal = /^\d+,\d{1,2}$/.test(strVal) ? strVal.replace(',', '.') : strVal;
        const valor = Number(normalizedVal);
        if (!Number.isFinite(valor) || valor <= 0 || valor > 1000000) {
            throw httpError(400, 'Informe um valor válido para o gasto (maior que zero e até 1.000.000).');
        }
        data.amount = round2(valor);
    }

    if (has('data', 'date')) {
        const trimmedDate = String(payload.data ?? payload.date ?? '').trim();
        if (!isIsoDate(trimmedDate)) {
            throw httpError(400, 'Parâmetro "data" inválido. Use o formato YYYY-MM-DD.');
        }
        data.date = trimmedDate;
    }

    if (has('categoria', 'category')) {
        const rawCategoria = String(payload.categoria ?? payload.category ?? '').trim();
        if (!rawCategoria) {
            data.category = 'Outros';
        } else {
            const categories = await prisma.expenseCategory.findMany({ orderBy: { name: 'asc' } });
            const normCat = normalizeStr(rawCategoria);
            const matchCat = categories.find(c => normalizeStr(c.name) === normCat)
                || categories.find(c => normalizeStr(c.name).includes(normCat) || normCat.includes(normalizeStr(c.name)));
            data.category = matchCat ? matchCat.name : rawCategoria.slice(0, 80);
        }
    }

    if (has('contaId', 'accountId', 'contaNome')) {
        const rawContaId = (payload.contaId ?? payload.accountId ?? '').toString().trim();
        const rawContaNome = (payload.contaNome ?? '').toString().trim();
        if (!rawContaId && !rawContaNome) {
            data.accountId = null;
        } else {
            const accounts = await prisma.bankAccount.findMany({ orderBy: { name: 'asc' } });
            let acc = null;
            if (rawContaId) {
                acc = accounts.find(a => a.id === rawContaId);
                if (!acc) throw httpError(400, 'Conta bancária informada (contaId) não encontrada.');
            } else {
                const normAcc = normalizeStr(rawContaNome);
                acc = accounts.find(a => normalizeStr(a.name) === normAcc)
                    || accounts.find(a => normalizeStr(a.name).includes(normAcc));
                if (!acc) throw httpError(400, 'Conta bancária informada (contaNome) não encontrada.');
            }
            data.accountId = acc.id;
        }
    }

    if (has('formaPagamento', 'paymentMethod')) {
        data.paymentMethod = String(payload.formaPagamento ?? payload.paymentMethod ?? '').trim().slice(0, 60) || null;
    }

    if (has('detalhe', 'expenseDetail')) {
        data.expenseDetail = String(payload.detalhe ?? payload.expenseDetail ?? '').trim().slice(0, 80) || null;
    }

    // Atribuir/remover evento: eventoId/eventoCodigo vincula; null ou "" desvincula
    if (has('eventoId', 'eventId', 'eventoCodigo', 'codigoEvento', 'eventCode')) {
        const evento = await resolveEventoRef(payload);
        data.eventId = evento ? evento.id : null;
    }

    if (Object.keys(data).length === 0) {
        throw httpError(400, 'Nenhum campo editável informado. Envie ao menos um de: descricao, valor, data, categoria, formaPagamento, contaId, detalhe, eventoId, eventoCodigo.');
    }

    // Anti-duplicidade quando valor/data mudam (ignorando o próprio lançamento)
    const forcarDuplicado = parseBooleanFlag(payload.forcarDuplicado, false);
    const valorFinal = data.amount !== undefined ? data.amount : round2(existing.amount);
    const dataFinal = data.date !== undefined ? data.date : existing.date;
    const mudouValorOuData = valorFinal !== round2(existing.amount) || dataFinal !== existing.date;
    if (!forcarDuplicado && mudouValorOuData) {
        const dup = await checkExpenseDuplicate({
            authCode: null,
            amount: valorFinal,
            date: dataFinal,
            excludeId: existing.id
        });
        if (dup) {
            const err = httpError(409, dup.mensagem);
            err.duplicado = dup;
            throw err;
        }
    }

    data.updatedBy = 'Muse (API)';

    const updated = await prisma.transaction.update({
        where: { id: existing.id },
        data,
        include: { account: { select: { name: true, bank: true } } }
    });

    try {
        Promise.resolve(logAudit({
            entityType: 'Transaction',
            entityId: updated.id,
            action: 'UPDATE',
            user: { id: 'muse-api', name: 'Muse (API)', email: 'muse@api.local' },
            snapshot: {
                id: updated.id,
                antes: {
                    date: existing.date,
                    description: existing.description,
                    amount: existing.amount,
                    category: existing.category,
                    accountId: existing.accountId,
                    eventId: existing.eventId ?? null
                },
                depois: {
                    date: updated.date,
                    description: updated.description,
                    amount: updated.amount,
                    category: updated.category,
                    accountId: updated.accountId,
                    eventId: updated.eventId ?? null
                },
                source: 'muse-api'
            }
        })).catch(err => console.error('[muse][audit] erro silencioso:', err));
    } catch (err) {
        console.error('[muse][audit] falha síncrona:', err);
    }

    return {
        atualizado: true,
        lancamento: formatMuseExpense(updated)
    };
}

module.exports = {
    MAX_RANGE_DAYS,
    getTodaySaoPaulo,
    resolveDateRange,
    resolveMonthYear,
    formatMuseEvent,
    listAgenda,
    getAgendaById,
    checkAvailability,
    listToys,
    getFinanceSummary,
    listFinanceTransactions,
    listFixedExpenses,
    listMonitorPayments,
    getFinanceOptions,
    analyzeReceiptForMuse,
    createExpenseFromMuse,
    updateExpenseFromMuse,
    createMonitorPaymentFromMuse,
    createFolhaPontoFromMuse,
    listFolhaPonto,
    createEventRecebimentosFromMuse,
    listEventRecebimentos,
    upsertEventAssignmentFromMuse
};
