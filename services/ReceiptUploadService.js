const crypto = require('crypto');
const path = require('path');
const { getBucket } = require('./firebaseAdmin');

const ALLOWED_RECEIPT_MIME = [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'image/avif',
    'image/heic',
    'image/heif',
    'application/pdf',
];

function inferReceiptExtension(file) {
    if (file.originalname) {
        const ext = path.extname(file.originalname).toLowerCase();
        if (ext) return ext;
    }
    const map = {
        'image/jpeg': '.jpg',
        'image/jpg': '.jpg',
        'image/png': '.png',
        'image/webp': '.webp',
        'image/avif': '.avif',
        'image/heic': '.heic',
        'image/heif': '.heif',
        'application/pdf': '.pdf',
    };
    return map[file.mimetype] || '.jpg';
}

function normalizeReceiptMime(mimetype, originalname = '') {
    const raw = String(mimetype || '').toLowerCase().trim();
    if (raw === 'image/jpg') return 'image/jpeg';
    if (ALLOWED_RECEIPT_MIME.includes(raw)) return raw;
    const ext = path.extname(String(originalname || '')).toLowerCase();
    const byExt = {
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.webp': 'image/webp',
        '.avif': 'image/avif',
        '.heic': 'image/heic',
        '.heif': 'image/heif',
        '.pdf': 'application/pdf',
    };
    return byExt[ext] || raw;
}

/**
 * Faz upload do comprovante (imagem ou PDF) no Firebase Storage.
 * Caminho: comprovantes/{YYYY-MM}/rec-{timestamp}-{rand}{ext}
 * Retorna { url, storagePath } ou { url: null, warning } se Storage não configurado.
 */
async function uploadReceipt({ file, user }) {
    if (!file || !file.buffer) {
        const err = new Error('Nenhum comprovante enviado.');
        err.status = 400;
        throw err;
    }

    const mime = normalizeReceiptMime(file.mimetype, file.originalname);
    if (!ALLOWED_RECEIPT_MIME.includes(mime)) {
        const err = new Error(`Formato de comprovante não suportado: ${file.mimetype || 'desconhecido'}. Envie imagem (JPG, PNG, WebP, HEIC) ou PDF.`);
        err.status = 400;
        throw err;
    }

    let bucket;
    try {
        bucket = getBucket();
    } catch (err) {
        console.warn('[ReceiptUpload] Firebase Storage indisponível — seguindo sem salvar arquivo:', err.message);
        return { url: null, warning: 'Storage não configurado no servidor; lançamento seguirá sem anexo.' };
    }

    const now = new Date();
    const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const ext = inferReceiptExtension({ ...file, mimetype: mime });
    const random = crypto.randomBytes(6).toString('hex');
    const storagePath = `comprovantes/${ym}/rec-${Date.now()}-${random}${ext}`;

    const storageFile = bucket.file(storagePath);
    await storageFile.save(file.buffer, {
        metadata: {
            contentType: mime,
            cacheControl: 'public, max-age=31536000, immutable',
            metadata: {
                uploadedBy: user?.email || user?.name || 'unknown',
                originalName: file.originalname || 'comprovante',
            },
        },
        resumable: false,
    });

    await storageFile.makePublic();
    const url = `https://storage.googleapis.com/${bucket.name}/${encodeURI(storagePath)}`;
    return { url, storagePath };
}

module.exports = {
    ALLOWED_RECEIPT_MIME,
    normalizeReceiptMime,
    uploadReceipt,
};
