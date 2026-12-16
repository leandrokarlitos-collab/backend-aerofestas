const express = require('express');
const multer = require('multer');
const prisma = require('../prisma/client');
const { authenticate } = require('../middleware/auth');
const AIService = require('../services/AIService');
const { uploadReceipt, normalizeReceiptMime, ALLOWED_RECEIPT_MIME } = require('../services/ReceiptUploadService');

const router = express.Router();

const receiptUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 15 * 1024 * 1024 }, // até 15 MB (fotos de celular e PDFs de banco)
});

function handleAIError(err, res, next, contextLabel) {
    if (err.status === 400) {
        return res.status(400).json({ error: err.message });
    }
    if (err.status === 503) {
        return res.status(503).json({ error: err.message });
    }
    const status = err.status || err.statusCode;
    const msg = String(err.message || '');
    if (status === 401 || status === 403 || /API_KEY_INVALID|API key not valid/i.test(msg)) {
        return res.status(503).json({ error: 'Chave da IA (GEMINI_API_KEY) inválida ou sem permissão no servidor.' });
    }
    if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(msg)) {
        return res.status(429).json({ error: 'Limite/cota da IA atingido. Tente novamente em instantes.' });
    }
    if (status === 404 || /NOT_FOUND|is not found/i.test(msg)) {
        return res.status(502).json({ error: `Modelo configurado (${AIService.DEFAULT_MODEL}) não disponível nesta chave Gemini.` });
    }
    console.error(`[AI] Erro ${contextLabel}:`, err);
    return next(err);
}

function getTodayBrasiliaIso() {
    try {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'America/Sao_Paulo',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).formatToParts(new Date());
        const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
        if (map.year && map.month && map.day) {
            return `${map.year}-${map.month}-${map.day}`;
        }
    } catch (_) { /* fallback abaixo */ }
    return new Date().toISOString().slice(0, 10);
}

function shiftIsoDate(iso, deltaDays) {
    try {
        const d = new Date(`${iso}T12:00:00Z`);
        d.setUTCDate(d.getUTCDate() + deltaDays);
        return d.toISOString().slice(0, 10);
    } catch (_) {
        return iso;
    }
}

// GET /api/admin/ai/status — informa se Gemini está configurado e qual modelo está ativo
router.get('/status', authenticate, (req, res) => {
    res.json({
        configured: AIService.isConfigured(),
        provider: 'google-gemini',
        model: AIService.DEFAULT_MODEL,
        receiptModel: AIService.RECEIPT_MODEL,
    });
});

// POST /api/admin/ai/instagram-posts — Equipamentos.html
router.post('/instagram-posts', authenticate, async (req, res, next) => {
    try {
        const result = await AIService.generateInstagramPosts(req.body || {});
        res.json({ success: true, data: result });
    } catch (err) {
        handleAIError(err, res, next, 'instagram-posts');
    }
});

// POST /api/admin/ai/analyze-client — Sistema de CRM.html
router.post('/analyze-client', authenticate, async (req, res, next) => {
    try {
        const result = await AIService.analyzeClient(req.body || {});
        res.json({ success: true, text: result.text, model: result.model, usage: result.usage });
    } catch (err) {
        handleAIError(err, res, next, 'analyze-client');
    }
});

// POST /api/admin/ai/generate — Rota unificada para Dashboard, Agenda e Chat Financeiro
router.post('/generate', authenticate, async (req, res, next) => {
    try {
        const result = await AIService.generateGeneral(req.body || {});
        res.json({ success: true, text: result.text, model: result.model, usage: result.usage });
    } catch (err) {
        handleAIError(err, res, next, 'generate');
    }
});

// POST /api/admin/ai/parse-receipt — Leitura inteligente de comprovante (imagem ou PDF)
router.post(
    '/parse-receipt',
    authenticate,
    (req, res, next) => {
        receiptUpload.fields([
            { name: 'file', maxCount: 1 },
            { name: 'comprovante', maxCount: 1 },
        ])(req, res, (err) => {
            if (err) {
                if (err.code === 'LIMIT_FILE_SIZE') {
                    return res.status(400).json({ error: 'Arquivo muito grande. Envie um comprovante de até 15 MB.' });
                }
                return res.status(400).json({ error: err.message || 'Erro ao receber o comprovante.' });
            }
            next();
        });
    },
    async (req, res, next) => {
        try {
            const file = req.files?.file?.[0] || req.files?.comprovante?.[0] || null;
            if (!file) {
                return res.status(400).json({ error: 'Envie uma foto, print ou PDF do comprovante.' });
            }

            const mime = normalizeReceiptMime(file.mimetype, file.originalname);
            if (!ALLOWED_RECEIPT_MIME.includes(mime)) {
                return res.status(400).json({
                    error: `Formato não suportado (${file.mimetype || 'desconhecido'}). Envie imagem (JPG, PNG, WebP, HEIC) ou PDF.`,
                });
            }

            const hint = typeof req.body?.hint === 'string' ? req.body.hint.trim().slice(0, 500) : '';
            const rawTarget = typeof req.body?.targetHint === 'string' ? req.body.targetHint.trim().toLowerCase() : '';
            const targetHint = rawTarget === 'monitor' || rawTarget === 'gasto' ? rawTarget : '';
            const skipUpload = req.body?.skipUpload === '1' || req.body?.skipUpload === 'true';

            // Carrega contexto real do banco + faz upload do comprovante em paralelo com a leitura IA
            const [categories, accounts, vehicles, monitors, pendingMonitorPayments, uploadResult] = await Promise.all([
                prisma.expenseCategory.findMany({ orderBy: { name: 'asc' } }),
                prisma.bankAccount.findMany({ orderBy: { name: 'asc' } }),
                prisma.vehicle.findMany({ where: { active: true }, orderBy: { name: 'asc' } }).catch(() => []),
                prisma.monitor.findMany({
                    select: { id: true, nome: true, cpf: true, status: true },
                    orderBy: { nome: 'asc' },
                }).catch(() => []),
                prisma.pagamentoMonitor.findMany({
                    where: { statusPagamento: { not: 'Executado' } },
                    orderBy: { data: 'desc' },
                    take: 150,
                }).catch(() => []),
                skipUpload
                    ? Promise.resolve({ url: null })
                    : uploadReceipt({ file: { ...file, mimetype: mime }, user: req.user }),
            ]);

            const aiResult = await AIService.parseReceipt({
                buffer: file.buffer,
                mimetype: mime,
                originalname: file.originalname,
                hint,
                targetHint,
                categories,
                accounts,
                vehicles,
                monitors,
                pendingMonitorPayments,
                userName: req.user?.name || req.user?.email || '',
                todayIso: getTodayBrasiliaIso(),
            });

            const parsed = aiResult.parsed;

            // Verificação anti-duplicidade no banco (Transaction + PagamentoMonitor)
            let duplicateWarning = null;
            try {
                if (parsed.authCode) {
                    const [exactTx, exactMon] = await Promise.all([
                        prisma.transaction.findFirst({
                            where: { receiptAuthCode: parsed.authCode },
                            select: { id: true, date: true, description: true, amount: true, category: true },
                        }),
                        prisma.pagamentoMonitor.findFirst({
                            where: { receiptAuthCode: parsed.authCode },
                            select: { id: true, data: true, nome: true, pagamento: true, descricao: true },
                        }),
                    ]);
                    if (exactTx) {
                        duplicateWarning = {
                            level: 'exact',
                            target: 'gasto',
                            message: 'Este comprovante (mesmo código de autenticação) já foi lançado em Gastos.',
                            existing: exactTx,
                        };
                    } else if (exactMon) {
                        duplicateWarning = {
                            level: 'exact',
                            target: 'monitor',
                            message: 'Este comprovante (mesmo código de autenticação) já foi lançado em Pagamentos de Monitores.',
                            existing: {
                                id: exactMon.id,
                                date: exactMon.data,
                                description: `Monitor: ${exactMon.nome}${exactMon.descricao ? ' — ' + exactMon.descricao : ''}`,
                                amount: exactMon.pagamento,
                            },
                        };
                    }
                }

                if (!duplicateWarning && parsed.amount != null && parsed.date) {
                    const dateMin = shiftIsoDate(parsed.date, -1);
                    const dateMax = shiftIsoDate(parsed.date, 1);
                    if (parsed.targetType === 'monitor') {
                        const monCandidates = await prisma.pagamentoMonitor.findMany({
                            where: {
                                statusPagamento: 'Executado',
                                pagamento: { gte: parsed.amount - 0.01, lte: parsed.amount + 0.01 },
                                OR: [
                                    { dataPagamento: { gte: dateMin, lte: dateMax } },
                                    { data: { gte: dateMin, lte: dateMax } },
                                ],
                            },
                            orderBy: { data: 'desc' },
                            take: 3,
                            select: { id: true, data: true, dataPagamento: true, nome: true, pagamento: true, monitorId: true },
                        });
                        const matchMon = monCandidates.find((c) =>
                            !parsed.matchedMonitorId || c.monitorId === parsed.matchedMonitorId
                        );
                        if (matchMon) {
                            duplicateWarning = {
                                level: 'possible',
                                target: 'monitor',
                                message: 'Já existe um pagamento de monitor marcado como Pago com este valor próximo desta data.',
                                existing: {
                                    id: matchMon.id,
                                    date: matchMon.dataPagamento || matchMon.data,
                                    description: `Monitor: ${matchMon.nome}`,
                                    amount: matchMon.pagamento,
                                },
                            };
                        }
                    } else {
                        const candidates = await prisma.transaction.findMany({
                            where: {
                                type: 'EXPENSE',
                                date: { gte: dateMin, lte: dateMax },
                                amount: { gte: parsed.amount - 0.01, lte: parsed.amount + 0.01 },
                            },
                            orderBy: { date: 'desc' },
                            take: 3,
                            select: { id: true, date: true, description: true, amount: true, category: true },
                        });
                        if (candidates.length > 0) {
                            duplicateWarning = {
                                level: 'possible',
                                target: 'gasto',
                                message: 'Já existe um gasto com o mesmo valor próximo desta data. Confira para não duplicar.',
                                existing: candidates[0],
                            };
                        }
                    }
                }
            } catch (dupErr) {
                console.warn('[AI] Erro ao checar duplicidade de comprovante:', dupErr.message);
            }

            res.json({
                success: true,
                data: parsed,
                receiptUrl: uploadResult?.url || null,
                storageWarning: uploadResult?.warning || null,
                duplicateWarning,
                vehicles: vehicles.map((v) => ({ id: v.id, name: v.name, plate: v.plate })),
                monitors: monitors.map((m) => ({ id: m.id, nome: m.nome, status: m.status })),
                pendingMonitorPayments: pendingMonitorPayments.map((p) => ({
                    id: p.id,
                    monitorId: p.monitorId,
                    nome: p.nome,
                    data: p.data,
                    pagamento: p.pagamento,
                    valorBase: p.valorBase,
                    adicional: p.adicional,
                    horasExtras: p.horasExtras,
                    horasDiaria: p.horasDiaria,
                    indicacoes: p.indicacoes,
                    tipo: p.tipo,
                    descricao: p.descricao,
                    observacoes: p.observacoes,
                    eventoId: p.eventoId,
                    horaEntrada: p.horaEntrada,
                    horaSaida: p.horaSaida,
                    foiMotorista: p.foiMotorista,
                    numEventos: p.numEventos,
                    statusPagamento: p.statusPagamento,
                })),
                model: aiResult.model,
                usage: aiResult.usage,
            });
        } catch (err) {
            handleAIError(err, res, next, 'parse-receipt');
        }
    }
);

module.exports = router;
