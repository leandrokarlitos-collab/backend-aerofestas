const crypto = require('crypto');

const VALID_SCOPES = new Set(['agenda:read', 'agenda:write', 'finance:read', 'finance:write']);
const DEFAULT_SCOPES = 'agenda:read,finance:read';
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const QUERY_KEY_PARAMS = ['api_key', 'apiKey', 'token', 'key'];
const ALLOWED_POST_PATHS = new Set(['/agenda/equipe', '/financeiro/gastos', '/financeiro/comprovantes/analisar', '/financeiro/pagamentos-monitores', '/financeiro/folha-ponto', '/financeiro/recebimentos-eventos']);
const ALLOWED_PATCH_PATH_RE = /^\/financeiro\/gastos\/[^/]+$/;

/**
 * Calcula o hash SHA-256 hexadecimal de uma chave de API.
 * @param {string} apiKey
 * @returns {string}
 */
function hashApiKey(apiKey) {
    return crypto.createHash('sha256').update(String(apiKey)).digest('hex');
}

/**
 * Interpreta a lista de escopos autorizados a partir da env MUSE_API_SCOPES.
 * @param {string|undefined} raw
 * @returns {Set<string>}
 */
function parseMuseScopes(raw) {
    const source = (raw && String(raw).trim()) ? String(raw) : DEFAULT_SCOPES;
    const scopes = source
        .split(',')
        .map(s => s.trim())
        .filter(s => VALID_SCOPES.has(s));
    return new Set(scopes);
}

/**
 * Resolve o hash esperado da chave do Muse a partir do ambiente.
 * Prioriza MUSE_API_KEY_HASH (64 hex chars). Fallback opcional para MUSE_API_KEY.
 * @returns {Buffer|null}
 */
function getExpectedHashBuffer() {
    const rawHash = process.env.MUSE_API_KEY_HASH ? String(process.env.MUSE_API_KEY_HASH).trim() : '';
    if (rawHash) {
        if (!SHA256_HEX_RE.test(rawHash)) return null;
        return Buffer.from(rawHash.toLowerCase(), 'hex');
    }

    const rawKey = process.env.MUSE_API_KEY ? String(process.env.MUSE_API_KEY).trim() : '';
    if (rawKey) {
        return Buffer.from(hashApiKey(rawKey), 'hex');
    }

    return null;
}

/**
 * Extrai a chave enviada nos cabeçalhos HTTP (Authorization: Bearer ou X-API-Key).
 * @param {import('express').Request} req
 * @returns {string|null}
 */
function extractHeaderApiKey(req) {
    const authHeader = req.headers?.authorization;
    if (typeof authHeader === 'string') {
        const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
        if (match && match[1]) {
            return match[1].trim();
        }
    }

    const xApiKey = req.headers?.['x-api-key'];
    if (typeof xApiKey === 'string' && xApiKey.trim()) {
        return xApiKey.trim();
    }
    if (Array.isArray(xApiKey) && typeof xApiKey[0] === 'string' && xApiKey[0].trim()) {
        return xApiKey[0].trim();
    }

    return null;
}

/**
 * Garante que a API do Muse opere apenas com GET/HEAD, POST restrito às rotas
 * de escala de equipe/gastos/comprovantes/pagamentos de monitores/folha de ponto/recebimentos de eventos e PATCH restrito à edição de um gasto pelo id.
 */
function restrictMuseMethods(req, res, next) {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');

    if (req.method === 'GET' || req.method === 'HEAD') {
        return next();
    }

    const normalizedPath = String(req.path || '').replace(/\/+$/, '') || '/';
    const isAllowedPost = req.method === 'POST' && ALLOWED_POST_PATHS.has(normalizedPath);
    const isAllowedPatch = req.method === 'PATCH' && ALLOWED_PATCH_PATH_RE.test(normalizedPath);
    if (isAllowedPost || isAllowedPatch) {
        return next();
    }

    const allow = ALLOWED_POST_PATHS.has(normalizedPath)
        ? 'GET, HEAD, POST'
        : (ALLOWED_PATCH_PATH_RE.test(normalizedPath) ? 'GET, HEAD, PATCH' : 'GET, HEAD');
    res.set('Allow', allow);
    return res.status(405).json({ error: 'Método não permitido nesta rota da API do Muse.' });
}

const onlyReadOnlyMethods = restrictMuseMethods;

/**
 * Autentica requisições em /api/muse/* usando chave exclusiva via header
 * e comparação SHA-256 em tempo constante. Falha fechada (503) se não configurada.
 */
function authenticateMuse(req, res, next) {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');

    const expectedHash = getExpectedHashBuffer();
    if (!expectedHash) {
        return res.status(503).json({ error: 'Integração Muse não configurada.' });
    }

    if (req.query && QUERY_KEY_PARAMS.some(param => Object.prototype.hasOwnProperty.call(req.query, param))) {
        return res.status(401).json({ error: 'Envie a chave apenas no cabeçalho HTTP, nunca na URL.' });
    }

    const token = extractHeaderApiKey(req);
    if (!token) {
        return res.status(401).json({ error: 'Chave de API inválida ou ausente.' });
    }

    const receivedHash = Buffer.from(hashApiKey(token), 'hex');
    if (receivedHash.length !== expectedHash.length || !crypto.timingSafeEqual(receivedHash, expectedHash)) {
        return res.status(401).json({ error: 'Chave de API inválida ou ausente.' });
    }

    req.museScopes = parseMuseScopes(process.env.MUSE_API_SCOPES);
    return next();
}

/**
 * Middleware que exige um escopo específico na chave do Muse.
 * @param {string} scope
 */
function requireMuseScope(scope) {
    return (req, res, next) => {
        if (!req.museScopes || !req.museScopes.has(scope)) {
            return res.status(403).json({
                error: 'Escopo não autorizado.',
                requiredScope: scope
            });
        }
        return next();
    };
}

module.exports = {
    authenticateMuse,
    requireMuseScope,
    restrictMuseMethods,
    onlyReadOnlyMethods,
    parseMuseScopes,
    hashApiKey
};
