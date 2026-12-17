require('dotenv').config();
// Railway: a rota IPv6 até googleapis.com falha no TLS ("Premature close" no
// token OAuth do firebase-admin). Node 17+ prefere IPv6 — forçamos IPv4.
require('dns').setDefaultResultOrder('ipv4first');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const nodemailer = require('nodemailer');
const prisma = require('./prisma/client');

// Sem JWT_SECRET qualquer verificação de token cairia em fallback inseguro — aborta já.
if (!process.env.JWT_SECRET) {
    console.error('❌ JWT_SECRET não definido nas variáveis de ambiente. Abortando.');
    process.exit(1);
}

const authRoutes = require('./routes/auth');
const monitorAuthRoutes = require('./routes/monitorAuth');
const monitorRoutes = require('./routes/monitor');
const adminRoutes = require('./routes/admin');
const profileRoutes = require('./routes/profile');
const historyRoutes = require('./routes/history');
const financeRoutes = require('./routes/finance');
const taskRoutes = require('./routes/tasks');
const dailyPlanRoutes = require('./routes/dailyPlans');
// [DESATIVADO] WhatsApp module desconectado - será desenvolvido em sistema paralelo
// const whatsappRoutes = require('./routes/whatsapp');
const auditRoutes = require('./routes/audit');
const { router: backupRoutes, runBackup } = require('./routes/backup');
const { adminRouter: eventsAdminRouter, publicRouter: eventsPublicRouter } = require('./routes/events');
const { adminRouter: propostasAdminRouter, publicRouter: propostasPublicRouter } = require('./routes/propostas');
const { adminRouter: trackedLinksAdminRouter, publicRouter: trackedLinksPublicRouter } = require('./routes/trackedLinks');
const propostaTemplatesRouter = require('./routes/proposta-templates');
const toyRouter = require('./routes/toys');
const prospeccaoRouter = require('./routes/prospeccao');
const clientRouter = require('./routes/clients');
const companyRouter = require('./routes/companies');
const vehicleRouter = require('./routes/vehicles');
const eventRouteRouter = require('./routes/eventRoutes');
const aiRouter = require('./routes/ai');
const museRoutes = require('./routes/muse');
const cron = require('node-cron');
const webpush = require('./config/webpush');
const { errorHandler, installProcessHandlers } = require('./middleware/errorHandler');
const { authenticate, isAdmin } = require('./middleware/auth');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
// Railway fica atrás de proxy reverso — 1 salto, p/ o rate limit enxergar o IP real
app.set('trust proxy', 1);
app.use(helmet());

// CORS restrito às origens do sistema. Requisições sem header Origin
// (curl, webhooks, healthchecks) não são bloqueadas por CORS por definição.
const ALLOWED_ORIGINS = [
    'https://aerofestaseeventos.com.br',
    'https://www.aerofestaseeventos.com.br',
    'https://aerofestas.web.app',
    'https://aerofestas.firebaseapp.com',
    'https://agenda-aero-festas.web.app',
    'https://agenda-aero-festas.firebaseapp.com',
    'https://sistema-operante-aerofestas.web.app'
];
app.use(cors({
    origin: (origin, cb) => {
        const ok = !origin
            || ALLOWED_ORIGINS.includes(origin)
            || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
        cb(null, ok);
    }
}));
// --- Guarda do caminho público do scan de QR (POST /api/public/r/:slug) ---
// A rota tem teto próprio de 16kb (express.text em routes/trackedLinks.js), mas
// os parsers globais de 50mb abaixo rodam ANTES do roteador: um POST com
// Content-Type application/json (ou urlencoded) seria bufferizado até 50mb
// ANTES do rate limit — vetor barato de OOM num endpoint sem autenticação,
// derrubando justamente o redirecionador dos QR Codes já impressos.
// Defesa em duas camadas: (1) corta cedo por Content-Length, antes de qualquer
// parse; (2) desvia esse caminho dos parsers globais — quem parseia é o
// express.text de 16kb da própria rota, que aceita qualquer Content-Type e
// impõe o limite também em corpos chunked (sem Content-Length).
const R_PUBLICO_SCAN = /^\/api\/public\/r\//;
const LIMITE_SCAN_BYTES = 16 * 1024;
app.use((req, res, next) => {
    if (req.method === 'POST' && R_PUBLICO_SCAN.test(req.path)) {
        const len = parseInt(req.headers['content-length'], 10);
        if (Number.isFinite(len) && len > LIMITE_SCAN_BYTES) {
            res.set('Cache-Control', 'no-store');
            return res.status(413).json({ error: 'Requisição inválida.' });
        }
    }
    next();
});
const foraDoScan = (mw) => (req, res, next) => (R_PUBLICO_SCAN.test(req.path) ? next() : mw(req, res, next));
app.use(foraDoScan(express.json({ limit: '50mb' })));
app.use(foraDoScan(express.urlencoded({ extended: true, limit: '50mb' })));

// Limita tentativas de login/recuperação de senha por IP (o escritório compartilha
// IP — teto folgado o bastante p/ uso legítimo, apertado p/ brute-force)
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' }
});

// --- CONFIGURAÇÃO DO GMAIL (NODEMAILER) ---
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD
    }
});

// --- ROTA DE ENVIO DE E-MAIL ---
app.post('/api/send-email', authenticate, async (req, res) => {
    const { to, subject, text, html } = req.body;
    if (!to || !subject) return res.status(400).json({ error: 'Faltam campos.' });

    try {
        await transporter.sendMail({
            from: `"Aero Festas" <${process.env.GMAIL_USER}>`,
            to, subject, text, html
        });
        res.json({ success: true, message: 'E-mail enviado!' });
    } catch (error) {
        console.error("Erro email:", error);
        res.status(500).json({ error: 'Erro ao enviar e-mail.' });
    }
});

// --- ROTA DE MIGRAÇÃO (COM FINANCEIRO COMPLETO) ---
app.post('/api/migrar-completo', isAdmin, async (req, res) => {
    req.setTimeout(900000); // 15 minutos

    const { financeDataV30, toys, events, clients, companies } = req.body;

    try {
        console.log("🚀 Iniciando migração de dados...");

        // 1. MONITORES
        if (financeDataV30?.monitores) {
            for (const m of financeDataV30.monitores) {
                await prisma.monitor.upsert({
                    where: { id: String(m.id) },
                    update: {},
                    create: {
                        id: String(m.id),
                        nome: m.nome,
                        nascimento: m.nascimento || null,
                        telefone: m.telefone || null,
                        email: m.email || null,
                        endereco: m.endereco || null,
                        cnh: m.cnh || false,
                        cnhCategoria: m.cnhCategoria || null,
                        fotoPerfil: m.fotoPerfil || null
                    }
                });

                if (m.desempenho) {
                    for (const d of m.desempenho) {
                        await prisma.desempenho.upsert({
                            where: { id: String(d.id) },
                            update: {},
                            create: {
                                id: String(d.id),
                                data: d.data,
                                nota: String(d.nota),
                                descricao: d.descricao,
                                obs: d.obs,
                                detalhes: d.detalhes ? JSON.stringify(d.detalhes) : null,
                                monitorId: String(m.id)
                            }
                        });
                    }
                }
            }
        }

        // 2. BRINQUEDOS
        if (toys) {
            for (const t of toys) {
                await prisma.toy.upsert({
                    where: { id: parseFloat(t.id) },
                    update: { quantity: t.quantity, name: t.name },
                    create: { id: parseFloat(t.id), name: t.name, quantity: t.quantity }
                });
            }
        }

        // 3. CLIENTES
        if (clients) {
            for (const c of clients) {
                if (!c.id) continue;
                await prisma.client.upsert({
                    where: { id: parseFloat(c.id) },
                    update: {},
                    create: {
                        id: parseFloat(c.id),
                        name: c.name,
                        phone: c.phone,
                        address: c.address,
                        cpf: c.cpf
                    }
                });
            }
        }

        // 4. EMPRESAS
        if (companies) {
            for (const comp of companies) {
                if (!comp.id) continue;
                await prisma.company.upsert({
                    where: { id: parseFloat(comp.id) },
                    update: {},
                    create: {
                        id: parseFloat(comp.id),
                        name: comp.name || "",
                        cnpj: comp.cnpj,
                        address: comp.address,
                        phone: comp.phone,
                        email: comp.email,
                        paymentInfo: comp.paymentInfo,
                        repName: comp.repName,
                        repDoc: comp.repDoc
                    }
                });
            }
        }

        // 5. EVENTOS
        if (events) {
            for (const evt of events) {
                if (!evt.id) continue;
                const listaItens = evt.toys || evt.itens || [];
                const itensParaSalvar = listaItens.map(item => ({
                    quantity: parseInt(item.quantity) || 1,
                    price: (item.price !== undefined && item.price !== null) ? parseFloat(item.price) : (item.valor !== undefined && item.valor !== null ? parseFloat(item.valor) : 0),
                    toyId: item.id ? parseFloat(item.id) : (item.toyId ? parseFloat(item.toyId) : null)
                })).filter(i => i.toyId !== null);

                let precoFinal = parseFloat(evt.price || evt.total || evt.valor || 0);
                if (precoFinal === 0 && listaItens.length > 0) {
                    precoFinal = listaItens.reduce((acc, item) => {
                        const unitPrice = (item.price !== undefined && item.price !== null) ? parseFloat(item.price) : (item.valor !== undefined && item.valor !== null ? parseFloat(item.valor) : 0);
                        return acc + (unitPrice * (parseInt(item.quantity) || 1));
                    }, 0);
                }

                try { await prisma.eventItem.deleteMany({ where: { eventId: parseFloat(evt.id) } }); } catch (e) { }

                const dadosEvento = {
                    id: parseFloat(evt.id),
                    date: evt.date,
                    clientName: evt.clientName || "Cliente",
                    startTime: evt.startTime,
                    endTime: evt.endTime,
                    price: precoFinal,
                    yourCompanyId: evt.yourCompanyId ? parseFloat(evt.yourCompanyId) : null,
                    items: { create: itensParaSalvar }
                };

                await prisma.event.upsert({
                    where: { id: parseFloat(evt.id) },
                    update: dadosEvento,
                    create: dadosEvento
                });
            }
        }

        // 6. FINANCEIRO
        if (financeDataV30) {
            // 6a. Gastos Gerais
            if (financeDataV30.gastos) {
                console.log(`💰 Processando ${financeDataV30.gastos.length} gastos...`);
                for (const g of financeDataV30.gastos) {
                    if (!g.id) continue;
                    await prisma.transaction.upsert({
                        where: { id: String(g.id) },
                        update: {},
                        create: {
                            id: String(g.id),
                            description: g.descricao || "Gasto",
                            amount: parseFloat(g.valor) || 0,
                            type: 'EXPENSE',
                            date: g.data,
                            category: g.categoria || 'Outros',
                            paymentMethod: g.pagamento || null
                        }
                    });
                }
            }
            // 6b. Pagamentos de Monitores
            if (financeDataV30.pagamentosMonitores) {
                console.log(`💰 Processando ${financeDataV30.pagamentosMonitores.length} pagamentos de monitores...`);
                for (const p of financeDataV30.pagamentosMonitores) {
                    if (!p.id) continue;
                    await prisma.transaction.upsert({
                        where: { id: String(p.id) },
                        update: {},
                        create: {
                            id: String(p.id),
                            description: `Pgto Monitor: ${p.nome}`,
                            amount: parseFloat(p.pagamento) || 0,
                            type: 'EXPENSE',
                            date: p.data,
                            category: 'Salários',
                            paymentMethod: 'PIX'
                        }
                    });
                }
            }
            // 6d. CADASTRO DE CONTAS BANCÁRIAS (Novo bloco adicionado)
            if (financeDataV30.contas) {
                console.log(`🏦 Processando ${financeDataV30.contas.length} contas bancárias...`);
                for (const c of financeDataV30.contas) {
                    await prisma.bankAccount.upsert({
                        where: { id: String(c.id) },
                        update: {},
                        create: {
                            id: String(c.id),
                            name: c.nome,
                            bank: c.banco,
                            type: c.tipo,
                            agency: c.agencia || null,
                            number: c.numero || null
                        }
                    });
                }
            }
            // 6e. CADASTRO DE CONTAS FIXAS
            if (financeDataV30.contasFixas) {
                console.log(`📅 Processando ${financeDataV30.contasFixas.length} cadastros de contas fixas...`);
                for (const c of financeDataV30.contasFixas) {
                    let tipoRecorrencia = c.tipoRecorrencia || "permanente";
                    tipoRecorrencia = tipoRecorrencia.toLowerCase();

                    await prisma.fixedExpense.upsert({
                        where: { id: String(c.id) },
                        update: {},
                        create: {
                            id: String(c.id),
                            description: c.descricao || c.nome || "Conta Fixa",
                            amount: parseFloat(c.valor) || 0,
                            dueDay: parseInt(c.diaVencimento) || 10,
                            category: c.categoria || "Geral",
                            recurrenceType: tipoRecorrencia,
                            startDate: c.dataInicio || null,
                            installments: c.numParcelas ? parseInt(c.numParcelas) : null,
                            attachments: c.anexos ? JSON.stringify(c.anexos) : null
                        }
                    });
                }
            }
        }

        console.log("✅ Migração finalizada!");
        res.json({ success: true, message: "Todos os dados foram migrados!" });

    } catch (error) {
        console.error("❌ Erro migração:", error);
        res.status(500).json({ error: error.message, stack: error.stack });
    }
});

// --- ROTAS FINAIS ---
// (GET /api/finance/accounts e /fixed-expenses vivem em routes/finance.js, COM autenticação)
app.use('/api/auth', authLimiter, authRoutes);
// Login do monitor compartilha o rate limit de auth (contém brute-force de CPF)
app.use('/api/monitor/auth', authLimiter, monitorAuthRoutes);
// App do monitor (escala "meus eventos" + disponibilidade) — guard authenticateMonitor interno
app.use('/api/monitor', monitorRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/admin', eventsAdminRouter);
app.use('/api/admin', propostasAdminRouter);
app.use('/api/admin/proposta-templates', propostaTemplatesRouter);
app.use('/api/admin/tracked-links', trackedLinksAdminRouter);
app.use('/api/admin/prospeccao', prospeccaoRouter);
app.use('/api/admin/toys', toyRouter);
app.use('/api/admin/clients', clientRouter);
app.use('/api/admin/companies', companyRouter);
app.use('/api/admin/vehicles', vehicleRouter);
app.use('/api/admin/event-routes', eventRouteRouter);
app.use('/api/admin/ai', aiRouter);
app.use('/api/public', eventsPublicRouter);
app.use('/api/public', propostasPublicRouter);
app.use('/api/public', trackedLinksPublicRouter);
app.use('/api/profile', profileRoutes);
app.use('/api/admin/history', historyRoutes);
app.use('/api/finance', financeRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/daily-plans', dailyPlanRoutes);
// [DESATIVADO] WhatsApp module desconectado
// app.use('/api/whatsapp', whatsappRoutes);
app.use('/api/backup', backupRoutes);

// Rate limit dedicado à integração privada do Muse
const museLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Limite de requisições da integração Muse excedido. Tente novamente em alguns minutos.' }
});
app.use('/api/muse', museLimiter, museRoutes);

// --- NOTIFICAÇÕES PUSH ---

// Rota de Inscrição — só dispositivos logados; guarda o dono da inscrição
// para permitir push direcionado (app do monitor, F3)
app.post('/api/notifications/subscribe', authenticate, async (req, res) => {
    const subscription = req.body;

    try {
        await prisma.pushSubscription.upsert({
            where: { endpoint: subscription.endpoint },
            update: {
                p256dh: subscription.keys.p256dh,
                auth: subscription.keys.auth,
                userId: req.user.id
            },
            create: {
                endpoint: subscription.endpoint,
                p256dh: subscription.keys.p256dh,
                auth: subscription.keys.auth,
                userId: req.user.id
            }
        });
        res.status(201).json({ message: 'Inscrito com sucesso!' });
    } catch (error) {
        console.error('Erro subscribe:', error);
        res.status(500).json({ error: 'Erro ao processar assinatura' });
    }
});

// Função para verificar contas e enviar notificações
async function checkDueDatesAndNotify() {
    console.log("🔍 Verificando contas para enviar notificações...");
    try {
        const today = new Date();
        const tomorrow = new Date();
        tomorrow.setDate(today.getDate() + 1);

        const currentDay = today.getDate();
        const tomorrowDay = tomorrow.getDate();

        // Busca contas que vencem hoje ou amanhã
        const expensesToNotify = await prisma.fixedExpense.findMany({
            where: {
                OR: [
                    { dueDay: currentDay },
                    { dueDay: tomorrowDay }
                ]
            }
        });

        // --- Retornos combinados na Prospecção de prefeituras ---
        // O gestor marca "retornar em <data>" no funil; o KPI da tela mostra os
        // vencidos, mas só para quem abrir a tela. Aqui o lembrete vira push no
        // mesmo ciclo das contas (12/12h): retornos de HOJE ou atrasados, de
        // municípios ainda em jogo (fechado/descartado não recebem lembrete).
        let retornosProspeccao = [];
        try {
            const fimDeHoje = new Date();
            fimDeHoje.setHours(23, 59, 59, 999);
            retornosProspeccao = await prisma.prospeccaoPrefeitura.findMany({
                where: {
                    proximoContato: { lte: fimDeHoje },
                    status: { notIn: ['fechado', 'descartado'] }
                },
                orderBy: { proximoContato: 'asc' },
                take: 20
            });
        } catch (e) {
            console.error('Erro ao buscar retornos de prospecção:', e.message);
        }

        if (expensesToNotify.length === 0 && retornosProspeccao.length === 0) return;

        const subscriptions = await prisma.pushSubscription.findMany();

        if (retornosProspeccao.length > 0 && subscriptions.length > 0) {
            const nomes = retornosProspeccao.slice(0, 3).map(r => r.nome);
            const extra = retornosProspeccao.length > 3 ? ` e mais ${retornosProspeccao.length - 3}` : '';
            const payloadProspec = JSON.stringify({
                title: retornosProspeccao.length === 1
                    ? '📞 Retorno de prospecção combinado para hoje'
                    : `📞 ${retornosProspeccao.length} retornos de prospecção vencendo`,
                body: nomes.join(', ') + extra,
                url: '/Prospeccao-Prefeituras.html'
            });
            for (const sub of subscriptions) {
                try {
                    await webpush.sendNotification(
                        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
                        payloadProspec
                    );
                } catch (err) {
                    if (err.statusCode === 410 || err.statusCode === 404 || err.statusCode === 403) {
                        try { await prisma.pushSubscription.delete({ where: { id: sub.id } }); } catch (e) { /* já foi */ }
                    }
                }
            }
        }

        for (const expense of expensesToNotify) {
            const isToday = expense.dueDay === currentDay;
            const title = isToday ? '⚠️ Conta Vencendo Hoje!' : '📅 Conta Vencendo Amanhã';
            const body = `${expense.description}: R$ ${expense.amount.toFixed(2)}`;
            const url = '/Sistema%20Gest%C3%A3o%20Financeira.html';

            const payload = JSON.stringify({ title, body, url });

            for (const sub of subscriptions) {
                try {
                    await webpush.sendNotification({
                        endpoint: sub.endpoint,
                        keys: {
                            p256dh: sub.p256dh,
                            auth: sub.auth
                        }
                    }, payload);
                } catch (err) {
                    // 410/404: inscrição expirada; 403: chave VAPID antiga (rotação)
                    if (err.statusCode === 410 || err.statusCode === 404 || err.statusCode === 403) {
                        await prisma.pushSubscription.delete({ where: { id: sub.id } });
                    }
                }
            }
        }
    } catch (error) {
        console.error('Erro checkDueDates:', error);
    }
}

// Verifica a cada 12 horas
setInterval(checkDueDatesAndNotify, 12 * 60 * 60 * 1000);
// Executa 1 minuto após iniciar o servidor
setTimeout(checkDueDatesAndNotify, 60000);

// --- BACKUP DIÁRIO AUTOMÁTICO (03:00) ---
cron.schedule('0 3 * * *', async () => {
    console.log('⏰ Executando backup diário automático...');
    await runBackup('cron-diario');
});
// Executa backup 2 minutos após iniciar o servidor
setTimeout(() => runBackup('startup'), 120000);

// --- VARREDURA DIÁRIA DE LICITAÇÕES NO PNCP (09:00 UTC = 06:00 BRT) ---
// Cedo de propósito: o gestor abre a Prospecção de manhã já com os editais do
// dia. Roda longe do backup das 03:00 e do watchdog das 12:00 UTC para os três
// não disputarem CPU/rede do mesmo contêiner.
// A função NUNCA lança: o PNCP passa longos períodos em 504/429, e a data do
// último SUCESSO fica registrada em LicitacaoVarredura para a tela exibir.
const PncpService = require('./services/PncpService');
cron.schedule('0 9 * * *', async () => {
    console.log('⏰ Varredura diária de licitações (PNCP)...');
    const run = await PncpService.varrer({ origem: 'cron' });
    if (run) {
        console.log(`[pncp] ${run.status} — ${run.municipiosOk}/${run.municipiosAlvo} municípios, `
            + `${run.novos} novo(s), ${run.notificados} notificado(s)${run.erro ? ` — ${run.erro}` : ''}`);
    }
});
// Ao subir: fecha varreduras penduradas num restart do Railway (senão a trava
// de "já em andamento" bloquearia o botão manual para sempre) e garante que os
// termos de fábrica existam no banco (idempotente — não mexe no que o gestor
// já editou pela tela).
setTimeout(async () => {
    await PncpService.limparPenduradas();
    await PncpService.semearTermos();
}, 15000);

// --- WATCHDOG DE BACKUP (12:00 UTC = 09:00 BRT) ---
// Roda bem depois do cron das 03:00: se o último backup bem-sucedido tiver
// mais de 26h (ou nunca tiver rodado), alerta os admins por e-mail e push.
cron.schedule('0 12 * * *', async () => {
    console.log('🕵️ Executando watchdogs (backup + varredura de licitações)...');
    const { checkBackupWatchdog, checkVarreduraWatchdog } = require('./services/AlertService');
    await checkBackupWatchdog();
    // Roda 3h depois do cron das 09:00 UTC da varredura: se ela falhou hoje E
    // ontem (>48h sem sucesso), os admins são avisados sem precisar abrir a tela.
    await checkVarreduraWatchdog();
});

// O frontend é servido pelo Firebase Hosting — este backend expõe SOMENTE /api.
// (express.static aqui servia o repositório inteiro, incluindo segredos.)
app.get('/', (req, res) => res.json({ ok: true, service: 'backend-aerofestas' }));

// === [DESATIVADO] WhatsApp AutoSync, Purge e Cleanup ===
// Módulo WhatsApp desconectado - será desenvolvido em sistema paralelo
// AutoSync, purgeOldMessages e cleanup de grupo foram desativados

// --- ERROR HANDLER GLOBAL (sempre por último) ---
app.use(errorHandler);

// --- Safety nets ao nível do processo ---
installProcessHandlers();

app.listen(PORT, () => {
    console.log(`🚀 Servidor rodando na porta ${PORT}`);
});