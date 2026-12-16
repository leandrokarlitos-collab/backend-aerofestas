const express = require('express');
const crypto = require('crypto');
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

// ============================================================================
// ATALHO iOS (Shortcuts): token pessoal HMAC + fila temporária em memória (10 min)
// ============================================================================
const SHORTCUT_TOKEN_VERSION = 'sh1';
const HANDOFF_TTL_MS = 10 * 60 * 1000;
const HANDOFF_MAX_ITEMS = 30;
const handoffStore = new Map();

function buildShortcutToken(userId) {
    const secret = process.env.JWT_SECRET;
    const uidB64 = Buffer.from(String(userId), 'utf8').toString('base64url');
    const sig = crypto
        .createHmac('sha256', secret)
        .update(`${SHORTCUT_TOKEN_VERSION}:${userId}`)
        .digest('base64url');
    return `${SHORTCUT_TOKEN_VERSION}.${uidB64}.${sig}`;
}

function verifyShortcutToken(token) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.trim().split('.');
    if (parts.length !== 3 || parts[0] !== SHORTCUT_TOKEN_VERSION) return null;
    try {
        const userId = Buffer.from(parts[1], 'base64url').toString('utf8');
        if (!userId) return null;
        const expected = buildShortcutToken(userId);
        const a = Buffer.from(token.trim(), 'utf8');
        const b = Buffer.from(expected, 'utf8');
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
        return userId;
    } catch (_) {
        return null;
    }
}

function purgeExpiredHandoffs() {
    const now = Date.now();
    for (const [id, entry] of handoffStore.entries()) {
        if (now - entry.createdAt > HANDOFF_TTL_MS) {
            handoffStore.delete(id);
        }
    }
    while (handoffStore.size > HANDOFF_MAX_ITEMS) {
        const oldestKey = handoffStore.keys().next().value;
        if (!oldestKey) break;
        handoffStore.delete(oldestKey);
    }
}

function detectMimeFromMagicBytes(buf, fallbackMime = '') {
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
    return normalizeReceiptMime(fallbackMime);
}

function inferDefaultFilename(mime) {
    const extMap = {
        'image/jpeg': 'foto-comprovante.jpg',
        'image/png': 'comprovante.png',
        'image/webp': 'comprovante.webp',
        'image/heic': 'foto-comprovante.heic',
        'image/heif': 'foto-comprovante.heif',
        'image/avif': 'comprovante.avif',
        'application/pdf': 'comprovante.pdf',
    };
    return extMap[mime] || 'comprovante.jpg';
}

const rawBinaryBody = express.raw({ type: '*/*', limit: '15mb' });

function parseShortcutFileMiddleware(req, res, next) {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (ct.startsWith('multipart/form-data')) {
        return receiptUpload.any()(req, res, (err) => {
            if (err) {
                if (err.code === 'LIMIT_FILE_SIZE') {
                    return res.status(400).json({ error: 'Arquivo muito grande (máximo 15 MB).' });
                }
                return res.status(400).json({ error: err.message || 'Erro ao receber arquivo.' });
            }
            next();
        });
    }
    if (Buffer.isBuffer(req.body)) return next();
    return rawBinaryBody(req, res, (err) => {
        if (err) {
            return res.status(400).json({ error: 'Arquivo muito grande ou inválido (máximo 15 MB).' });
        }
        next();
    });
}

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

// GET /api/admin/ai/shortcut-config — gera token pessoal HMAC para o Atalho do iPhone (iOS Shortcuts)
router.get('/shortcut-config', authenticate, (req, res) => {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Usuário não autenticado.' });
    const token = buildShortcutToken(userId);
    const backendOrigin = `${req.protocol}://${req.get('host')}`;
    const appOrigin = String(req.headers.origin || 'https://aerofestaseeventos.com.br').replace(/\/$/, '');
    res.json({
        token,
        endpoint: `${backendOrigin}/api/admin/ai/share-handoff`,
        appOrigin,
    });
});

// POST /api/admin/ai/share-handoff — recebe foto/PDF do Atalho do iPhone e devolve URL pronta para abrir no modal
router.post('/share-handoff', parseShortcutFileMiddleware, async (req, res) => {
    try {
        const token = String(req.headers['x-share-token'] || req.query.token || '').trim();
        const userId = verifyShortcutToken(token);
        if (!userId) {
            return res.status(401).json({ error: 'Token do Atalho inválido. Gere novamente no Financeiro → Atalho iPhone.' });
        }

        const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true } });
        if (!user) {
            return res.status(401).json({ error: 'Usuário do Atalho não encontrado.' });
        }

        let buffer = null;
        let originalname = '';
        let rawMime = '';

        if (Array.isArray(req.files) && req.files.length > 0) {
            const f = req.files[0];
            buffer = f.buffer;
            originalname = f.originalname || '';
            rawMime = f.mimetype || '';
        } else if (Buffer.isBuffer(req.body) && req.body.length > 0) {
            buffer = req.body;
            rawMime = String(req.headers['content-type'] || '').split(';')[0].trim();
            originalname = String(req.headers['x-file-name'] || '').trim();
        }

        if (!buffer || buffer.length === 0) {
            return res.status(400).json({ error: 'Nenhuma foto ou arquivo recebido pelo Atalho.' });
        }

        const mime = detectMimeFromMagicBytes(buffer, rawMime);
        if (!ALLOWED_RECEIPT_MIME.includes(mime)) {
            return res.status(400).json({
                error: `Formato não suportado (${mime || 'desconhecido'}). Envie foto (JPG, PNG, HEIC, WebP) ou PDF.`,
            });
        }

        const rawTarget = String(req.query.target || req.body?.target || '').trim().toLowerCase();
        const target = rawTarget === 'gasto' || rawTarget === 'monitor' ? rawTarget : '';
        const hint = String(req.query.hint || req.body?.hint || '').trim().slice(0, 500);

        // Permite definir a origem do app via query (?app=https://agenda-aero-festas.web.app), validada por whitelist
        const ALLOWED_APP_ORIGINS = [
            'https://aerofestaseeventos.com.br',
            'https://www.aerofestaseeventos.com.br',
            'https://aerofestas.web.app',
            'https://agenda-aero-festas.web.app',
        ];
        const requestedApp = String(req.query.app || '').trim().replace(/\/$/, '');
        const appOrigin = ALLOWED_APP_ORIGINS.includes(requestedApp)
            ? requestedApp
            : 'https://aerofestaseeventos.com.br';

        purgeExpiredHandoffs();
        const handoffId = crypto.randomBytes(12).toString('hex');
        handoffStore.set(handoffId, {
            buffer,
            mimetype: mime,
            originalname: originalname || inferDefaultFilename(mime),
            hint,
            target,
            userId: user.id,
            createdAt: Date.now(),
        });

        const qs = new URLSearchParams({ handoff: handoffId });
        if (target) qs.set('target', target);
        const openUrl = `${appOrigin}/Sistema%20Gest%C3%A3o%20Financeira.html?${qs.toString()}`;

        // plain=1 facilita no app Atalhos do iPhone: "Abrir URLs" abre o texto direto sem precisar ler JSON!
        const wantsPlain = req.query.plain === '1' || req.query.plain === 'true' || String(req.headers.accept || '').includes('text/plain');
        if (wantsPlain) {
            res.set('Content-Type', 'text/plain; charset=utf-8');
            return res.status(200).send(openUrl);
        }
        return res.json({ success: true, handoffId, url: openUrl });
    } catch (err) {
        console.error('[AI] Erro share-handoff:', err);
        return res.status(500).json({ error: 'Erro ao preparar comprovante do Atalho.' });
    }
});

// GET /api/admin/ai/share-handoff/:id — frontend autenticado resgata a foto do Atalho (uso único)
router.get('/share-handoff/:id', authenticate, (req, res) => {
    purgeExpiredHandoffs();
    const id = String(req.params.id || '').trim();
    const entry = handoffStore.get(id);
    if (!entry) {
        return res.status(404).json({ error: 'Comprovante temporário expirado ou já utilizado. Tire a foto novamente.' });
    }
    if (String(entry.userId) !== String(req.user?.id)) {
        return res.status(403).json({ error: 'Este comprovante pertence a outro usuário.' });
    }
    handoffStore.delete(id);
    res.set('Access-Control-Expose-Headers', 'X-File-Name, X-Shared-Hint, X-Shared-Target');
    res.set('Content-Type', entry.mimetype);
    res.set('X-File-Name', encodeURIComponent(entry.originalname || 'foto-comprovante.jpg'));
    if (entry.hint) res.set('X-Shared-Hint', encodeURIComponent(entry.hint));
    if (entry.target) res.set('X-Shared-Target', entry.target);
    res.set('Cache-Control', 'no-store');
    return res.send(entry.buffer);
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
