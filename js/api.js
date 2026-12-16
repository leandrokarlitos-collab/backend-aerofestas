// js/api.js
import { getToken } from './auth.js';

// URL do Backend (Railway)
export const API_BASE_URL = "https://backend-aerofestas-production.up.railway.app";
const BASE_URL = `${API_BASE_URL}/api`;

export const api = {
    // --- LEITURAS (GET) ---

    getBrinquedos: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/toys`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    getClientes: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/clients`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    // --- CRM v3: CLIENTES ---

    getClienteById: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/clients/${id}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    atualizarCliente: async (id, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/clients/${id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            return res.ok ? await res.json() : null;
        } catch (e) { console.error('Erro ao atualizar cliente:', e); return null; }
    },

    criarNotaCliente: async (clientId, text) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/clients/${clientId}/notes`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ text })
            });
            return res.ok ? await res.json() : null;
        } catch (e) { console.error('Erro ao criar nota:', e); return null; }
    },

    deletarNotaCliente: async (noteId) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/clients/notes/${noteId}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok;
        } catch (e) { return false; }
    },

    criarFollowUpCliente: async (clientId, dueDate, note) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/clients/${clientId}/follow-ups`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ dueDate, note })
            });
            return res.ok ? await res.json() : null;
        } catch (e) { console.error('Erro ao criar follow-up:', e); return null; }
    },

    atualizarFollowUpCliente: async (id, done) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/clients/follow-ups/${id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ done })
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    getFollowUpsPendentes: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/clients/follow-ups/pending`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    // Retorno: { ok, status, ...relatório } — relatório: { dryRun, matched, created,
    // fieldsFilled, notesCreated, followUpsCreated, skipped, conflicts } ou { error }
    importarClientesLocais: async (items, dryRun) => {
        try {
            const token = getToken();
            const url = `${BASE_URL}/admin/clients/import-local${dryRun ? '?dryRun=1' : ''}`;
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ items })
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) {
            console.error('Erro ao importar clientes locais:', e);
            return { ok: false, status: 0, error: 'Erro de rede' };
        }
    },

    // Retorno: { ok, status, text? } ou { ok:false, status, error? } (503 = IA não configurada)
    analisarClienteIA: async (payload) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/ai/analyze-client`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(payload)
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) {
            console.error('Erro na análise IA do cliente:', e);
            return { ok: false, status: 0, error: 'Erro de rede' };
        }
    },

    // Geração/chat unificado via Gemini 4 no servidor (Dashboard, Agenda, Financeiro)
    gerarIA: async (payload) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/ai/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(payload)
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) {
            console.error('Erro na geração IA:', e);
            return { ok: false, status: 0, error: 'Erro de rede' };
        }
    },

    // Leitura inteligente de comprovante (foto/print/PDF) via Gemini 4 + upload no Storage
    analisarComprovanteIA: async (file, hint = '', targetHint = '') => {
        try {
            const token = getToken();
            const fd = new FormData();
            fd.append('file', file, file.name || 'comprovante.jpg');
            if (hint && String(hint).trim()) {
                fd.append('hint', String(hint).trim());
            }
            if (targetHint === 'gasto' || targetHint === 'monitor') {
                fd.append('targetHint', targetHint);
            }
            const res = await fetch(`${BASE_URL}/admin/ai/parse-receipt`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` },
                body: fd
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) {
            console.error('Erro ao analisar comprovante com IA:', e);
            return { ok: false, status: 0, error: 'Erro de rede ao enviar o comprovante.' };
        }
    },

    getStatusIA: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/ai/status`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : { configured: false };
        } catch (e) { return { configured: false }; }
    },

    // Token pessoal e endpoint para configurar o Atalho de câmera / compartilhamento no iPhone
    getShortcutConfig: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/ai/shortcut-config`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) {
            return { ok: false, status: 0, error: 'Erro de rede' };
        }
    },

    // Resgata foto/PDF enviado pelo Atalho do iPhone (uso único)
    buscarHandoffComprovante: async (handoffId) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/ai/share-handoff/${encodeURIComponent(handoffId)}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (!res.ok) {
                const json = await res.json().catch(() => ({}));
                return { ok: false, status: res.status, error: json.error || 'Comprovante expirado.' };
            }
            const blob = await res.blob();
            const fileName = decodeURIComponent(res.headers.get('X-File-Name') || 'foto-comprovante.jpg');
            const hint = decodeURIComponent(res.headers.get('X-Shared-Hint') || '');
            const target = res.headers.get('X-Shared-Target') || '';
            const file = new File([blob], fileName, { type: res.headers.get('Content-Type') || blob.type || 'image/jpeg' });
            return { ok: true, file, hint, target };
        } catch (e) {
            return { ok: false, status: 0, error: 'Erro de rede ao carregar foto do Atalho.' };
        }
    },

    // Criação (POST / existente): grava os campos básicos { name, phone, address, cpf }
    criarCliente: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/clients`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            return res.ok ? await res.json() : null;
        } catch (e) { console.error('Erro ao criar cliente:', e); return null; }
    },

    // Exclusão (DELETE /:id existente) — cascade apaga notas e follow-ups
    deletarCliente: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/clients/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { console.error('Erro ao deletar cliente:', e); return null; }
    },

    getEventos: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/events-full`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    getEventoPorCodigo: async (code) => {
        try {
            const cleaned = String(code || '').trim().replace(/^#+/, '').trim();
            if (!cleaned) return null;
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/events/by-code/${encodeURIComponent(cleaned)}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    getEmpresas: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/companies`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) {
            console.error('Erro ao buscar empresas:', e);
            return [];
        }
    },

    // 💰 FINANCEIRO (Extrato)
    getTransacoes: async () => {
        try {
            const token = getToken();
            if (!token) return [];
            const res = await fetch(`${BASE_URL}/finance/transactions`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (error) {
            console.error("Erro API Transações:", error);
            return [];
        }
    },

    // 📊 DASHBOARD FINANCEIRO
    getFinanceiro: async (mes, ano) => {
        try {
            const token = getToken();
            if (!token) return null;
            const query = mes && ano ? `?month=${mes}&year=${ano}` : '';
            const res = await fetch(`${BASE_URL}/finance/dashboard${query}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (error) { return null; }
    },

    // 🏦 CONTAS BANCÁRIAS
    getContas: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/accounts`, { headers: { 'Authorization': `Bearer ${token}` } });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    // 📅 CONTAS FIXAS (CADASTROS)
    getContasFixas: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/fixed-expenses`, { headers: { 'Authorization': `Bearer ${token}` } });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    // 🏷️ CATEGORIAS DE GASTOS
    getCategoriasGastos: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/categories/expenses`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    // 🏷️ CATEGORIAS DE CONTAS FIXAS
    getCategoriasFixas: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/categories/fixed`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    // --- ESCRITAS (POST/DELETE) ---

    // Salvar Brinquedo
    salvarBrinquedo: async (brinquedo) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/toys`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(brinquedo)
            });
            return res.ok ? await res.json() : null;
        } catch (error) { console.error('Erro ao salvar brinquedo:', error); return null; }
    },

    // Deletar Brinquedo
    // Retorno: { ok, status, success?, error?, details? }
    // - 200: { ok: true, status: 200, success: true }
    // - 409: { ok: false, status: 409, error: "...", details: { scheduledEvents: [...] } }
    deletarBrinquedo: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/toys/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (error) {
            console.error('Erro ao deletar brinquedo:', error);
            return { ok: false, status: 0, error: 'Erro de rede' };
        }
    },

    // --- BRINQUEDOS: ESTADO POR UNIDADE ---

    atualizarEstadoUnidade: async (toyId, unitId, payload) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/toys/${toyId}/units/${unitId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(payload)
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (error) {
            console.error('Erro ao atualizar estado da unidade:', error);
            return { ok: false, error: 'Erro de rede' };
        }
    },

    // --- BRINQUEDOS: BANCO DE FOTOS ---

    adicionarFotoToy: async (toyId, url) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/toys/${toyId}/photos`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ url })
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (error) {
            console.error('Erro ao adicionar foto:', error);
            return { ok: false, error: 'Erro de rede' };
        }
    },

    removerFotoToy: async (toyId, photoId) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/toys/${toyId}/photos/${photoId}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok;
        } catch (error) {
            console.error('Erro ao remover foto:', error);
            return false;
        }
    },

    definirFotoPrincipalToy: async (toyId, photoId) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/toys/${toyId}/photos/${photoId}/primary`, {
                method: 'PUT',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok;
        } catch (error) {
            console.error('Erro ao definir foto principal:', error);
            return false;
        }
    },

    // --- BRINQUEDOS: DIÁRIO DE MANUTENÇÕES ---

    getManutencoesToy: async (toyId) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/toys/${toyId}/maintenances`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    salvarManutencaoToy: async (toyId, payload) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/toys/${toyId}/maintenances`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(payload)
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (error) {
            console.error('Erro ao salvar manutenção:', error);
            return { ok: false, error: 'Erro de rede' };
        }
    },

    removerManutencaoToy: async (toyId, maintenanceId) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/toys/${toyId}/maintenances/${maintenanceId}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok;
        } catch (error) {
            console.error('Erro ao remover manutenção:', error);
            return false;
        }
    },

    /**
     * Faz upload de fotos do celular/galeria para o Firebase Storage via backend.
     * Aceita 1..12 arquivos (Blob/File). Chama onProgress(percent) durante o upload (0..100).
     * @param eventId opcional — vincula as fotos a um evento específico (para mostrar origem na galeria)
     * Retorna { ok, status, data?, error? }.
     */
    uploadFotosToy: (toyId, files, onProgress, eventId = null) => {
        return new Promise((resolve) => {
            try {
                const token = getToken();
                const fd = new FormData();
                for (const f of files) {
                    fd.append('files', f, f.name || 'foto.jpg');
                }
                if (eventId != null) fd.append('eventId', String(eventId));
                const xhr = new XMLHttpRequest();
                xhr.open('POST', `${BASE_URL}/admin/toys/${toyId}/photos/upload`);
                xhr.setRequestHeader('Authorization', `Bearer ${token}`);
                xhr.upload.addEventListener('progress', (ev) => {
                    if (typeof onProgress === 'function' && ev.lengthComputable) {
                        onProgress(Math.round((ev.loaded / ev.total) * 100));
                    }
                });
                xhr.addEventListener('load', () => {
                    let json = {};
                    try { json = JSON.parse(xhr.responseText || '{}'); } catch (_) { /* */ }
                    resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, ...json });
                });
                xhr.addEventListener('error', () => {
                    resolve({ ok: false, status: 0, error: 'Erro de rede' });
                });
                xhr.addEventListener('abort', () => {
                    resolve({ ok: false, status: 0, error: 'Upload cancelado' });
                });
                xhr.send(fd);
            } catch (error) {
                console.error('Erro ao iniciar upload:', error);
                resolve({ ok: false, error: 'Erro ao iniciar upload' });
            }
        });
    },

    /**
     * Anexa/substitui o contrato de um evento (arquivo PDF/imagem/Word).
     * Retorna { ok, status, data?, error? }.
     */
    uploadContrato: (eventId, file, onProgress) => {
        return new Promise((resolve) => {
            try {
                const token = getToken();
                const fd = new FormData();
                fd.append('file', file, file.name || 'contrato');
                const xhr = new XMLHttpRequest();
                xhr.open('POST', `${BASE_URL}/admin/events/${eventId}/contract`);
                xhr.setRequestHeader('Authorization', `Bearer ${token}`);
                xhr.upload.addEventListener('progress', (ev) => {
                    if (typeof onProgress === 'function' && ev.lengthComputable) {
                        onProgress(Math.round((ev.loaded / ev.total) * 100));
                    }
                });
                xhr.addEventListener('load', () => {
                    let json = {};
                    try { json = JSON.parse(xhr.responseText || '{}'); } catch (_) { /* */ }
                    resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, ...json });
                });
                xhr.addEventListener('error', () => resolve({ ok: false, status: 0, error: 'Erro de rede' }));
                xhr.addEventListener('abort', () => resolve({ ok: false, status: 0, error: 'Upload cancelado' }));
                xhr.send(fd);
            } catch (error) {
                console.error('Erro ao iniciar upload do contrato:', error);
                resolve({ ok: false, error: 'Erro ao iniciar upload' });
            }
        });
    },

    // Remove o contrato anexado de um evento.
    removerContrato: async (eventId) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/events/${eventId}/contract`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : { success: false };
        } catch (error) { console.error('Erro ao remover contrato:', error); return { success: false }; }
    },

    // Marca como conferido o pedido de alteração de data/horário feito pelo cliente no link.
    confirmarAlteracaoCliente: async (eventId) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/events/${eventId}/change-note`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : { success: false };
        } catch (error) { console.error('Erro ao confirmar alteração do cliente:', error); return { success: false }; }
    },

    // Salvar Empresa
    salvarEmpresa: async (empresa) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/companies`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(empresa)
            });
            return res.ok ? await res.json() : null;
        } catch (error) { console.error('Erro ao salvar empresa:', error); return null; }
    },

    // Deletar Empresa
    deletarEmpresa: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/companies/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (error) { console.error('Erro ao deletar empresa:', error); return null; }
    },

    // Salvar Evento
    salvarEvento: async (evento) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/events`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(evento)
            });
            if (!res.ok) {
                const errorData = await res.json().catch(() => ({}));
                console.error('Erro API ao salvar evento:', res.status, errorData);
                return { success: false, status: res.status, error: errorData.error || 'Erro ao salvar evento' };
            }
            return await res.json();
        } catch (error) {
            console.error('Erro de rede ao salvar evento:', error);
            return { success: false, status: 0, error: 'Erro de rede ao salvar evento' };
        }
    },

    // ============ FROTA DE VEÍCULOS ============
    getVeiculos: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/vehicles`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) {
            console.error('Erro ao buscar veículos:', e);
            return [];
        }
    },

    salvarVeiculo: async (veiculo) => {
        try {
            const token = getToken();
            const isUpdate = veiculo && veiculo.id != null && veiculo.id !== '';
            const url = isUpdate ? `${BASE_URL}/admin/vehicles/${veiculo.id}` : `${BASE_URL}/admin/vehicles`;
            const method = isUpdate ? 'PUT' : 'POST';
            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(veiculo)
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (error) {
            console.error('Erro ao salvar veículo:', error);
            return { ok: false, status: 0, error: 'Erro de rede' };
        }
    },

    deletarVeiculo: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/vehicles/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (error) {
            console.error('Erro ao excluir veículo:', error);
            return { ok: false, status: 0, error: 'Erro de rede' };
        }
    },

    // ============ ROTAS LOGÍSTICAS DA AGENDA ============
    getRotas: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/event-routes`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) {
            console.error('Erro ao buscar rotas:', e);
            return [];
        }
    },

    criarRota: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/event-routes`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) {
            console.error('Erro ao criar rota:', e);
            return { ok: false, status: 0, error: 'Erro de rede' };
        }
    },

    atualizarRota: async (id, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/event-routes/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) {
            console.error('Erro ao atualizar rota:', e);
            return { ok: false, status: 0, error: 'Erro de rede' };
        }
    },

    deletarRota: async (id, clearTravel = true) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/event-routes/${id}?clearTravel=${clearTravel ? '1' : '0'}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) {
            console.error('Erro ao excluir rota:', e);
            return { ok: false, status: 0, error: 'Erro de rede' };
        }
    },

    // Salvar a ESCALA de um evento (chamada dedicada, independente do save do evento).
    // Retorna a lista de alocações gravadas (com nome do monitor) ou null em erro.
    salvarEscala: async (eventoId, assignments) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/events/${eventoId}/assignments`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ assignments: assignments || [] })
            });
            if (!res.ok) { console.error('Erro ao salvar escala:', res.status); return null; }
            const json = await res.json();
            return json.data || [];
        } catch (e) { console.error('Erro de rede ao salvar escala:', e); return null; }
    },

    // Deletar Evento
    deletarEvento: async (eventoId) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/events/${eventoId}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (error) {
            console.error('Erro ao deletar evento:', error);
            throw error;
        }
    },

    // ============ PROPOSTAS ============
    listarPropostas: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/propostas`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { console.error('Erro ao listar propostas:', e); return []; }
    },

    getProposta: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/propostas/${id}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    criarProposta: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/propostas`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                console.error('Erro API ao salvar proposta:', res.status, err);
                return { success: false, error: err.error || 'Erro ao salvar' };
            }
            return await res.json();
        } catch (e) { return { success: false, error: 'Erro de rede' }; }
    },

    atualizarProposta: async (id, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/propostas/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                return { success: false, error: err.error || 'Erro ao atualizar' };
            }
            return await res.json();
        } catch (e) { return { success: false, error: 'Erro de rede' }; }
    },

    duplicarProposta: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/propostas/${id}/duplicate`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    deletarProposta: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/propostas/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok;
        } catch (e) { return false; }
    },

    uploadCapaProposta: (propostaId, file, onProgress) => {
        return new Promise((resolve) => {
            try {
                const token = getToken();
                const fd = new FormData();
                fd.append('image', file, file.name || 'capa.jpg');
                const xhr = new XMLHttpRequest();
                xhr.open('POST', `${BASE_URL}/admin/propostas/${propostaId}/og-upload`);
                xhr.setRequestHeader('Authorization', `Bearer ${token}`);
                if (typeof onProgress === 'function') {
                    xhr.upload.addEventListener('progress', (ev) => {
                        if (ev.lengthComputable) onProgress(Math.round((ev.loaded / ev.total) * 100));
                    });
                }
                xhr.addEventListener('load', () => {
                    let json = {};
                    try { json = JSON.parse(xhr.responseText || '{}'); } catch (_) { /* */ }
                    resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, ...json });
                });
                xhr.addEventListener('error', () => resolve({ ok: false, status: 0, error: 'Erro de rede' }));
                xhr.send(fd);
            } catch (error) { resolve({ ok: false, error: 'Erro ao iniciar upload' }); }
        });
    },

    // ============ TEMPLATES DE PROPOSTA ============
    listarTemplatesProposta: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/proposta-templates`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    getTemplateProposta: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/proposta-templates/${id}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    getTemplatePropostaDefault: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/proposta-templates/default`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    salvarTemplateProposta: async (dados) => {
        try {
            const token = getToken();
            const url = dados.id
                ? `${BASE_URL}/admin/proposta-templates/${dados.id}`
                : `${BASE_URL}/admin/proposta-templates`;
            const method = dados.id ? 'PUT' : 'POST';
            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                return { success: false, error: err.error || 'Erro ao salvar template' };
            }
            return await res.json();
        } catch (e) { return { success: false, error: 'Erro de rede' }; }
    },

    definirTemplatePadrao: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/proposta-templates/${id}/set-default`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    deletarTemplateProposta: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/proposta-templates/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                return { success: false, error: err.error || 'Erro ao deletar template' };
            }
            return { success: true };
        } catch (e) { return { success: false, error: 'Erro de rede' }; }
    },

    uploadCapaTemplate: (templateId, file, onProgress) => {
        return new Promise((resolve) => {
            try {
                const token = getToken();
                const fd = new FormData();
                fd.append('image', file, file.name || 'capa.jpg');
                const xhr = new XMLHttpRequest();
                xhr.open('POST', `${BASE_URL}/admin/proposta-templates/${templateId}/og-upload`);
                xhr.setRequestHeader('Authorization', `Bearer ${token}`);
                if (typeof onProgress === 'function') {
                    xhr.upload.addEventListener('progress', (ev) => {
                        if (ev.lengthComputable) onProgress(Math.round((ev.loaded / ev.total) * 100));
                    });
                }
                xhr.addEventListener('load', () => {
                    let json = {};
                    try { json = JSON.parse(xhr.responseText || '{}'); } catch (_) { /* */ }
                    resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, ...json });
                });
                xhr.addEventListener('error', () => resolve({ ok: false, status: 0, error: 'Erro de rede' }));
                xhr.send(fd);
            } catch (error) { resolve({ ok: false, error: 'Erro ao iniciar upload' }); }
        });
    },

    // Salvar Gasto/Transação
    salvarTransacao: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/transactions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) { return false; }
    },
    // Atualizar Gasto/Transação
    atualizarTransacao: async (id, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/transactions/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) { return false; }
    },

    // Salvar Conta Bancária
    salvarConta: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/accounts`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) { return false; }
    },
    // Atualizar Conta Bancária
    atualizarConta: async (id, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/accounts/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) { return false; }
    },

    // Salvar Conta Fixa
    salvarContaFixa: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/fixed-expenses`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) { return false; }
    },
    // Atualizar Conta Fixa
    atualizarContaFixa: async (id, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/fixed-expenses/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) { return false; }
    },

    // Salvar Categoria de Gasto
    salvarCategoriaGasto: async (nome) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/categories/expenses`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ name: nome })
            });
            return res.ok;
        } catch (e) { return false; }
    },
    // Atualizar Categoria de Gasto
    atualizarCategoriaGasto: async (id, nome) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/categories/expenses/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ name: nome })
            });
            return res.ok;
        } catch (e) { return false; }
    },

    // Salvar Categoria de Conta Fixa
    salvarCategoriaFixa: async (nome) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/categories/fixed`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ name: nome })
            });
            return res.ok;
        } catch (e) { return false; }
    },
    // Atualizar Categoria de Conta Fixa
    atualizarCategoriaFixa: async (id, nome) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/categories/fixed/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ name: nome })
            });
            return res.ok;
        } catch (e) { return false; }
    },

    // Excluir Item Genérico
    deletarItem: async (id, tipo) => {
        // tipo: 'transactions', 'accounts', 'fixed-expenses', 'categories-expenses', 'categories-fixed'
        try {
            const token = getToken();
            await fetch(`${BASE_URL}/finance/${tipo}/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return true;
        } catch (e) { return false; }
    },

    // --- MONITORES ---

    getMonitores: async (page = 1, limit = 50) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/monitores?page=${page}&limit=${limit}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) {
            console.error("Erro ao buscar monitores:", e);
            return [];
        }
    },

    getMonitorById: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/monitores/${id}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) {
            console.error("Erro ao buscar detalhes do monitor:", e);
            return null;
        }
    },

    salvarMonitor: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/monitores`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao salvar monitor:", e);
            return false;
        }
    },

    atualizarMonitor: async (id, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/monitores/${id}`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao atualizar monitor:", e);
            return false;
        }
    },

    deletarMonitor: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/monitores/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao deletar monitor:", e);
            return false;
        }
    },

    alternarStatusMonitor: async (id, status, extra = {}) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/monitores/${id}/status`, {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                // extra pode conter statusMotivo e ocorrencias (classificação completa)
                body: JSON.stringify({ status, ...extra })
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao alterar status do monitor:", e);
            return false;
        }
    },

    // Acesso ao app do monitor (F1): aprovar | bloquear | reativar.
    // Devolve { monitor, appLink, emailEnviado } ou null em erro.
    alterarAcessoMonitor: async (id, action) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/monitores/${id}/acesso`, {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ action })
            });
            return res.ok ? await res.json() : null;
        } catch (e) {
            console.error("Erro ao alterar acesso do monitor:", e);
            return null;
        }
    },

    // Gera senha temporária para o monitor (devolvida uma única vez).
    // Devolve { senhaTemporaria, acessoStatus, appLink } ou null em erro.
    resetarSenhaMonitor: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/monitores/${id}/reset-senha`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) {
            console.error("Erro ao resetar senha do monitor:", e);
            return null;
        }
    },

    // --- DESEMPENHO ---

    salvarDesempenho: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/desempenho`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao salvar desempenho:", e);
            return false;
        }
    },

    // --- PAGAMENTOS DE MONITORES ---

    // Custos consolidados de um evento (gastos vinculados + monitores + locações + entrada)
    getCustosEvento: async (eventoId) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/event-costs/${encodeURIComponent(eventoId)}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) {
            console.error("Erro ao buscar custos do evento:", e);
            return null;
        }
    },

    getPagamentosMonitores: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/pagamentos-monitores`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) {
            console.error("Erro ao buscar pagamentos:", e);
            return [];
        }
    },

    salvarPagamentoMonitor: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/pagamentos-monitores`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao salvar pagamento:", e);
            return false;
        }
    },

    atualizarPagamentoMonitor: async (id, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/pagamentos-monitores/${id}`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao atualizar pagamento:", e);
            return false;
        }
    },

    deletarPagamentoMonitor: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/pagamentos-monitores/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao deletar pagamento:", e);
            return false;
        }
    },

    // Vincula diárias avulsas (monitorId null) a um monitor. Retorna { transferidos } ou null.
    transferirPagamentosAvulsos: async (monitorId, ids) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/pagamentos-monitores/transferir`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ monitorId, ids })
            });
            return res.ok ? await res.json() : null;
        } catch (e) {
            console.error("Erro ao transferir diárias avulsas:", e);
            return null;
        }
    },

    // --- FUNCIONÁRIOS ---

    getFuncionarios: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/funcionarios`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) {
            console.error("Erro ao buscar funcionários:", e);
            return [];
        }
    },

    salvarFuncionario: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/funcionarios`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao salvar funcionário:", e);
            return false;
        }
    },

    atualizarFuncionario: async (id, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/funcionarios/${id}`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao atualizar funcionário:", e);
            return false;
        }
    },

    deletarFuncionario: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/funcionarios/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao deletar funcionário:", e);
            return false;
        }
    },

    // --- FAIXAS DE COMISSÃO ---

    getFaixasComissao: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/faixas-comissao`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) {
            console.error("Erro ao buscar faixas:", e);
            return [];
        }
    },

    salvarFaixaComissao: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/faixas-comissao`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(dados)
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao salvar faixa:", e);
            return false;
        }
    },

    deletarFaixaComissao: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/finance/faixas-comissao/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok;
        } catch (e) {
            console.error("Erro ao deletar faixa:", e);
            return false;
        }
    },

    // --- TAREFAS (CLOUD) ---
    getTasks: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/tasks`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    salvarTarefa: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/tasks`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    atualizarTarefa: async (id, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/tasks/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    deletarTarefa: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/tasks/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok;
        } catch (e) { return false; }
    },

    // --- PLANO DIÁRIO (CLOUD) ---
    getDailyPlanHistory: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/daily-plans/history/all`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : {};
        } catch (e) { return {}; }
    },

    getDailyPlan: async (date) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/daily-plans/${date}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    salvarPlanoDiario: async (date, content) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/daily-plans`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ date, content })
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    // --- WHATSAPP ---

    getWhatsAppInstances: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/whatsapp/instances`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    getWhatsAppConversations: async (instanceName, search = '') => {
        try {
            const token = getToken();
            let url = `${BASE_URL}/whatsapp/conversations?`;
            if (instanceName) url += `instance=${encodeURIComponent(instanceName)}&`;
            if (search) url += `search=${encodeURIComponent(search)}`;
            const res = await fetch(url, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    getWhatsAppMessages: async (conversationId, limit = 50, before = '') => {
        try {
            const token = getToken();
            let url = `${BASE_URL}/whatsapp/conversations/${conversationId}/messages?limit=${limit}`;
            if (before) url += `&before=${encodeURIComponent(before)}`;
            const res = await fetch(url, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    sendWhatsAppMessage: async (instanceName, conversationId, text) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/whatsapp/send`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ instanceName, conversationId, text })
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    getWhatsAppUnreadCount: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/whatsapp/unread-count`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : { total: 0, instances: [] };
        } catch (e) { return { total: 0, instances: [] }; }
    },

    markWhatsAppRead: async (conversationId) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/whatsapp/conversations/${conversationId}/read`, {
                method: 'PUT',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok;
        } catch (e) { return false; }
    },

    pollWhatsApp: async (instance, since, conversationId) => {
        try {
            const token = getToken();
            const params = new URLSearchParams({ instance });
            if (since) params.set('since', since);
            if (conversationId) params.set('conversationId', conversationId);
            const res = await fetch(`${BASE_URL}/whatsapp/poll?${params}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    // --- BACKUP ---

    getBackupFull: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/backup/full`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) {
            console.error("Erro ao gerar backup:", e);
            return null;
        }
    },

    getBackupStatus: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/backup/status`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    runBackup: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/backup/run`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) {
            console.error("Erro ao executar backup:", e);
            return null;
        }
    },

    getBackupHistory: async (limit = 30) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/backup/history?limit=${limit}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) { return []; }
    },

    getBackupFiles: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/backup/files`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    getBackupDownloadUrl: async (path) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/backup/download?path=${encodeURIComponent(path)}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    // ============ LINKS RASTREADOS (QR) ============
    // Encurtador próprio: o QR impresso aponta para /r/<slug> e o destino
    // é editável aqui, sem reimprimir material.

    listarLinksRastreados: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/tracked-links`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            // null em erro (≠ [] lista vazia): o painel precisa distinguir
            // "a API caiu" de "não existe nenhum link" — antes os dois casos
            // viravam o mesmo [] e a falha aparecia como lista vazia legítima.
            return res.ok ? await res.json() : null;
        } catch (e) { console.error('Erro ao listar links rastreados:', e); return null; }
    },

    getLinkRastreado: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/tracked-links/${id}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    // Retorno: { ok, status, ...json } — 409 quando o slug já existe
    criarLinkRastreado: async (dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/tracked-links`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) { return { ok: false, status: 0, error: 'Erro de rede' }; }
    },

    atualizarLinkRastreado: async (id, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/tracked-links/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) { return { ok: false, status: 0, error: 'Erro de rede' }; }
    },

    deletarLinkRastreado: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/tracked-links/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok;
        } catch (e) { return false; }
    },

    getAnalyticsLink: async (id, from, to) => {
        try {
            const token = getToken();
            const qs = new URLSearchParams();
            if (from) qs.set('from', from);
            if (to) qs.set('to', to);
            const suffix = qs.toString() ? `?${qs.toString()}` : '';
            const res = await fetch(`${BASE_URL}/admin/tracked-links/${id}/analytics${suffix}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { console.error('Erro ao buscar analytics do link:', e); return null; }
    },

    // opts: { limit, offset, from, to } → { total, items }
    getHitsLink: async (id, opts = {}) => {
        try {
            const token = getToken();
            const qs = new URLSearchParams();
            if (opts.limit != null) qs.set('limit', opts.limit);
            if (opts.offset != null) qs.set('offset', opts.offset);
            if (opts.from) qs.set('from', opts.from);
            if (opts.to) qs.set('to', opts.to);
            const suffix = qs.toString() ? `?${qs.toString()}` : '';
            const res = await fetch(`${BASE_URL}/admin/tracked-links/${id}/hits${suffix}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    // Visão geral de TODAS as campanhas no período:
    // { totals, ranking, byDay, truncado, amostraDe } | null em erro (≠ objeto
    // zerado: o painel precisa distinguir "a API caiu" de "ninguém escaneou").
    getOverviewLinks: async (from, to) => {
        try {
            const token = getToken();
            const qs = new URLSearchParams();
            if (from) qs.set('from', from);
            if (to) qs.set('to', to);
            const suffix = qs.toString() ? `?${qs.toString()}` : '';
            const res = await fetch(`${BASE_URL}/admin/tracked-links/overview${suffix}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { console.error('Erro ao buscar a visão geral dos links:', e); return null; }
    },

    // Retorna o Blob do CSV (quem chama monta o download com URL.createObjectURL)
    exportarHitsLinkCSV: async (id, from, to) => {
        try {
            const token = getToken();
            const qs = new URLSearchParams();
            if (from) qs.set('from', from);
            if (to) qs.set('to', to);
            const suffix = qs.toString() ? `?${qs.toString()}` : '';
            const res = await fetch(`${BASE_URL}/admin/tracked-links/${id}/export${suffix}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.blob() : null;
        } catch (e) { console.error('Erro ao exportar CSV do link:', e); return null; }
    },

    // ============ PROSPECÇÃO (PREFEITURAS GO + UFs VIZINHAS) ============
    // Funil de contato com secretarias de assistência social; os dados-base
    // dos municípios são snapshot estático (js/data/prospeccao-municipios.js)
    // e aqui trafega só o andamento (status + anotação).

    listarProspeccao: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/prospeccao`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            // null em erro (≠ [] vazio): a página precisa distinguir "API fora
            // do ar" (bloqueia edição) de "nenhum andamento registrado ainda".
            return res.ok ? await res.json() : null;
        } catch (e) { console.error('Erro ao listar prospecção:', e); return null; }
    },

    salvarProspeccao: async (cod, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/prospeccao/${cod}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) { return { ok: false, status: 0, error: 'Erro de rede' }; }
    },

    // --- Licitações abertas (varredura diária do PNCP) ---
    // Estes editais vêm do BANCO, não do snapshot: "aberto agora" é derivado do
    // prazo de encerramento, então edital vencido some sozinho da tela.

    listarLicitacoes: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/prospeccao/licitacoes`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            // null em erro (≠ lista vazia): a tela precisa distinguir "API fora" de
            // "nenhum edital aberto", senão anuncia silêncio como boa notícia.
            return res.ok ? await res.json() : null;
        } catch (e) { console.error('Erro ao listar licitações:', e); return null; }
    },

    varrerLicitacoes: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/prospeccao/licitacoes/varrer`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) { return { ok: false, status: 0, error: 'Erro de rede' }; }
    },

    progressoVarredura: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/prospeccao/licitacoes/varredura/${id}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { return null; }
    },

    // --- Palavras-chave da varredura (editáveis sem deploy) ---

    listarTermosLicitacao: async () => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/prospeccao/licitacoes/termos`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : null;
        } catch (e) { console.error('Erro ao listar termos:', e); return null; }
    },

    criarTermoLicitacao: async (termo, forca) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/prospeccao/licitacoes/termos`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ termo, forca })
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) { return { ok: false, status: 0, error: 'Erro de rede' }; }
    },

    atualizarTermoLicitacao: async (id, dados) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/prospeccao/licitacoes/termos/${id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(dados)
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) { return { ok: false, status: 0, error: 'Erro de rede' }; }
    },

    apagarTermoLicitacao: async (id) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/prospeccao/licitacoes/termos/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) { return { ok: false, status: 0, error: 'Erro de rede' }; }
    },

    descartarLicitacao: async (id, descartado) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/admin/prospeccao/licitacoes/${id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ descartado })
            });
            const json = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, ...json };
        } catch (e) { return { ok: false, status: 0, error: 'Erro de rede' }; }
    },

    // 📋 AUDITORIA
    getEntityHistory: async (entityType, entityId) => {
        try {
            const token = getToken();
            const res = await fetch(`${BASE_URL}/audit/entity/${entityType}/${entityId}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            return res.ok ? await res.json() : [];
        } catch (e) {
            console.error("Erro ao buscar histórico:", e);
            return [];
        }
    }
};