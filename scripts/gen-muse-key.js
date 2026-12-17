const crypto = require('crypto');

const apiKey = `af_muse_${crypto.randomBytes(32).toString('base64url')}`;
const hash = crypto.createHash('sha256').update(apiKey).digest('hex');

console.log('\n=== Chave Privada da Integração Muse (Aero Festas) ===\n');
console.log('1) Cole APENAS O HASH na Railway (Variables do serviço backend):');
console.log(`   MUSE_API_KEY_HASH=${hash}`);
console.log('   MUSE_API_SCOPES=agenda:read,finance:read,finance:write\n');
console.log('   (Se quiser deixar inicialmente somente leitura, use:');
console.log('   MUSE_API_SCOPES=agenda:read,finance:read)\n');
console.log('2) Cole A CHAVE SECRETA somente na tela segura de credenciais do Muse:');
console.log(`   ${apiKey}\n`);
console.log('   ATENÇÃO: Nunca envie a chave acima pelo chat nem salve em arquivos do repositório.\n');
console.log('3) Teste rápido após o deploy (PowerShell):');
console.log(`   Invoke-RestMethod -Uri "https://SEU_DOMINIO_RAILWAY/api/muse/status" -Headers @{ Authorization = "Bearer ${apiKey}" }\n`);
console.log('   Ou via curl:');
console.log(`   curl -H "Authorization: Bearer ${apiKey}" https://SEU_DOMINIO_RAILWAY/api/muse/status\n`);
