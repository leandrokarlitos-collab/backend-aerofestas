-- Adiciona suporte a anexo de comprovante e código de autenticação (anti-duplicidade) em PagamentoMonitor.
-- Colunas puramente aditivas e opcionais (NULL para lançamentos anteriores e backups antigos).
ALTER TABLE "PagamentoMonitor" ADD COLUMN IF NOT EXISTS "receiptUrl" TEXT;
ALTER TABLE "PagamentoMonitor" ADD COLUMN IF NOT EXISTS "receiptAuthCode" TEXT;
CREATE INDEX IF NOT EXISTS "PagamentoMonitor_receiptAuthCode_idx" ON "PagamentoMonitor"("receiptAuthCode");
