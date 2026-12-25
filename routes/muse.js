const express = require('express');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const MuseService = require('../services/MuseService');
const { authenticateMuse, requireMuseScope, restrictMuseMethods } = require('../middleware/museAuth');

const router = express.Router();

const receiptUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 15 * 1024 * 1024 }
});

const museWriteLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Limite de lançamentos pela API do Muse atingido. Aguarde alguns minutos.' }
});

function optionalReceiptUpload(req, res, next) {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (!ct.startsWith('multipart/form-data')) {
        return next();
    }
    return receiptUpload.fields([
        { name: 'comprovante', maxCount: 1 },
        { name: 'file', maxCount: 1 }
    ])(req, res, (err) => {
        if (err) {
            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(400).json({ error: 'Comprovante muito grande (máximo de 15 MB).' });
            }
            return res.status(400).json({ error: err.message || 'Erro ao receber o arquivo.' });
        }
        return next();
    });
}

function handleMuseRouteError(err, res, next) {
    if (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 600) {
        return res.status(err.status).json({
            error: err.message,
            ...(err.duplicado ? { duplicado: err.duplicado } : {})
        });
    }

    const msg = String(err?.message || '');
    const code = err?.status || err?.statusCode;
    if (code === 429 || /RESOURCE_EXHAUSTED|quota/i.test(msg)) {
        return res.status(429).json({ error: 'Limite da IA de leitura de comprovantes atingido. Tente novamente em instantes.' });
    }
    if (code === 401 || code === 403 || /API_KEY_INVALID|API key not valid/i.test(msg)) {
        return res.status(503).json({ error: 'Chave da IA de leitura de comprovantes inválida ou não configurada.' });
    }

    return next(err);
}

router.use(restrictMuseMethods);
router.use(authenticateMuse);

// Log enxuto de auditoria de acessos (sem cabeçalhos nem payload)
router.use((req, res, next) => {
    const ip = (req.headers['x-forwarded-for'] || req.ip || '').toString().split(',')[0].trim();
    const pathClean = String(req.originalUrl || req.url || '').split('?')[0];
    res.on('finish', () => {
        console.info(`[muse] ${req.method} ${pathClean} -> ${res.statusCode} (${ip || 'unknown'})`);
    });
    next();
});

// Status da conexão e escopos liberados
router.get('/status', (req, res) => {
    res.json({
        ok: true,
        mode: (req.museScopes.has('finance:write') || req.museScopes.has('agenda:write'))
            ? ['read', req.museScopes.has('finance:write') ? 'finance-write' : null, req.museScopes.has('agenda:write') ? 'agenda-write' : null].filter(Boolean).join('+')
            : 'read-only',
        scopes: Array.from(req.museScopes),
        timezone: 'America/Sao_Paulo',
        serverTime: new Date().toISOString()
    });
});

// ---------------- AGENDA (LEITURA + ESCRITA ESTREITA DE EQUIPE) ----------------

router.get('/agenda', requireMuseScope('agenda:read'), async (req, res, next) => {
    try {
        const incluirCancelados = req.query.incluirCancelados === 'true' || req.query.incluirCancelados === '1';
        const data = await MuseService.listAgenda({
            inicio: req.query.inicio,
            fim: req.query.fim,
            incluirCancelados,
            tipo: req.query.tipo
        });
        res.json(data);
    } catch (err) {
        handleMuseRouteError(err, res, next);
    }
});

router.get('/agenda/:id', requireMuseScope('agenda:read'), async (req, res, next) => {
    try {
        const ev = await MuseService.getAgendaById(req.params.id);
        if (!ev) return res.status(404).json({ error: 'Evento não encontrado.' });
        return res.json(ev);
    } catch (err) {
        return handleMuseRouteError(err, res, next);
    }
});


router.post(
    '/agenda/equipe',
    requireMuseScope('agenda:write'),
    museWriteLimiter,
    async (req, res, next) => {
        try {
            const result = await MuseService.upsertEventAssignmentFromMuse({ payload: req.body || {} });
            res.status(result.jaExistia ? 200 : 201).json(result);
        } catch (err) {
            handleMuseRouteError(err, res, next);
        }
    }
);

router.get('/disponibilidade', requireMuseScope('agenda:read'), async (req, res, next) => {
    try {
        const data = await MuseService.checkAvailability({
            data: req.query.data,
            dataFim: req.query.dataFim,
            horaInicio: req.query.horaInicio,
            horaFim: req.query.horaFim,
            brinquedos: req.query.brinquedos
        });
        res.json(data);
    } catch (err) {
        handleMuseRouteError(err, res, next);
    }
});

router.get('/brinquedos', requireMuseScope('agenda:read'), async (req, res, next) => {
    try {
        const data = await MuseService.listToys();
        res.json(data);
    } catch (err) {
        handleMuseRouteError(err, res, next);
    }
});

// ---------------- FINANCEIRO (LEITURA) ----------------

router.get('/financeiro/resumo', requireMuseScope('finance:read'), async (req, res, next) => {
    try {
        const data = await MuseService.getFinanceSummary({
            mes: req.query.mes,
            ano: req.query.ano
        });
        res.json(data);
    } catch (err) {
        handleMuseRouteError(err, res, next);
    }
});

router.get('/financeiro/lancamentos', requireMuseScope('finance:read'), async (req, res, next) => {
    try {
        const data = await MuseService.listFinanceTransactions({
            inicio: req.query.inicio,
            fim: req.query.fim,
            tipo: req.query.tipo,
            categoria: req.query.categoria,
            limite: req.query.limite
        });
        res.json(data);
    } catch (err) {
        handleMuseRouteError(err, res, next);
    }
});

router.get('/financeiro/contas-fixas', requireMuseScope('finance:read'), async (req, res, next) => {
    try {
        const data = await MuseService.listFixedExpenses({
            mes: req.query.mes,
            ano: req.query.ano
        });
        res.json(data);
    } catch (err) {
        handleMuseRouteError(err, res, next);
    }
});

router.get('/financeiro/pagamentos-monitores', requireMuseScope('finance:read'), async (req, res, next) => {
    try {
        const data = await MuseService.listMonitorPayments({
            inicio: req.query.inicio,
            fim: req.query.fim,
            status: req.query.status
        });
        res.json(data);
    } catch (err) {
        handleMuseRouteError(err, res, next);
    }
});

router.get('/financeiro/folha-ponto', requireMuseScope('finance:read'), async (req, res, next) => {
    try {
        const data = await MuseService.listFolhaPonto({
            inicio: req.query.inicio,
            fim: req.query.fim,
            status: req.query.status,
            monitorId: req.query.monitorId,
            monitorNome: req.query.monitorNome || req.query.nome
        });
        res.json(data);
    } catch (err) {
        handleMuseRouteError(err, res, next);
    }
});

router.get('/financeiro/recebimentos-eventos', requireMuseScope('finance:read'), async (req, res, next) => {
    try {
        const data = await MuseService.listEventRecebimentos({
            inicio: req.query.inicio,
            fim: req.query.fim,
            eventoCodigo: req.query.eventoCodigo || req.query.codigoEvento,
            eventoId: req.query.eventoId
        });
        res.json(data);
    } catch (err) {
        handleMuseRouteError(err, res, next);
    }
});

router.get('/financeiro/opcoes', requireMuseScope('finance:read'), async (req, res, next) => {
    try {
        const data = await MuseService.getFinanceOptions();
        res.json(data);
    } catch (err) {
        handleMuseRouteError(err, res, next);
    }
});

// ---------------- FINANCEIRO (ESCRITA CONTROLADA: GASTOS, MONITORES, RECEBIMENTOS + COMPROVANTES) ----------------

router.post(
    '/financeiro/comprovantes/analisar',
    requireMuseScope('finance:write'),
    museWriteLimiter,
    optionalReceiptUpload,
    async (req, res, next) => {
        try {
            const file = req.files?.comprovante?.[0] || req.files?.file?.[0] || null;
            const data = await MuseService.analyzeReceiptForMuse({
                file,
                base64Payload: req.body || {},
                descricao: req.body?.descricao ?? req.body?.description,
                destino: req.body?.destino
            });
            res.json(data);
        } catch (err) {
            handleMuseRouteError(err, res, next);
        }
    }
);

router.post(
    '/financeiro/gastos',
    requireMuseScope('finance:write'),
    museWriteLimiter,
    optionalReceiptUpload,
    async (req, res, next) => {
        try {
            const file = req.files?.comprovante?.[0] || req.files?.file?.[0] || null;
            const result = await MuseService.createExpenseFromMuse({
                file,
                payload: req.body || {}
            });
            res.status(result.jaExistia ? 200 : 201).json(result);
        } catch (err) {
            handleMuseRouteError(err, res, next);
        }
    }
);

router.post(
    '/financeiro/pagamentos-monitores',
    requireMuseScope('finance:write'),
    museWriteLimiter,
    optionalReceiptUpload,
    async (req, res, next) => {
        try {
            const file = req.files?.comprovante?.[0] || req.files?.file?.[0] || null;
            const result = await MuseService.createMonitorPaymentFromMuse({
                file,
                payload: req.body || {}
            });
            res.status(result.jaExistia ? 200 : 201).json(result);
        } catch (err) {
            handleMuseRouteError(err, res, next);
        }
    }
);

router.post(
    '/financeiro/folha-ponto',
    requireMuseScope('finance:write'),
    museWriteLimiter,
    optionalReceiptUpload,
    async (req, res, next) => {
        try {
            const file = req.files?.comprovante?.[0] || req.files?.file?.[0] || null;
            const result = await MuseService.createFolhaPontoFromMuse({
                file,
                payload: req.body || {}
            });
            res.status(result.criados > 0 ? 201 : 200).json(result);
        } catch (err) {
            handleMuseRouteError(err, res, next);
        }
    }
);

router.post(
    '/financeiro/recebimentos-eventos',
    requireMuseScope('finance:write'),
    museWriteLimiter,
    optionalReceiptUpload,
    async (req, res, next) => {
        try {
            const file = req.files?.comprovante?.[0] || req.files?.file?.[0] || null;
            const result = await MuseService.createEventRecebimentosFromMuse({
                file,
                payload: req.body || {}
            });
            res.status(result.parcelasCriadas > 0 ? 201 : 200).json(result);
        } catch (err) {
            handleMuseRouteError(err, res, next);
        }
    }
);

router.patch(
    '/financeiro/gastos/:id',
    requireMuseScope('finance:write'),
    museWriteLimiter,
    async (req, res, next) => {
        try {
            const result = await MuseService.updateExpenseFromMuse({
                id: req.params.id,
                payload: req.body || {}
            });
            res.json(result);
        } catch (err) {
            handleMuseRouteError(err, res, next);
        }
    }
);

module.exports = router;
