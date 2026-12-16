-- Adiciona suporte a anexo de comprovante e código de autenticação (anti-duplicidade) em Transaction.
-- Colunas puramente aditivas e opcionais (NULL para lançamentos anteriores e backups antigos).
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "receiptUrl" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "receiptAuthCode" TEXT;
CREATE INDEX IF NOT EXISTS "Transaction_receiptAuthCode_idx" ON "Transaction"("receiptAuthCode");
