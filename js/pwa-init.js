/**
 * PWA Init - Sistema Operante Aero Festas v1.0.0
 * Gerencia o Service Worker e atualizações forçadas via GitHub/Servidor
 */

if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('sw.js')
            .then((registration) => {
                console.log('✅ PWA: Service Worker registrado com sucesso:', registration.scope);

                // Detecta se há uma nova versão aguardando
                registration.addEventListener('updatefound', () => {
                    const newWorker = registration.installing;
                    newWorker.addEventListener('statechange', () => {
                        if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                            console.log('🔄 PWA: Nova atualização disponível!');
                            // O SW já chama skipWaiting() no install,
                            // então o evento 'controllerchange' será disparado abaixo.
                        }
                    });
                });

                // Checagem agressiva de updates:
                //   1) Imediatamente após registrar
                //   2) A cada 60s enquanto a aba estiver visível
                //   3) Sempre que a aba ganha visibilidade ou foco (volta do background)
                const checkForUpdates = () => {
                    registration.update().catch(err => {
                        console.warn('PWA: falha ao checar update:', err);
                    });
                };

                checkForUpdates();
                setInterval(() => {
                    if (document.visibilityState === 'visible') checkForUpdates();
                }, 60000);
                document.addEventListener('visibilitychange', () => {
                    if (document.visibilityState === 'visible') checkForUpdates();
                });
                window.addEventListener('focus', checkForUpdates);
                window.addEventListener('online', checkForUpdates);
            })
            .catch((error) => {
                console.error('❌ PWA: Erro ao registrar Service Worker:', error);
            });
    });

    // Evento para capturar o prompt de instalação
    let deferredPrompt;
    window.addEventListener('beforeinstallprompt', (e) => {
        // Impede que o mini-infobar apareça no mobile
        e.preventDefault();
        // Guarda o evento para ser disparado depois
        deferredPrompt = e;
        console.log('📱 PWA: Prompt de instalação capturado');

        // Opcional: Mostrar um botão de instalação personalizado
        showInstallPromotion();
    });

    window.addEventListener('appinstalled', (event) => {
        console.log('🎉 PWA: Aplicativo instalado com sucesso!');
        deferredPrompt = null;
        // Esconde o botão de instalação se ele estiver visível
        const installBtn = document.getElementById('pwa-install-btn');
        if (installBtn) installBtn.style.display = 'none';
    });

    // Evento crucial: Disparado quando o novo Service Worker assume o controle
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!refreshing) {
            refreshing = true;
            console.log('🚀 PWA: Forçando atualização para a nova versão...');

            // Exibe um aviso rápido antes de recarregar (opcional, mas bom UX)
            showUpdateToast();

            setTimeout(() => {
                window.location.reload();
            }, 1500);
        }
    });
}

function showInstallPromotion() {
    // Só mostra se ainda não existir o botão
    if (document.getElementById('pwa-install-btn')) return;

    const btn = document.createElement('button');
    btn.id = 'pwa-install-btn';
    btn.innerHTML = '<i class="fas fa-download mr-2"></i>Instalar App';
    btn.style.cssText = `
        position: fixed;
        top: 20px;
        right: 20px;
        background: #4f46e5;
        color: white;
        padding: 10px 20px;
        border-radius: 50px;
        box-shadow: 0 4px 15px rgba(0,0,0,0.2);
        z-index: 9999;
        font-family: sans-serif;
        font-weight: bold;
        border: none;
        cursor: pointer;
        display: flex;
        align-items: center;
        animation: slideDownPWA 0.5s ease-out;
    `;

    btn.addEventListener('click', async () => {
        if (!deferredPrompt) return;

        // Mostra o prompt nativo
        deferredPrompt.prompt();

        // Aguarda a resposta do usuário
        const { outcome } = await deferredPrompt.userChoice;
        console.log(`User response to the install prompt: ${outcome}`);

        // Limpa o prompt
        deferredPrompt = null;
        btn.style.display = 'none';
    });

    const style = document.createElement('style');
    style.textContent = `
        @keyframes slideDownPWA {
            from { transform: translateY(-120%); opacity: 0; }
            to { transform: translateY(0); opacity: 1; }
        }
    `;
    document.head.appendChild(style);
    document.body.appendChild(btn);
}

function showUpdateToast() {
    const toast = document.createElement('div');
    toast.style.cssText = `
        position: fixed;
        bottom: 20px;
        right: 20px;
        background: #4f46e5;
        color: white;
        padding: 15px 25px;
        border-radius: 12px;
        box-shadow: 0 10px 25px rgba(0,0,0,0.2);
        z-index: 10000;
        font-family: sans-serif;
        font-weight: bold;
        display: flex;
        align-items: center;
        gap: 10px;
        animation: slideInPWA 0.5s ease-out;
    `;

    toast.innerHTML = `
        <i class="fas fa-sync fa-spin"></i>
        <span>Atualizando para a nova versão...</span>
    `;

    const style = document.createElement('style');
    style.textContent = `
        @keyframes slideInPWA {
            from { transform: translateX(120%); opacity: 0; }
            to { transform: translateX(0); opacity: 1; }
        }
    `;
    document.head.appendChild(style);
    document.body.appendChild(toast);
}

// Verificação manual de atualização (disparada ao clicar na versão no menu)
window.checkAeroUpdate = async function checkAeroUpdate(triggerEl) {
    const prevHtml = triggerEl ? triggerEl.innerHTML : null;
    if (triggerEl) {
        triggerEl.disabled = true;
        triggerEl.innerHTML = '<i class="fas fa-sync fa-spin"></i> Verificando...';
    }
    try {
        if ('serviceWorker' in navigator) {
            const reg = await navigator.serviceWorker.getRegistration();
            if (reg) {
                await reg.update();
                if (reg.installing || reg.waiting) {
                    // controllerchange cuidará do reload assim que o novo SW assumir
                    return;
                }
            }
        }
        // Força recarga limpa da página para garantir que não ficou HTML stale em cache
        window.location.reload();
    } catch (err) {
        console.warn('PWA: falha na verificação manual:', err);
        if (triggerEl) {
            triggerEl.disabled = false;
            triggerEl.innerHTML = prevHtml;
        }
    }
};


// --- Lógica de Notificações Push ---

const VAPID_PUBLIC_KEY = 'BApXGClmoJhKN4UiaP6-6H0oeDfpcwJoazD02aqm-MbPI8Z8fmPfWqJTLUf6tp06bBOT9510DkX-FVkHkkODVMY';

function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding)
        .replace(/\-/g, '+')
        .replace(/_/g, '/');

    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);

    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

async function subscribeUserToPush() {
    try {
        // Só inscreve dispositivos logados — o backend agora exige token
        // e grava o dono da inscrição (push direcionado)
        const token = localStorage.getItem('authToken');
        if (!token) return;

        const registration = await navigator.serviceWorker.ready;

        // Verifica se já existe uma assinatura
        let subscription = await registration.pushManager.getSubscription();

        // Assinatura feita com chave VAPID antiga (rotação) precisa ser refeita
        const desiredKey = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
        if (subscription && subscription.options && subscription.options.applicationServerKey) {
            const currentKey = new Uint8Array(subscription.options.applicationServerKey);
            const sameKey = currentKey.length === desiredKey.length
                && currentKey.every((b, i) => b === desiredKey[i]);
            if (!sameKey) {
                await subscription.unsubscribe();
                subscription = null;
            }
        }

        if (!subscription) {
            // Solicita permissão e cria assinatura
            subscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: desiredKey
            });
        }

        // Envia para o servidor
        const response = await fetch('https://backend-aerofestas-production.up.railway.app/api/notifications/subscribe', {
            method: 'POST',
            body: JSON.stringify(subscription),
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            }
        });

        if (response.ok) {
            console.log('🔔 PWA: Notificações ativadas!');
        }
    } catch (e) {
        console.warn('🔔 PWA: Não foi possível ativar notificações push:', e);
    }
}

// Tenta inscrever o usuário 2 segundos após carregar
// (Dá tempo do SW estar pronto e não interromper o carregamento inicial)
setTimeout(subscribeUserToPush, 2000);
