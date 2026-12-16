// Manter em sincronia com APP_VERSION em js/nav.js
const CACHE_NAME = 'aero-festas-v3.32.4.1';
const SHARED_RECEIPT_CACHE = 'aero-shared-receipt-v1';
const SHARED_RECEIPT_KEY = '/__shared_receipt_file__';

const ASSETS_TO_CACHE = [
    '/',
    '/index.html',
    '/css/landing.css',
    '/js/landing.js',
    '/login.html',
    '/Dashboard.html',
    '/Sistema%20de%20CRM.html',
    '/Sistema%20Gest%C3%A3o%20Financeira.html',
    '/Agenda%20de%20eventos.html',
    '/Equipamentos.html',
    '/Veiculos.html',
    '/Propostas.html',
    '/Configuracoes-Propostas.html',
    '/equipe.html',
    '/admin-monitor.html',
    '/admin.html',
    '/Links-Rastreados.html',
    '/Prospeccao-Prefeituras.html',
    '/profile.html',
    '/register.html',
    '/forgot-password.html',
    '/reset-password.html',
    '/confirm-email.html',
    '/css/tokens.css',
    '/css/aero.css',
    '/js/theme.js',
    '/js/ui.js',
    '/js/nav.js',
    '/js/auth.js',
    '/js/api.js',
    '/js/eventReservations.js',
    '/js/protect.js',
    '/js/pwa-init.js',
    '/js/charts-financeiro.js',
    '/js/charts-init.js',
    '/js/profile.js',
    // Snapshot dos 2.746 municípios de 9 UFs (GO, DF, TO, MG, BA, MT, MS, PI, SP) —
    // população, distância, orçamento e contatos. Dependência de Prospeccao-Prefeituras.html; sem
    // ele no precache a página abre offline mas a lista fica vazia.
    '/js/data/prospeccao-municipios.js',
    // qrcode 1.5.1 vendorizada (o CDN virou 404): é a dependência do botão
    // "Baixar PNG" de Links-Rastreados.html — sem ela no precache, a página
    // abre offline mas a geração do QR quebra.
    '/js/vendor/qrcode.min.js',
    // jsPDF + AutoTable vendorizadas: dependências do botão "Baixar PDF" do
    // relatório de Links-Rastreados.html — mesma razão do qrcode acima.
    '/js/vendor/jspdf.umd.min.js',
    '/js/vendor/jspdf.plugin.autotable.min.js',
    // Chart.js 4.4.1 vendorizada: gráficos do relatório de Links-Rastreados.html
    // (mesma lição do qrcode: CDN sem versão fixada já quebrou produção).
    '/js/vendor/chart.umd.js',
    // qr-code-styling 1.6.0-rc.1 vendorizada: motor dos QRs ESTILIZADOS
    // (pontos arredondados, cores, cantos) de Links-Rastreados.html. Sem ela
    // no precache, offline o modal cai no QR clássico preto e branco.
    '/js/vendor/qr-code-styling.js',
    // jsQR 1.4.0 vendorizada: teste de leitura do QR antes do download — o
    // arquivo vai para gráfica, um QR bonito que não lê é prejuízo irreversível.
    '/js/vendor/jsqr.js',
    // Malha do Brasil por UF (IBGE, vendorizada): mapa "radar de expansão" de
    // Prospeccao-Prefeituras.html — sem ela no precache o mapa some offline.
    '/js/vendor/mapa-brasil-uf.js',
    // Malhas municipais de GO e MG (IBGE, vendorizadas): primeiro nível de zoom
    // do radar e base visual para pintar de verde as cidades visitadas.
    '/js/vendor/mapa-goias-municipios.svg',
    '/js/vendor/mapa-minas-gerais-municipios.svg',
    // Pacifico vendorizada (SIL OFL): fonte cursiva da assinatura "Aero" no QR
    // de Links-Rastreados.html. Mora no projeto (mesma lição do qrcode: CDN em
    // runtime já quebrou produção) e precisa do precache para funcionar offline.
    '/fonts/pacifico.woff2',
    '/manifest.json',
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    '/icons/pwa-desktop.png',
    '/icons/pwa-mobile.png',
    '/Logo_aviao.ico'
    // CDNs externos removidos para evitar erro de CORS no cache inicial
];

// Instalação - Cache inicial
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            console.log('📦 PWA: Cacheando assets essenciais...');
            return cache.addAll(ASSETS_TO_CACHE);
        }).then(() => self.skipWaiting())
    );
});

// Ativação - Limpeza de caches antigos (preserva fila temporária do Share Target)
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((cacheNames) => {
            return Promise.all(
                cacheNames.map((cacheName) => {
                    if (cacheName !== CACHE_NAME && cacheName !== SHARED_RECEIPT_CACHE) {
                        console.log('🗑️ PWA: Removendo cache antigo:', cacheName);
                        return caches.delete(cacheName);
                    }
                })
            );
        }).then(() => self.clients.claim())
    );
});

async function handleSharedReceiptPost(request) {
    try {
        const formData = await request.formData();
        let file = formData.get('comprovante');
        if (!file || typeof file === 'string') {
            for (const [, value] of formData.entries()) {
                if (value && typeof value !== 'string' && typeof value.arrayBuffer === 'function') {
                    file = value;
                    break;
                }
            }
        }

        const title = String(formData.get('title') || '').trim();
        const text = String(formData.get('text') || '').trim();
        const sharedUrl = String(formData.get('url') || '').trim();
        const hint = [title, text, sharedUrl].filter(Boolean).join(' — ').slice(0, 500);

        if (file && typeof file !== 'string') {
            const cache = await caches.open(SHARED_RECEIPT_CACHE);
            const buf = await file.arrayBuffer();
            const headers = new Headers({
                'Content-Type': file.type || 'application/octet-stream',
                'X-File-Name': encodeURIComponent(file.name || 'comprovante'),
                'X-Shared-Hint': encodeURIComponent(hint),
                'X-Shared-At': String(Date.now()),
            });
            await cache.put(SHARED_RECEIPT_KEY, new Response(buf, { headers }));
            return Response.redirect('/Sistema%20Gest%C3%A3o%20Financeira.html?sharedReceipt=1', 303);
        }

        const qs = hint ? `?openReceipt=1&hint=${encodeURIComponent(hint)}` : '?openReceipt=1';
        return Response.redirect(`/Sistema%20Gest%C3%A3o%20Financeira.html${qs}`, 303);
    } catch (err) {
        console.error('❌ PWA Share Target erro:', err);
        return Response.redirect('/Sistema%20Gest%C3%A3o%20Financeira.html?openReceipt=1&shareError=1', 303);
    }
}

// Fetch - Estratégia Stale-While-Revalidate (Apenas recursos locais)
self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);

    // PWA Share Target: "Compartilhar → Aero Festas" envia o comprovante aqui
    if (url.origin === self.location.origin && url.pathname === '/share-receipt') {
        if (request.method === 'POST') {
            event.respondWith(handleSharedReceiptPost(request));
            return;
        }
        event.respondWith(Response.redirect('/Sistema%20Gest%C3%A3o%20Financeira.html?openReceipt=1', 302));
        return;
    }

    // Ignora requisições de API, websockets, extensões e CDNs EXTERNOS
    if (url.pathname.includes('/api/') ||
        url.protocol === 'chrome-extension:' ||
        url.protocol === 'ws:' ||
        url.protocol === 'wss:' ||
        !(url.origin.includes('aerofestaseeventos.com.br') || url.origin.includes('aerofestas.web.app') || url.origin.includes('agenda-aero-festas.web.app'))) {
        // Deixa passar direto para a rede, sem interceptar
        return;
    }

    // Conteúdo dinâmico (/p/*, /propostas/view.html, /e/* e /r/*) — SEMPRE rede,
    // nunca cacheia: o conteúdo depende da API e pode ser editado a qualquer momento.
    // CRÍTICO para /r/: é o redirecionador dos QR Codes IMPRESSOS; se o PWA servisse
    // essa página (ou o destino) do cache, o QR do panfleto viraria link morto.
    if (url.pathname === '/propostas/view.html' || url.pathname.startsWith('/p/') || url.pathname.startsWith('/e/') || url.pathname.startsWith('/r/')) {
        return; // bypass total do SW (propostas, link curto de cadastro /e/<id> e redirecionador de QR /r/<slug>)
    }

    // Apenas para recursos LOCAIS da aplicação
    event.respondWith(
        caches.match(request).then((cachedResponse) => {
            const fetchPromise = fetch(request)
                .then((networkResponse) => {
                    // Cacheia apenas respostas bem-sucedidas
                    if (networkResponse && networkResponse.status === 200) {
                        const responseToCache = networkResponse.clone();
                        caches.open(CACHE_NAME).then((cache) => {
                            cache.put(request, responseToCache);
                        });
                    }
                    return networkResponse;
                })
                .catch(() => {
                    // Offline fallback
                    return cachedResponse || new Response('Offline', {
                        status: 503,
                        statusText: 'Service Unavailable'
                    });
                });

            return cachedResponse || fetchPromise;
        })
    );
});

// Evento de Recebimento de Push
self.addEventListener('push', (event) => {
    let data = { title: 'Aero Festas', body: 'Novidade no sistema!' };

    if (event.data) {
        try {
            data = event.data.json();
        } catch (e) {
            data.body = event.data.text();
        }
    }

    const options = {
        body: data.body,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        data: data.url || '/',
        vibrate: [100, 50, 100],
        actions: [
            { action: 'open', title: 'Ver Agora' }
        ]
    };

    event.waitUntil(
        self.registration.showNotification(data.title, options).then(() => {
            // Notifica clientes abertos para auto-atualização
            if (data.type) {
                return self.clients.matchAll({ type: 'window' }).then(cls => {
                    cls.forEach(c => c.postMessage({ type: data.type }));
                });
            }
        })
    );
});

// Evento de Clique na Notificação
self.addEventListener('notificationclick', (event) => {
    event.notification.close();

    event.waitUntil(
        clients.matchAll({ type: 'window' }).then((clientList) => {
            for (const client of clientList) {
                if (client.url === event.notification.data && 'focus' in client) {
                    return client.focus();
                }
            }
            if (clients.openWindow) {
                return clients.openWindow(event.notification.data);
            }
        })
    );
});
