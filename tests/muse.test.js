const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');

// --- Mocks isolados em memória (antes de carregar MuseService / EventService) ---

const prismaClientPath = require.resolve('../prisma/client');
const receiptServicePath = require.resolve('../services/ReceiptUploadService');
const aiServicePath = require.resolve('../services/AIService');
const auditServicePath = require.resolve('../services/audit');

const realReceiptService = require('../services/ReceiptUploadService');

const mockState = {
    events: [],
    toys: [],
    transactions: [],
    monitors: [],
    monitorPayments: [],
    fixedExpenses: [],
    employees: [],
    commissionScales: [],
    expenseCategories: [],
    bankAccounts: [],
    vehicles: [],
    eventReceivables: [],
    eventAssignments: [],
    nextAssignmentId: 1,
    auditLogs: [],
    uploadCalls: [],
    aiParseCalls: [],
    aiConfigured: true,
    aiParsedResponse: null,
    uploadResult: { url: 'https://storage.googleapis.com/bucket/comprovantes/2026-12/rec-mock.png', storagePath: 'comprovantes/2026-12/rec-mock.png' }
};

const mockPrisma = {
    event: {
        findMany: async ({ where } = {}) => {
            let list = mockState.events.slice();
            if (where?.date?.lte) list = list.filter(e => e.date <= where.date.lte);
            return list;
        },
        findUnique: async ({ where }) => {
            if (where.id !== undefined) return mockState.events.find(e => e.id === where.id) || null;
            if (where.code !== undefined) return mockState.events.find(e => e.code === where.code) || null;
            return null;
        },
        update: async ({ where, data }) => {
            const ev = mockState.events.find(e => e.id === where.id);
            if (!ev) throw new Error('Event not found');
            Object.assign(ev, data);
            return ev;
        }
    },
    eventReceivable: {
        findMany: async ({ where } = {}) => {
            let list = mockState.eventReceivables.slice();
            if (where?.eventId !== undefined) list = list.filter(r => r.eventId === where.eventId);
            if (where?.status) list = list.filter(r => r.status === where.status);
            return list.sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
        },
        findFirst: async ({ where } = {}) => {
            if (where?.idempotencyKey) {
                return mockState.eventReceivables.find(r => r.idempotencyKey === where.idempotencyKey) || null;
            }
            return null;
        },
        create: async ({ data }) => {
            const acc = data.accountId
                ? mockState.bankAccounts.find(a => a.id === data.accountId) || null
                : null;
            const created = { ...data, account: acc ? { name: acc.name, bank: acc.bank } : null };
            mockState.eventReceivables.push(created);
            return created;
        },
        update: async ({ where, data }) => {
            const rec = mockState.eventReceivables.find(r => r.id === where.id);
            if (!rec) throw new Error('EventReceivable not found');
            Object.assign(rec, data);
            return rec;
        }
    },

    eventAssignment: {
        findMany: async ({ where } = {}) => {
            let list = mockState.eventAssignments.slice();
            if (where?.eventId !== undefined) list = list.filter(a => a.eventId === where.eventId);
            if (where?.monitorId !== undefined) list = list.filter(a => a.monitorId === where.monitorId);
            return list;
        },
        create: async ({ data }) => {
            const created = { id: mockState.nextAssignmentId++, ...data };
            mockState.eventAssignments.push(created);
            return created;
        },
        update: async ({ where, data }) => {
            const rec = mockState.eventAssignments.find(a => a.id === where.id);
            if (!rec) throw new Error('EventAssignment not found');
            Object.assign(rec, data);
            return rec;
        }
    },
    toy: {
        findMany: async () => mockState.toys
    },
    transaction: {
        findMany: async ({ where, take } = {}) => {
            let list = mockState.transactions.slice();
            if (where?.type) list = list.filter(t => t.type === where.type);
            if (where?.date?.gte) list = list.filter(t => t.date >= where.date.gte);
            if (where?.date?.lte) list = list.filter(t => t.date <= where.date.lte);
            if (where?.amount?.gte !== undefined) list = list.filter(t => t.amount >= where.amount.gte);
            if (where?.amount?.lte !== undefined) list = list.filter(t => t.amount <= where.amount.lte);
            if (where?.category) list = list.filter(t => t.category === where.category);
            if (where?.eventId !== undefined) list = list.filter(t => t.eventId === where.eventId);
            if (where?.id?.not) list = list.filter(t => t.id !== where.id.not);
            if (take) list = list.slice(0, take);
            return list;
        },
        findFirst: async ({ where } = {}) => {
            if (where?.receiptAuthCode) {
                return mockState.transactions.find(t => t.receiptAuthCode === where.receiptAuthCode) || null;
            }
            return null;
        },
        findUnique: async ({ where } = {}) => {
            return mockState.transactions.find(t => t.id === where?.id) || null;
        },
        create: async ({ data }) => {
            const acc = data.accountId
                ? mockState.bankAccounts.find(a => a.id === data.accountId) || null
                : null;
            const created = {
                ...data,
                account: acc ? { name: acc.name, bank: acc.bank } : null
            };
            mockState.transactions.push(created);
            return created;
        },
        update: async ({ where, data }) => {
            const tx = mockState.transactions.find(t => t.id === where.id);
            if (!tx) throw new Error('Transaction not found');
            Object.assign(tx, data);
            const acc = tx.accountId
                ? mockState.bankAccounts.find(a => a.id === tx.accountId) || null
                : null;
            tx.account = acc ? { name: acc.name, bank: acc.bank } : null;
            return tx;
        }
    },
    monitor: {
        findMany: async () => mockState.monitors,
        findUnique: async ({ where } = {}) => mockState.monitors.find(m => m.id === where?.id) || null
    },
    pagamentoMonitor: {
        findMany: async ({ where, take } = {}) => {
            let list = mockState.monitorPayments.slice();
            if (where?.data?.gte) list = list.filter(p => p.data >= where.data.gte);
            if (where?.data?.lte) list = list.filter(p => p.data <= where.data.lte);
            if (typeof where?.data === 'string') list = list.filter(p => p.data === where.data);
            if (where?.statusPagamento) list = list.filter(p => p.statusPagamento === where.statusPagamento);
            if (where?.pagamento?.gte !== undefined) list = list.filter(p => p.pagamento >= where.pagamento.gte);
            if (where?.pagamento?.lte !== undefined) list = list.filter(p => p.pagamento <= where.pagamento.lte);
            if (where?.id?.not) list = list.filter(p => p.id !== where.id.not);
            if (take) list = list.slice(0, take);
            return list;
        },
        findFirst: async ({ where } = {}) => {
            if (where?.receiptAuthCode) {
                return mockState.monitorPayments.find(p => p.receiptAuthCode === where.receiptAuthCode) || null;
            }
            return null;
        },
        findUnique: async ({ where } = {}) => mockState.monitorPayments.find(p => p.id === where?.id) || null,
        create: async ({ data }) => {
            const created = { ...data };
            mockState.monitorPayments.push(created);
            return created;
        }
    },
    fixedExpense: {
        findMany: async () => mockState.fixedExpenses
    },
    funcionario: {
        findMany: async () => mockState.employees
    },
    faixaComissao: {
        findMany: async () => mockState.commissionScales
    },
    expenseCategory: {
        findMany: async () => mockState.expenseCategories
    },
    bankAccount: {
        findMany: async () => mockState.bankAccounts
    },
    vehicle: {
        findMany: async () => mockState.vehicles
    }
};

require.cache[prismaClientPath] = {
    id: prismaClientPath,
    filename: prismaClientPath,
    loaded: true,
    exports: mockPrisma
};

require.cache[receiptServicePath] = {
    id: receiptServicePath,
    filename: receiptServicePath,
    loaded: true,
    exports: {
        ALLOWED_RECEIPT_MIME: realReceiptService.ALLOWED_RECEIPT_MIME,
        normalizeReceiptMime: realReceiptService.normalizeReceiptMime,
        uploadReceipt: async (args) => {
            mockState.uploadCalls.push(args);
            return mockState.uploadResult;
        }
    }
};

require.cache[aiServicePath] = {
    id: aiServicePath,
    filename: aiServicePath,
    loaded: true,
    exports: {
        isConfigured: () => mockState.aiConfigured,
        parseReceipt: async (args) => {
            mockState.aiParseCalls.push(args);
            return { parsed: mockState.aiParsedResponse };
        }
    }
};

require.cache[auditServicePath] = {
    id: auditServicePath,
    filename: auditServicePath,
    loaded: true,
    exports: {
        logAudit: async (entry) => {
            mockState.auditLogs.push(entry);
        },
        computeChanges: () => null
    }
};

const {
    authenticateMuse,
    requireMuseScope,
    restrictMuseMethods,
    hashApiKey
} = require('../middleware/museAuth');
const MuseService = require('../services/MuseService');

function makeRes() {
    return {
        statusCode: 200,
        headers: {},
        body: null,
        set(k, v) { this.headers[k.toLowerCase()] = v; },
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; }
    };
}

function resetMocks() {
    mockState.events = [];
    mockState.toys = [];
    mockState.transactions = [];
    mockState.monitors = [
        { id: 'mon-1', nome: 'Lucas', status: 'ativo', cpf: '111.222.333-44', telefone: '(62) 90000-0000' },
        { id: 'mon-2', nome: 'Ana Paula', status: 'reserva' },
        { id: 'mon-3', nome: 'Desqualificado', status: 'desqualificado' }
    ];
    mockState.monitorPayments = [];
    mockState.fixedExpenses = [];
    mockState.employees = [];
    mockState.commissionScales = [];
    mockState.expenseCategories = [
        { id: 'gc-2', name: 'Combustível' },
        { id: 'gc-4', name: 'Alimentação' },
        { id: 'gc-8', name: 'Outros' }
    ];
    mockState.bankAccounts = [
        { id: 'acc-1', name: 'Conta Principal', bank: 'Inter', type: 'Corrente', agency: '0001', number: '99999-1' }
    ];
    mockState.eventReceivables = [];
    mockState.eventAssignments = [];
    mockState.nextAssignmentId = 1;
    mockState.vehicles = [{ id: 1, name: 'Hilux Branca', plate: 'ABC-1234', active: true }];
    mockState.auditLogs = [];
    mockState.uploadCalls = [];
    mockState.aiParseCalls = [];
    mockState.aiConfigured = true;
    mockState.aiParsedResponse = {
        description: 'Abastecimento Posto Central — 40 L',
        amount: 240.5,
        date: '2026-12-17',
        category: 'Combustível',
        paymentMethod: 'PIX',
        suggestedAccountId: 'acc-1',
        expenseDetail: 'Diesel',
        authCode: 'E2E123456789',
        notes: null
    };
    mockState.uploadResult = {
        url: 'https://storage.googleapis.com/bucket/comprovantes/2026-12/rec-mock.png',
        storagePath: 'comprovantes/2026-12/rec-mock.png'
    };
}

// PNG 1x1 válido (magic bytes 89 50 4E 47)
const VALID_PNG_BASE64 = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]).toString('base64');

test('middleware/museAuth: fail-closed, autenticação, escopos e restrição de métodos', () => {
    const prevHash = process.env.MUSE_API_KEY_HASH;
    const prevKey = process.env.MUSE_API_KEY;
    const prevScopes = process.env.MUSE_API_SCOPES;

    try {
        delete process.env.MUSE_API_KEY_HASH;
        delete process.env.MUSE_API_KEY;

        // 1. Sem env -> 503
        {
            const req = { headers: {}, query: {} };
            const res = makeRes();
            let called = false;
            authenticateMuse(req, res, () => { called = true; });
            assert.equal(called, false);
            assert.equal(res.statusCode, 503);
            assert.equal(res.headers['cache-control'], 'no-store');
        }

        const secret = 'af_muse_teste_super_secreto';
        process.env.MUSE_API_KEY_HASH = hashApiKey(secret);
        process.env.MUSE_API_SCOPES = 'agenda:read,finance:read';

        // 2. Sem header -> 401
        {
            const req = { headers: {}, query: {} };
            const res = makeRes();
            authenticateMuse(req, res, () => {});
            assert.equal(res.statusCode, 401);
        }

        // 3. Chave na URL -> 401
        {
            const req = { headers: { authorization: `Bearer ${secret}` }, query: { api_key: secret } };
            const res = makeRes();
            authenticateMuse(req, res, () => {});
            assert.equal(res.statusCode, 401);
        }

        // 4. Chave errada -> 401
        {
            const req = { headers: { authorization: 'Bearer errada' }, query: {} };
            const res = makeRes();
            authenticateMuse(req, res, () => {});
            assert.equal(res.statusCode, 401);
        }

        // 5. Authorization: Bearer válido + escopo
        {
            const req = { headers: { authorization: `Bearer ${secret}` }, query: {} };
            const res = makeRes();
            let ok = false;
            authenticateMuse(req, res, () => { ok = true; });
            assert.equal(ok, true);
            assert.equal(req.museScopes.has('agenda:read'), true);
            assert.equal(req.museScopes.has('finance:write'), false);

            const res403 = makeRes();
            let writeOk = false;
            requireMuseScope('finance:write')(req, res403, () => { writeOk = true; });
            assert.equal(writeOk, false);
            assert.equal(res403.statusCode, 403);
            assert.equal(req.museScopes.has('agenda:write'), false);
        }

        // 6. X-API-Key válido + finance:write
        {
            process.env.MUSE_API_SCOPES = 'agenda:read,finance:read,finance:write';
            const req = { headers: { 'x-api-key': secret }, query: {} };
            const res = makeRes();
            let ok = false;
            authenticateMuse(req, res, () => { ok = true; });
            assert.equal(ok, true);
            let writeOk = false;
            requireMuseScope('finance:write')(req, makeRes(), () => { writeOk = true; });
            assert.equal(writeOk, true);
        }

        // 7. restrictMuseMethods: GET ok, POST /financeiro/gastos ok, PATCH /financeiro/gastos/:id ok, demais 405
        {
            let nextCalled = false;
            restrictMuseMethods({ method: 'GET', path: '/agenda' }, makeRes(), () => { nextCalled = true; });
            assert.equal(nextCalled, true);

            nextCalled = false;
            restrictMuseMethods({ method: 'POST', path: '/agenda/equipe' }, makeRes(), () => { nextCalled = true; });
            assert.equal(nextCalled, true);

            nextCalled = false;
            restrictMuseMethods({ method: 'POST', path: '/financeiro/gastos' }, makeRes(), () => { nextCalled = true; });
            assert.equal(nextCalled, true);

            nextCalled = false;
            restrictMuseMethods({ method: 'POST', path: '/financeiro/pagamentos-monitores' }, makeRes(), () => { nextCalled = true; });
            assert.equal(nextCalled, true);

            nextCalled = false;
            restrictMuseMethods({ method: 'POST', path: '/financeiro/folha-ponto' }, makeRes(), () => { nextCalled = true; });
            assert.equal(nextCalled, true);

            nextCalled = false;
            restrictMuseMethods({ method: 'POST', path: '/financeiro/recebimentos-eventos' }, makeRes(), () => { nextCalled = true; });
            assert.equal(nextCalled, true);

            const resDeleteRecebimentos = makeRes();
            restrictMuseMethods({ method: 'DELETE', path: '/financeiro/recebimentos-eventos' }, resDeleteRecebimentos, () => {});
            assert.equal(resDeleteRecebimentos.statusCode, 405);

            const resDeleteFolha = makeRes();
            restrictMuseMethods({ method: 'DELETE', path: '/financeiro/folha-ponto' }, resDeleteFolha, () => {});
            assert.equal(resDeleteFolha.statusCode, 405);

            const resDeleteMonitor = makeRes();
            restrictMuseMethods({ method: 'DELETE', path: '/financeiro/pagamentos-monitores' }, resDeleteMonitor, () => {});
            assert.equal(resDeleteMonitor.statusCode, 405);

            const resPostAgenda = makeRes();
            restrictMuseMethods({ method: 'POST', path: '/agenda' }, resPostAgenda, () => {});
            assert.equal(resPostAgenda.statusCode, 405);

            const resDelete = makeRes();
            restrictMuseMethods({ method: 'DELETE', path: '/financeiro/gastos' }, resDelete, () => {});
            assert.equal(resDelete.statusCode, 405);

            nextCalled = false;
            restrictMuseMethods({ method: 'PATCH', path: '/financeiro/gastos/muse_123' }, makeRes(), () => { nextCalled = true; });
            assert.equal(nextCalled, true);

            const resPatchSemId = makeRes();
            restrictMuseMethods({ method: 'PATCH', path: '/financeiro/gastos' }, resPatchSemId, () => {});
            assert.equal(resPatchSemId.statusCode, 405);

            const resPatchAgenda = makeRes();
            restrictMuseMethods({ method: 'PATCH', path: '/agenda/123' }, resPatchAgenda, () => {});
            assert.equal(resPatchAgenda.statusCode, 405);

            const resPutGasto = makeRes();
            restrictMuseMethods({ method: 'PUT', path: '/financeiro/gastos/muse_123' }, resPutGasto, () => {});
            assert.equal(resPutGasto.statusCode, 405);

            const resDeleteGasto = makeRes();
            restrictMuseMethods({ method: 'DELETE', path: '/financeiro/gastos/muse_123' }, resDeleteGasto, () => {});
            assert.equal(resDeleteGasto.statusCode, 405);
        }
    } finally {
        if (prevHash === undefined) delete process.env.MUSE_API_KEY_HASH;
        else process.env.MUSE_API_KEY_HASH = prevHash;
        if (prevKey === undefined) delete process.env.MUSE_API_KEY;
        else process.env.MUSE_API_KEY = prevKey;
        if (prevScopes === undefined) delete process.env.MUSE_API_SCOPES;
        else process.env.MUSE_API_SCOPES = prevScopes;
    }
});

test('MuseService.formatMuseEvent: whitelist estrita sem vazar campos sensíveis', () => {
    const rawEvent = {
        id: 1700001,
        code: 1042,
        eventType: 'event',
        status: 'cadastro_completo',
        municipalityStatus: null,
        date: '2026-12-20',
        endDate: null,
        excludedDates: null,
        departureAt: '2026-12-20T12:00',
        availableAt: '2026-12-20T20:00',
        startTime: '14:00',
        endTime: '18:00',
        timeSlots: null,
        contractedHours: 4,
        clientName: 'Maria Silva',
        clientType: 'PF',
        clientPhone: '(62) 99999-1111',
        clientPhoneBackup: '(62) 98888-2222',
        clientCpf: '123.456.789-00',
        clientRg: '9988776',
        clientDob: '1990-05-10',
        clientSocial: '@mariasilva',
        cnpj: '11.222.333/0001-44',
        repCpf: '000.111.222-33',
        repName: 'João Rep',
        repPhone: '(62) 97777-3333',
        clientAddress: 'Rua das Flores, 123',
        complemento: 'Quadra 4',
        referencia: 'Perto da praça',
        bairro: 'Centro',
        cidade: 'Goiânia',
        uf: 'GO',
        cep: '74000-000',
        pixKey: 'chave-pix-secreta',
        contractFileUrl: 'https://storage.googleapis.com/contrato.pdf',
        contractFileName: 'contrato.pdf',
        contractPaymentTerms: '50% na assinatura',
        signedIp: '177.1.2.3',
        signedUserAgent: 'Mozilla/5.0',
        isBirthday: true,
        birthdayPersonName: 'Lucas',
        birthdayPersonDob: '2020-12-20',
        price: 1500,
        subtotal: 1400,
        deliveryFee: 100,
        discountValue: 0,
        discountType: null,
        signalAmount: 500,
        signalReceived: true,
        paymentStatus: 'Parcial',
        isTicketSale: false,
        estimatedValue: null,
        ticketNetTotal: null,
        eventObservations: 'Montar na área coberta',
        clientChangeNote: null,
        monitor: 'Carlos',
        items: [{ toyId: 10, quantity: 1, toy: { id: 10, name: 'Tobogã' } }],
        externalRentals: [],
        assignments: [{ monitorId: 'm1', papel: 'monitor', dia: null, horaChegadaGalpao: '11:30', monitor: { id: 'm1', nome: 'Ana Paula' } }],
        route: { id: 5, baseCity: 'Aparecida de Goiânia-GO', departureAt: '2026-12-20T12:00', availableAt: '2026-12-20T20:00', vehicles: [{ vehicleName: 'Hilux', vehiclePlate: 'ABC-1234', hasTrailer: true }] }
    };

    const dto = MuseService.formatMuseEvent(rawEvent);
    const serialized = JSON.stringify(dto);

    // Campos autorizados presentes
    assert.equal(dto.codigo, '#1042');
    assert.equal(dto.cliente.nome, 'Maria Silva');
    assert.equal(dto.cliente.telefone, '(62) 99999-1111');
    assert.equal(dto.local.endereco, 'Rua das Flores, 123');
    assert.equal(dto.financeiro.valorTotal, 1500);
    assert.equal(dto.equipe.monitoresEscalados[0].nome, 'Ana Paula');

    // Nenhum campo sensível vaza
    for (const forbidden of ['123.456.789-00', '9988776', '1990-05-10', '@mariasilva', '11.222.333/0001-44', '000.111.222-33', 'chave-pix-secreta', 'contrato.pdf', '50% na assinatura', '177.1.2.3', 'Mozilla/5.0', '2020-12-20']) {
        assert.equal(serialized.includes(forbidden), false, `Dado sensível vazou no DTO: ${forbidden}`);
    }
});

test('MuseService.listAgenda: valida janela > 90 dias e detecta semEquipe e conflitosMonitor', async () => {
    resetMocks();

    await assert.rejects(
        () => MuseService.listAgenda({ inicio: '2026-01-01', fim: '2026-06-01' }),
        err => err.status === 400
    );

    mockState.toys = [{ id: 1, name: 'Cama Elástica', quantity: 2 }];
    mockState.events = [
        {
            id: 1, code: 100, eventType: 'event', status: 'cadastro_completo', paymentStatus: 'Pago',
            date: '2026-12-20', endDate: null, startTime: '14:00', endTime: '18:00',
            clientName: 'Evento A', items: [{ toyId: 1, quantity: 1, toy: { id: 1, name: 'Cama Elástica' } }],
            assignments: [{ monitorId: 'mon-1', papel: 'monitor', dia: null, horaChegadaGalpao: '13:00', monitor: { id: 'mon-1', nome: 'Lucas' } }],
            externalRentals: [], route: null, monitor: null
        },
        {
            id: 2, code: 101, eventType: 'event', status: 'pendente_cadastro', paymentStatus: 'Pendente',
            date: '2026-12-20', endDate: null, startTime: '15:00', endTime: '19:00',
            clientName: 'Evento B', items: [{ toyId: 1, quantity: 1, toy: { id: 1, name: 'Cama Elástica' } }],
            assignments: [{ monitorId: 'mon-1', papel: 'monitor', dia: null, horaChegadaGalpao: '14:00', monitor: { id: 'mon-1', nome: 'Lucas' } }],
            externalRentals: [], route: null, monitor: null
        },
        {
            id: 3, code: 102, eventType: 'event', status: 'cadastro_completo', paymentStatus: 'Pago',
            date: '2026-12-21', endDate: null, startTime: '10:00', endTime: '14:00',
            clientName: 'Evento Sem Equipe', items: [], assignments: [], externalRentals: [], route: null, monitor: ''
        }
    ];

    const res = await MuseService.listAgenda({ inicio: '2026-12-20', fim: '2026-12-22' });
    assert.equal(res.total, 3);
    assert.equal(res.alertas.semEquipe.length, 1);
    assert.equal(res.alertas.semEquipe[0].eventoId, 3);
    assert.equal(res.alertas.conflitosMonitor.length, 1);
    assert.equal(res.alertas.conflitosMonitor[0].monitorNome, 'Lucas');
});

test('MuseService leitura financeira: resumo multi-dia, lançamentos, contas fixas, monitores e opções sanitizadas', async () => {
    resetMocks();

    // Evento multi-dia cruzando Nov/Dez (2 dias iguais: 30/11 e 01/12) -> metade em Dezembro (R$ 500)
    mockState.events = [
        {
            id: 50, date: '2026-11-30', endDate: '2026-12-01', excludedDates: null, dateOverrides: null,
            revenueMode: 'perDay', isTicketSale: false, price: 1000, paymentStatus: 'Pago', status: 'cadastro_completo',
            items: [{ toyId: 1, quantity: 1, price: 500 }],
            externalRentals: [{ cost: 100 }]
        }
    ];
    mockState.transactions = [
        { id: 't1', type: 'EXPENSE', date: '2026-12-05', description: 'Aluguel Galpão [Conta Fixa]', amount: 1200, category: 'Aluguel', paymentMethod: 'PIX', accountId: 'acc-1', account: { name: 'Conta Principal', bank: 'Inter' }, receiptUrl: 'https://secret-url', receiptAuthCode: 'AUTH-1' },
        { id: 't2', type: 'REVENUE', date: '2026-12-06', description: 'Entrada Avulsa', amount: 200, category: 'Outros', paymentMethod: 'PIX', accountId: null, account: null }
    ];
    mockState.fixedExpenses = [
        { id: 'fe-1', description: 'Aluguel Galpão', amount: 1200, dueDay: 5, category: 'Aluguel', recurrenceType: 'permanente', attachments: '["secret"]' },
        { id: 'fe-2', description: 'Internet', amount: 150, dueDay: 15, category: 'Internet', recurrenceType: 'permanente', attachments: null }
    ];
    mockState.monitorPayments = [
        { id: 'pm-1', data: '2026-12-01', nome: 'Ana', tipo: 'diaria', valorBase: 100, adicional: 0, horasExtras: 0, pagamento: 100, statusPagamento: 'Executado', foiMotorista: false, receiptUrl: 'https://secret-mon', receiptAuthCode: 'MON-1' },
        { id: 'pm-2', data: '2026-12-10', nome: 'Bruno', tipo: 'diaria', valorBase: 120, adicional: 20, horasExtras: 0, pagamento: 140, statusPagamento: 'Pendente', foiMotorista: true }
    ];
    mockState.employees = [{ id: 'emp-1', nome: 'Carla', salarioFixo: 1500, va: 200, vt: 100 }];
    mockState.commissionScales = [{ id: 'c1', ateValor: 10000, percentual: 0.05 }];

    const summary = await MuseService.getFinanceSummary({ mes: 12, ano: 2026 });
    assert.equal(summary.receitas.eventos, 500);
    assert.equal(summary.receitas.receitasManuais, 200);
    assert.equal(summary.receitas.total, 700);
    assert.equal(summary.despesasRealizadas.transacoes, 1200);
    assert.equal(summary.despesasRealizadas.monitoresPagos, 100);
    assert.equal(summary.despesasRealizadas.locacoesExternas, 50);
    assert.equal(summary.pendentes.monitores, 140);
    assert.equal(summary.pendentes.contasFixas, 150);
    // Salário: 1500 + 200 + 100 + (700 * 0.05 = 35) = 1835
    assert.equal(summary.pendentes.salarios, 1835);

    const txList = await MuseService.listFinanceTransactions({ inicio: '2026-12-01', fim: '2026-12-31' });
    assert.equal(JSON.stringify(txList).includes('https://secret-url'), false);
    assert.equal(JSON.stringify(txList).includes('AUTH-1'), false);

    const fixedList = await MuseService.listFixedExpenses({ mes: 12, ano: 2026 });
    assert.equal(fixedList.totalPendentesNoMes, 150);
    assert.equal(JSON.stringify(fixedList).includes('attachments'), false);

    const monList = await MuseService.listMonitorPayments({ inicio: '2026-12-01', fim: '2026-12-31' });
    assert.equal(JSON.stringify(monList).includes('https://secret-mon'), false);

    const opts = await MuseService.getFinanceOptions();
    assert.equal(opts.contas[0].nome, 'Conta Principal');
    assert.equal(JSON.stringify(opts).includes('99999-1'), false);
    assert.equal(JSON.stringify(opts).includes('agency'), false);
    // Monitores: só id/nome/status, sem desqualificados e sem dados pessoais
    assert.deepEqual(opts.monitores.map(m => m.nome), ['Lucas', 'Ana Paula']);
    assert.equal(JSON.stringify(opts).includes('111.222.333-44'), false);
    assert.equal(JSON.stringify(opts).includes('90000-0000'), false);
});

test('MuseService.createExpenseFromMuse: comprovante + IA, manual, anti-duplicidade 409, idempotência e validações', async () => {
    resetMocks();

    // 1. Lançamento com comprovante base64 + descrição, extraindo valor via IA
    const res1 = await MuseService.createExpenseFromMuse({
        payload: {
            descricao: 'Diesel Hilux viagem Anápolis',
            comprovanteBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
            contaNome: 'Conta Principal'
        }
    });
    assert.equal(res1.jaExistia, false);
    assert.equal(res1.comprovanteAnexado, true);
    assert.equal(res1.extraidoPorIA, true);
    assert.equal(res1.lancamento.valor, 240.5);
    assert.equal(res1.lancamento.descricao, 'Diesel Hilux viagem Anápolis');
    assert.equal(res1.lancamento.tipo, 'EXPENSE');
    assert.equal(res1.lancamento.categoria, 'Combustível');
    assert.equal(mockState.uploadCalls.length, 1);
    assert.equal(mockState.auditLogs.length, 1);
    assert.equal(mockState.transactions[0].createdBy, 'Muse (API)');

    // 2. Anti-duplicidade 409 por mesmo código de autenticação (sem fazer novo upload!)
    await assert.rejects(
        () => MuseService.createExpenseFromMuse({
            payload: {
                descricao: 'Mesmo comprovante reenviado',
                comprovanteBase64: VALID_PNG_BASE64
            }
        }),
        err => err.status === 409 && err.duplicado?.nivel === 'exato'
    );
    assert.equal(mockState.uploadCalls.length, 1);

    // 3. Anti-duplicidade 409 por valor + data próxima e desbloqueio com forcarDuplicado: true
    await assert.rejects(
        () => MuseService.createExpenseFromMuse({
            payload: {
                descricao: 'Outro gasto mesmo valor',
                valor: 240.5,
                data: '2026-12-17'
            }
        }),
        err => err.status === 409 && err.duplicado?.nivel === 'possivel'
    );

    const resForced = await MuseService.createExpenseFromMuse({
        payload: {
            descricao: 'Segundo abastecimento no mesmo dia',
            valor: 240.5,
            data: '2026-12-17',
            categoria: 'combustivel',
            forcarDuplicado: true
        }
    });
    assert.equal(resForced.lancamento.categoria, 'Combustível');
    assert.equal(resForced.comprovanteAnexado, false);

    // 4. Lançamento manual com comprovante (não chama IA porque valor foi informado)
    const aiCallsBefore = mockState.aiParseCalls.length;
    const resManual = await MuseService.createExpenseFromMuse({
        file: {
            buffer: Buffer.from(VALID_PNG_BASE64, 'base64'),
            mimetype: 'image/png',
            originalname: 'lanche.png'
        },
        payload: {
            descricao: 'Lanche equipe',
            valor: '45,90',
            data: '2026-12-18',
            categoria: 'Alimentação',
            chaveIdempotencia: 'muse-idem-001'
        }
    });
    assert.equal(mockState.aiParseCalls.length, aiCallsBefore);
    assert.equal(resManual.extraidoPorIA, false);
    assert.equal(resManual.lancamento.valor, 45.9);

    // 5. Idempotência: reenviar com a mesma chave retorna jaExistia: true sem criar duplicado
    const countBeforeIdem = mockState.transactions.length;
    const resIdem = await MuseService.createExpenseFromMuse({
        payload: {
            descricao: 'Lanche equipe',
            valor: 45.9,
            data: '2026-12-18',
            chaveIdempotencia: 'muse-idem-001'
        }
    });
    assert.equal(resIdem.jaExistia, true);
    assert.equal(mockState.transactions.length, countBeforeIdem);

    // 6. Validações 400
    await assert.rejects(
        () => MuseService.createExpenseFromMuse({ payload: { descricao: 'Teste', valor: -10 } }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.createExpenseFromMuse({ payload: { descricao: '', valor: 10 } }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.createExpenseFromMuse({
            file: { buffer: Buffer.from('texto-nao-suportado'), mimetype: 'text/plain', originalname: 'virus.txt' },
            payload: { descricao: 'Arquivo inválido', valor: 10 }
        }),
        err => err.status === 400
    );
});

test('MuseService.updateExpenseFromMuse: edita descrição, validações, 404, receita e anti-duplicidade', async () => {
    resetMocks();
    mockState.transactions = [
        { id: 'muse_1', type: 'EXPENSE', date: '2026-12-18', description: 'Almoço / 4 marmitex — Stefany Cristina Alves', amount: 88, category: 'Alimentação', paymentMethod: 'PIX', expenseDetail: 'Marmitex', accountId: 'acc-1', account: { name: 'Conta Principal', bank: 'Inter' }, receiptUrl: 'https://storage/rec.png', receiptAuthCode: 'E2E999' },
        { id: 'muse_2', type: 'EXPENSE', date: '2026-12-18', description: 'Outro gasto', amount: 50, category: 'Outros', paymentMethod: 'PIX', accountId: null, account: null },
        { id: 'rev_1', type: 'REVENUE', date: '2026-12-18', description: 'Receita avulsa', amount: 500, category: 'Outros', paymentMethod: 'PIX', accountId: null, account: null }
    ];

    // 1. Edição simples de descrição (não dispara anti-duplicidade contra si mesmo)
    const res = await MuseService.updateExpenseFromMuse({
        id: 'muse_1',
        payload: { descricao: 'Almoço / 4 marmitex — Restaurante Tabajara' }
    });
    assert.equal(res.atualizado, true);
    assert.equal(res.lancamento.descricao, 'Almoço / 4 marmitex — Restaurante Tabajara');
    assert.equal(res.lancamento.valor, 88);
    assert.equal(res.lancamento.tipo, 'EXPENSE');
    assert.equal(mockState.transactions[0].updatedBy, 'Muse (API)');
    assert.equal(mockState.transactions[0].receiptAuthCode, 'E2E999');
    assert.equal(mockState.auditLogs.length, 1);
    assert.equal(mockState.auditLogs[0].action, 'UPDATE');

    // 2. 404 para id inexistente
    await assert.rejects(
        () => MuseService.updateExpenseFromMuse({ id: 'nao-existe', payload: { descricao: 'X' } }),
        err => err.status === 404
    );

    // 3. Receita não pode ser editada; tipo não pode virar receita
    await assert.rejects(
        () => MuseService.updateExpenseFromMuse({ id: 'rev_1', payload: { descricao: 'X' } }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.updateExpenseFromMuse({ id: 'muse_1', payload: { tipo: 'REVENUE', descricao: 'X' } }),
        err => err.status === 400
    );

    // 4. Validações: sem campo editável, valor inválido, data inválida, conta inexistente
    await assert.rejects(
        () => MuseService.updateExpenseFromMuse({ id: 'muse_1', payload: {} }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.updateExpenseFromMuse({ id: 'muse_1', payload: { valor: -5 } }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.updateExpenseFromMuse({ id: 'muse_1', payload: { data: '18/12/2026' } }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.updateExpenseFromMuse({ id: 'muse_1', payload: { contaId: 'acc-inexistente' } }),
        err => err.status === 400
    );

    // 5. Mudar valor para o de outro gasto próximo -> 409; com forcarDuplicado passa
    await assert.rejects(
        () => MuseService.updateExpenseFromMuse({ id: 'muse_1', payload: { valor: 50 } }),
        err => err.status === 409 && err.duplicado?.existente?.id === 'muse_2'
    );
    const resForced = await MuseService.updateExpenseFromMuse({
        id: 'muse_1',
        payload: { valor: 50, forcarDuplicado: true }
    });
    assert.equal(resForced.lancamento.valor, 50);
});

test('MuseService.createMonitorPaymentFromMuse: diária com componentes, evento por código, duplicidade e validações', async () => {
    resetMocks();
    mockState.events = [
        { id: 98765, code: 1215, date: '2026-12-24', eventType: 'event', status: 'cadastro_completo', items: [], assignments: [] }
    ];

    // 1. Diária de monitor cadastrado vinculada ao evento pelo código #1215,
    //    total = 150 base + 20 adicional + 30 extras + 1 indicação (R$ 20) = 220
    const res = await MuseService.createMonitorPaymentFromMuse({
        payload: {
            monitorId: 'mon-1',
            eventoCodigo: '#1215',
            valorBase: 150,
            adicional: 20,
            horasExtras: 30,
            indicacoes: 1,
            foiMotorista: true,
            numEventos: 1,
            horaEntrada: '15:00',
            horaSaida: '21:00',
            contaNome: 'Conta Principal',
            formaPagamento: 'PIX',
            codigoAutenticacao: 'E2EMONITOR1',
            comprovanteBase64: VALID_PNG_BASE64
        }
    });
    assert.equal(res.jaExistia, false);
    assert.equal(res.comprovanteAnexado, true);
    assert.equal(res.pagamento.monitorNome, 'Lucas');
    assert.equal(res.pagamento.monitorId, 'mon-1');
    assert.equal(res.pagamento.eventoId, '98765');
    assert.equal(res.pagamento.data, '2026-12-24'); // herdou a data do evento
    assert.equal(res.pagamento.total, 220);
    assert.equal(res.pagamento.statusPagamento, 'Executado');
    assert.ok(res.pagamento.dataPagamento);
    assert.match(res.pagamento.observacoes, /Conta: Conta Principal/);
    assert.match(res.pagamento.observacoes, /Forma: PIX/);
    assert.equal(mockState.auditLogs.length, 1);
    assert.equal(mockState.auditLogs[0].entityType, 'PagamentoMonitor');
    assert.equal(mockState.auditLogs[0].action, 'CREATE');

    // 2. Mesmo código de autenticação -> 409 exato, sem novo upload
    const uploadsBefore = mockState.uploadCalls.length;
    await assert.rejects(
        () => MuseService.createMonitorPaymentFromMuse({
            payload: { nome: 'Lucas', valor: 220, data: '2026-12-24', codigoAutenticacao: 'E2EMONITOR1', comprovanteBase64: VALID_PNG_BASE64 }
        }),
        err => err.status === 409 && err.duplicado?.nivel === 'exato' && err.duplicado?.destino === 'monitor'
    );
    assert.equal(mockState.uploadCalls.length, uploadsBefore);

    // 3. Mesmo monitor + data + total (sem código) -> 409 possível; forcarDuplicado libera
    await assert.rejects(
        () => MuseService.createMonitorPaymentFromMuse({
            payload: { nome: 'lucas', valor: 220, data: '2026-12-24' }
        }),
        err => err.status === 409 && err.duplicado?.nivel === 'possivel'
    );
    const resForced = await MuseService.createMonitorPaymentFromMuse({
        payload: { nome: 'Lucas', valor: 220, data: '2026-12-24', tipo: 'diverso', descricao: 'Bônus combinado', forcarDuplicado: true }
    });
    assert.equal(resForced.pagamento.tipo, 'diverso');
    assert.equal(resForced.pagamento.valorBase, 220);

    // 4. Pagamento avulso pendente só com valor total
    const resAvulso = await MuseService.createMonitorPaymentFromMuse({
        payload: { nome: 'Monitor Avulso', valor: '180,00', data: '2026-12-20', statusPagamento: 'Pendente' }
    });
    assert.equal(resAvulso.pagamento.monitorId, null);
    assert.equal(resAvulso.pagamento.total, 180);
    assert.equal(resAvulso.pagamento.dataPagamento, null);

    // 5. Idempotência
    const resIdem1 = await MuseService.createMonitorPaymentFromMuse({
        payload: { nome: 'Ana Paula', valor: 100, data: '2026-12-21', chaveIdempotencia: 'mon-idem-1' }
    });
    const countBefore = mockState.monitorPayments.length;
    const resIdem2 = await MuseService.createMonitorPaymentFromMuse({
        payload: { nome: 'Ana Paula', valor: 100, data: '2026-12-21', chaveIdempotencia: 'mon-idem-1' }
    });
    assert.equal(resIdem1.jaExistia, false);
    assert.equal(resIdem2.jaExistia, true);
    assert.equal(mockState.monitorPayments.length, countBefore);

    // 6. Validações 400
    await assert.rejects(
        () => MuseService.createMonitorPaymentFromMuse({ payload: { valor: 100 } }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.createMonitorPaymentFromMuse({ payload: { nome: 'Lucas' } }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.createMonitorPaymentFromMuse({ payload: { monitorId: 'mon-x', valor: 100 } }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.createMonitorPaymentFromMuse({ payload: { nome: 'Lucas', valor: 100, eventoCodigo: 9999 } }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.createMonitorPaymentFromMuse({ payload: { nome: 'Lucas', valorBase: 100, valor: 999 } }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.createMonitorPaymentFromMuse({ payload: { nome: 'Lucas', valor: 100, tipo: 'diverso' } }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.createMonitorPaymentFromMuse({ payload: { nome: 'Lucas', valor: 100, statusPagamento: 'Pago' } }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.createMonitorPaymentFromMuse({ payload: { nome: 'Lucas', valor: 100, horaEntrada: '25:00' } }),
        err => err.status === 400
    );
});

test('MuseService gastos com evento: criar por código, editar atribuição e remover', async () => {
    resetMocks();
    mockState.events = [
        { id: 98765, code: 1215, date: '2026-12-24', eventType: 'event', status: 'cadastro_completo', items: [], assignments: [] },
        { id: 98766, code: 1216, date: '2026-12-19', eventType: 'event', status: 'cadastro_completo', items: [], assignments: [] }
    ];

    // Criação já atribuída ao evento pelo código amigável
    const created = await MuseService.createExpenseFromMuse({
        payload: { descricao: 'Diesel evento Natal', valor: 300, data: '2026-12-24', categoria: 'Combustível', eventoCodigo: '#1215' }
    });
    assert.equal(created.lancamento.eventoId, 98765);

    // Código inexistente -> 400
    await assert.rejects(
        () => MuseService.createExpenseFromMuse({
            payload: { descricao: 'X', valor: 10, data: '2026-12-24', eventoCodigo: 9999 }
        }),
        err => err.status === 400
    );

    // Edição troca a atribuição para outro evento (por id interno)
    const moved = await MuseService.updateExpenseFromMuse({
        id: created.lancamento.id,
        payload: { eventoId: 98766 }
    });
    assert.equal(moved.lancamento.eventoId, 98766);

    // Edição por código e remoção com null
    const byCode = await MuseService.updateExpenseFromMuse({
        id: created.lancamento.id,
        payload: { eventoCodigo: 1215 }
    });
    assert.equal(byCode.lancamento.eventoId, 98765);

    const cleared = await MuseService.updateExpenseFromMuse({
        id: created.lancamento.id,
        payload: { eventoId: null }
    });
    assert.equal(cleared.lancamento.eventoId, null);

    // Evento inexistente na edição -> 400
    await assert.rejects(
        () => MuseService.updateExpenseFromMuse({ id: created.lancamento.id, payload: { eventoId: 123 } }),
        err => err.status === 400
    );
});


test('MuseService folha de ponto: lote, cálculo, idempotência, conflito e leitura', async () => {
    resetMocks();

    // 1. Lote estilo Samuel: valorHoras explícito + adicional; padrão Pendente
    const lote = {
        monitorNome: 'Samuel Souza De Araujo',
        statusPagamento: 'Pendente',
        itens: [
            { data: '2026-12-16', horasTrabalhadas: '7h59', valorHoras: 115.31 },
            { data: '2026-12-17', horasTrabalhadas: '10h02', valorHoras: 144.93, adicional: 20 }
        ]
    };
    const res = await MuseService.createFolhaPontoFromMuse({ payload: lote });
    assert.equal(res.criados, 2);
    assert.equal(res.erros, 0);
    assert.equal(res.totalLancado, 280.24);
    assert.equal(res.resultados[0].lancamento.minutosTrabalhados, 479);
    assert.equal(res.resultados[0].lancamento.horasTrabalhadas, '7h59');
    assert.equal(res.resultados[0].lancamento.total, 115.31);
    assert.equal(res.resultados[1].lancamento.minutosTrabalhados, 602);
    assert.equal(res.resultados[1].lancamento.adicional, 20);
    assert.equal(res.resultados[1].lancamento.total, 164.93);
    assert.equal(res.resultados[1].lancamento.statusPagamento, 'Pendente');
    assert.equal(res.resultados[1].lancamento.dataPagamento, null);
    assert.equal(mockState.monitorPayments.length, 2);
    assert.equal(mockState.monitorPayments[0].descricao, 'Folha de ponto diarista');
    assert.equal(mockState.monitorPayments[0].tipo, 'diaria');
    assert.match(mockState.monitorPayments[0].observacoes, /\[folha-ponto\] minutos=479/);
    assert.equal(mockState.auditLogs.length, 2);
    assert.equal(mockState.auditLogs[0].snapshot.source, 'muse-api-folha-ponto');

    // 2. Reenvio idêntico: idempotente, sem duplicar
    const res2 = await MuseService.createFolhaPontoFromMuse({ payload: lote });
    assert.equal(res2.criados, 0);
    assert.equal(res2.jaExistiam, 2);
    assert.equal(mockState.monitorPayments.length, 2);

    // 3. Mesmo monitor+data com valor diferente: conflito, sem sobrescrever;
    //    item inválido no mesmo lote vira erro sem derrubar o item válido
    const res3 = await MuseService.createFolhaPontoFromMuse({
        payload: {
            monitorNome: 'Samuel Souza De Araujo',
            itens: [
                { data: '2026-12-16', horasTrabalhadas: '7h59', valorHoras: 999 },
                { data: '2026-12-18', horasTrabalhadas: '8h00', valorHora: 14.444444, total: 999 },
                { data: '2026-12-19', minutosTrabalhados: 480, valorHora: 15, statusPagamento: 'Executado', dataPagamento: '2026-12-21', contaNome: 'Conta Principal', formaPagamento: 'PIX' }
            ]
        }
    });
    assert.equal(res3.conflitos, 1);
    assert.equal(res3.erros, 1);
    assert.equal(res3.criados, 1);
    assert.equal(mockState.monitorPayments.find(p => p.data === '2026-12-16').pagamento, 115.31);
    const calculado = res3.resultados[2].lancamento;
    assert.equal(calculado.valorHoras, 120); // 480min x R$ 15/h
    assert.equal(calculado.valorHora, 15);
    assert.equal(calculado.statusPagamento, 'Executado');
    assert.match(calculado.observacoes, /Conta: Conta Principal/);

    // 4. Leitura por período/monitor/status com totais
    const lista = await MuseService.listFolhaPonto({
        inicio: '2026-12-16', fim: '2026-12-19', monitorNome: 'samuel'
    });
    assert.equal(lista.totalRegistros, 3);
    assert.equal(lista.totalMinutos, 479 + 602 + 480);
    assert.equal(lista.totalPendente, 280.24);
    assert.equal(lista.totalPago, 120);
    const pendentes = await MuseService.listFolhaPonto({
        inicio: '2026-12-16', fim: '2026-12-19', status: 'Pendente'
    });
    assert.equal(pendentes.totalRegistros, 2);

    // 5. Validações de lote
    await assert.rejects(
        () => MuseService.createFolhaPontoFromMuse({ payload: {} }),
        err => err.status === 400
    );
    await assert.rejects(
        () => MuseService.createFolhaPontoFromMuse({ payload: { itens: [] } }),
        err => err.status === 400
    );
    const semHoras = await MuseService.createFolhaPontoFromMuse({
        payload: { monitorNome: 'X', itens: [{ data: '2026-12-20', valorHoras: 100 }] }
    });
    assert.equal(semHoras.erros, 1);
    assert.equal(semHoras.criados, 0);
});


test('MuseService folha de ponto: comprovante consolidado anexado a todos os dias', async () => {
    resetMocks();
    const res = await MuseService.createFolhaPontoFromMuse({
        payload: {
            monitorNome: 'Samuel Souza De Araujo',
            statusPagamento: 'Executado',
            dataPagamento: '2026-12-21',
            contaNome: 'Conta Principal',
            formaPagamento: 'PIX',
            codigoAutenticacao: 'E2ECONSOLIDADO1',
            comprovanteBase64: VALID_PNG_BASE64,
            itens: [
                { data: '2026-12-16', horasTrabalhadas: '7h59', valorHoras: 115.31 },
                { data: '2026-12-17', horasTrabalhadas: '10h02', valorHoras: 144.93, adicional: 20 }
            ]
        }
    });
    assert.equal(res.criados, 2);
    assert.equal(res.totalLancado, 280.24);
    assert.equal(mockState.uploadCalls.length, 1); // upload único do Pix consolidado
    assert.equal(mockState.monitorPayments.length, 2);
    for (const p of mockState.monitorPayments) {
        assert.ok(p.receiptUrl);
        assert.equal(p.receiptAuthCode, 'E2ECONSOLIDADO1');
        assert.equal(p.statusPagamento, 'Executado');
        assert.equal(p.dataPagamento, '2026-12-21');
    }
    assert.ok(res.resultados.every(r => r.lancamento.temComprovante));

    // Reenvio do mesmo lote consolidado: idempotente, sem novo upload nem duplicidade pelo código
    const res2 = await MuseService.createFolhaPontoFromMuse({
        payload: {
            monitorNome: 'Samuel Souza De Araujo',
            statusPagamento: 'Executado',
            dataPagamento: '2026-12-21',
            codigoAutenticacao: 'E2ECONSOLIDADO1',
            comprovanteBase64: VALID_PNG_BASE64,
            itens: [
                { data: '2026-12-16', horasTrabalhadas: '7h59', valorHoras: 115.31 },
                { data: '2026-12-17', horasTrabalhadas: '10h02', valorHoras: 144.93, adicional: 20 }
            ]
        }
    });
    assert.equal(res2.jaExistiam, 2);
    assert.equal(mockState.monitorPayments.length, 2);
    assert.equal(mockState.uploadCalls.length, 1);
});

test('MuseService recebimentos por evento: recebido, pendente, status derivado, duplicidade e consulta', async () => {
    resetMocks();
    mockState.events = [
        {
            id: 1796740494000, code: 1211, eventType: 'event', status: 'cadastro_completo',
            date: '2026-12-18', endDate: null, price: 1000, signalAmount: 300,
            signalReceived: false, paymentStatus: 'Aguardando Sinal', paymentDetails: 'recado interno'
        },
        {
            id: 1797451004337, code: 1216, eventType: 'event', status: 'cadastro_completo',
            date: '2026-12-19', endDate: null, price: 950, signalAmount: 285,
            signalReceived: true, paymentStatus: 'Aguardando Sinal', paymentDetails: null
        }
    ];

    const lote = {
        eventos: [
            {
                eventoCodigo: '#1211',
                parcelas: [
                    { status: 'recebido', tipoParcela: 'sinal', valor: 300, data: '2026-12-10', formaPagamento: 'PIX', contaNome: 'Conta Principal', codigoAutenticacao: 'E2E-REC-1', chaveIdempotencia: 'rec-1211-sinal' },
                    { status: 'pendente', valor: 700, previsao: '2027-01-15', formaPrevista: 'Boleto', chaveIdempotencia: 'rec-1211-restante' }
                ]
            },
            {
                eventoCodigo: 1216,
                parcelas: [
                    { status: 'recebido', valor: 950, data: '2026-12-19', formaPagamento: 'Dinheiro' }
                ]
            }
        ]
    };
    const criado = await MuseService.createEventRecebimentosFromMuse({ payload: lote });
    assert.equal(criado.parcelasCriadas, 3);
    const ev1211 = criado.eventos[0];
    assert.equal(ev1211.contratado, 1000);
    assert.equal(ev1211.recebido, 300);
    assert.equal(ev1211.pendente, 700);
    assert.equal(ev1211.saldoSemParcela, 0);
    assert.equal(ev1211.sinalRecebido, true);
    assert.equal(ev1211.statusPagamento, 'Sinal Recebido');
    assert.equal(mockState.events[0].signalReceived, true);
    assert.equal(mockState.events[0].paymentStatus, 'Sinal Recebido');
    assert.equal(mockState.events[0].paymentDetails, 'recado interno');
    const ev1216 = criado.eventos[1];
    assert.equal(ev1216.statusPagamento, 'Quitado');
    assert.equal(mockState.events[1].paymentStatus, 'Quitado');

    // Recebido virou Transaction REVENUE vinculada; pendente ficou fora dela.
    const revs = mockState.transactions.filter(t => t.type === 'REVENUE');
    assert.equal(revs.length, 2);
    assert.equal(revs[0].category, 'Recebimento de evento');
    assert.equal(revs[0].eventId, 1796740494000);
    assert.equal(mockState.eventReceivables.length, 1);
    assert.equal(mockState.eventReceivables[0].dueDate, '2027-01-15');
    assert.equal(mockState.eventReceivables[0].paymentMethod, 'Boleto');

    // Reenvio idêntico: idempotente, sem duplicar e sem estourar o contratado.
    const reenvio = await MuseService.createEventRecebimentosFromMuse({ payload: lote });
    assert.equal(reenvio.parcelasCriadas, 0);
    assert.equal(mockState.transactions.filter(t => t.type === 'REVENUE').length, 2);
    assert.equal(mockState.eventReceivables.length, 1);

    // Mesmo código de autenticação com outro valor: conflito, sem sobrescrever.
    const conflito = await MuseService.createEventRecebimentosFromMuse({
        payload: {
            eventoCodigo: '#1211',
            permitirAcimaContratado: true,
            parcelas: [
                { status: 'recebido', valor: 301, data: '2026-12-11', formaPagamento: 'PIX', codigoAutenticacao: 'E2E-REC-1' }
            ]
        }
    });
    assert.equal(conflito.eventos[0].resultados[0].status, 'conflito');
    assert.equal(mockState.transactions.filter(t => t.type === 'REVENUE').length, 2);

    // Acima do contratado sem flag: erro por evento, nada criado.
    const acima = await MuseService.createEventRecebimentosFromMuse({
        payload: {
            eventoCodigo: '#1211',
            parcelas: [
                { status: 'pendente', valor: 1, previsao: '2027-02-01', formaPrevista: 'PIX' }
            ]
        }
    });
    assert.equal(acima.eventos[0].status, 'erro');
    assert.match(acima.eventos[0].erro, /contratado/);
    assert.equal(mockState.eventReceivables.length, 1);

    // Validações: forma inválida, pendente sem previsão, evento inexistente.
    const invalido = await MuseService.createEventRecebimentosFromMuse({
        payload: {
            eventos: [
                { eventoCodigo: '#1211', parcelas: [{ status: 'recebido', valor: 10, formaPagamento: 'Cheque' }] },
                { eventoCodigo: '#1216', parcelas: [{ status: 'pendente', valor: 10 }] },
                { eventoCodigo: '#999999', parcelas: [{ status: 'pendente', valor: 10, previsao: '2027-01-01' }] }
            ]
        }
    });
    assert.deepEqual(invalido.eventos.map(e => e.status), ['erro', 'erro', 'erro']);

    // Consulta da semana: contratado/recebido/pendente e próxima previsão.
    const consulta = await MuseService.listEventRecebimentos({ inicio: '2026-12-14', fim: '2026-12-20' });
    assert.equal(consulta.totalEventos, 2);
    assert.equal(consulta.totais.contratado, 1950);
    assert.equal(consulta.totais.recebido, 1250);
    assert.equal(consulta.totais.pendente, 700);
    const c1211 = consulta.eventos.find(e => e.eventoCodigo === 1211);
    assert.equal(c1211.proximaPrevisao, '2027-01-15');
    assert.equal(c1211.formaPrevista, 'Boleto');
    assert.equal(c1211.parcelasRecebidas.length, 1);
    assert.equal(c1211.parcelasPendentes.length, 1);

    const porEvento = await MuseService.listEventRecebimentos({ eventoCodigo: '#1216' });
    assert.equal(porEvento.totalEventos, 1);
    assert.equal(porEvento.eventos[0].statusPagamento, 'Quitado');

    // Resumo mensal não duplica: preço do evento + receita manual avulsa,
    // sem somar de novo o recebimento vinculado.
    mockState.transactions.push({
        id: 'rev-avulsa', type: 'REVENUE', date: '2026-12-05', description: 'Entrada avulsa',
        amount: 200, category: 'Outros', paymentMethod: 'PIX', accountId: null, eventId: null
    });
    const resumo = await MuseService.getFinanceSummary({ mes: 12, ano: 2026 });
    assert.equal(resumo.receitas.eventos, 1950);
    assert.equal(resumo.receitas.receitasManuais, 200);
    assert.equal(resumo.receitas.recebimentosEventosRealizados, 1250);
    assert.equal(resumo.receitas.total, 2150);

    // Baixa automática: pagar a parcela pendente do #1211 baixa o EventReceivable
    // e quita o evento, sem estourar o contratado.
    const baixa = await MuseService.createEventRecebimentosFromMuse({
        payload: {
            eventoCodigo: '#1211',
            parcelas: [
                { status: 'recebido', valor: 700, data: '2027-01-15', formaPagamento: 'Boleto' }
            ]
        }
    });
    assert.equal(baixa.eventos[0].status, 'criado');
    assert.equal(baixa.eventos[0].recebido, 1000);
    assert.equal(baixa.eventos[0].pendente, 0);
    assert.equal(baixa.eventos[0].statusPagamento, 'Quitado');
    assert.equal(mockState.eventReceivables[0].status, 'Recebido');
    assert.equal(mockState.events[0].paymentStatus, 'Quitado');
});


test('MuseService.upsertEventAssignmentFromMuse: escala, idempotência, atualização de papel e validações', async () => {
    resetMocks();
    mockState.events = [
        { id: 1798051356770, code: 1217, date: '2026-12-25', clientName: 'Cliente Teste', assignments: [] }
    ];
    mockState.monitors.push({ id: 'mon-samuel', nome: 'Samuel Souza de Araujo', status: 'ativo' });
    // escala pré-existente de outra pessoa: não pode ser apagada/alterada
    mockState.eventAssignments = [
        { id: 99, eventId: 1798051356770, monitorId: 'mon-1', papel: 'monitor', dia: null, horaChegadaGalpao: null }
    ];
    mockState.nextAssignmentId = 100;

    // cria por código + nome exato, como motorista
    const created = await MuseService.upsertEventAssignmentFromMuse({
        payload: { eventoCodigo: '#1217', nome: 'Samuel Souza de Araujo', papel: 'motorista' }
    });
    assert.equal(created.jaExistia, false);
    assert.equal(created.atualizado, false);
    assert.equal(created.escala.eventoCodigo, '#1217');
    assert.equal(created.escala.monitorNome, 'Samuel Souza de Araujo');
    assert.equal(created.escala.papel, 'motorista');
    assert.equal(mockState.eventAssignments.length, 2);
    assert.equal(mockState.eventAssignments[0].papel, 'monitor');

    // repetir igual: idempotente, sem duplicar
    const again = await MuseService.upsertEventAssignmentFromMuse({
        payload: { eventoCodigo: 1217, monitorId: 'mon-samuel', papel: 'motorista' }
    });
    assert.equal(again.jaExistia, true);
    assert.equal(again.atualizado, false);
    assert.equal(mockState.eventAssignments.length, 2);

    // papel diferente: atualiza o mesmo registro
    const updated = await MuseService.upsertEventAssignmentFromMuse({
        payload: { eventoCodigo: '#1217', monitorId: 'mon-samuel', papel: 'monitor', horaChegadaGalpao: '10:30' }
    });
    assert.equal(updated.jaExistia, true);
    assert.equal(updated.atualizado, true);
    assert.equal(updated.escala.papel, 'monitor');
    assert.equal(updated.escala.horaChegadaGalpao, '10:30');
    assert.equal(mockState.eventAssignments.length, 2);

    // dia específico é outra escala (multi-dia)
    const byDay = await MuseService.upsertEventAssignmentFromMuse({
        payload: { eventoCodigo: '#1217', monitorId: 'mon-samuel', papel: 'motorista', dia: '2026-12-25' }
    });
    assert.equal(byDay.jaExistia, false);
    assert.equal(mockState.eventAssignments.length, 3);

    // validações
    await assert.rejects(
        () => MuseService.upsertEventAssignmentFromMuse({ payload: { nome: 'Samuel Souza de Araujo' } }),
        /Informe o evento/
    );
    await assert.rejects(
        () => MuseService.upsertEventAssignmentFromMuse({ payload: { eventoCodigo: '#9999', monitorId: 'mon-samuel' } }),
        /não encontrado/
    );
    await assert.rejects(
        () => MuseService.upsertEventAssignmentFromMuse({ payload: { eventoCodigo: '#1217', nome: 'Samuel' } }),
        /não encontrado no cadastro/
    );
    await assert.rejects(
        () => MuseService.upsertEventAssignmentFromMuse({ payload: { eventoCodigo: '#1217', monitorId: 'mon-3' } }),
        /desqualificado/
    );
    await assert.rejects(
        () => MuseService.upsertEventAssignmentFromMuse({ payload: { eventoCodigo: '#1217', monitorId: 'mon-samuel', papel: 'chefe' } }),
        /"papel" inválido/
    );
    await assert.rejects(
        () => MuseService.upsertEventAssignmentFromMuse({ payload: { eventoCodigo: '#1217', monitorId: 'mon-samuel', dia: '25/12/2026' } }),
        /"dia" inválido/
    );
    await assert.rejects(
        () => MuseService.upsertEventAssignmentFromMuse({ payload: { eventoCodigo: '#1217', monitorId: 'mon-samuel', horaChegadaGalpao: '25:00' } }),
        /"horaChegadaGalpao" inválido/
    );
});
