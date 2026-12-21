-- Parcelas pendentes de recebimento de cliente por evento (previsão/forma prevista).
-- Puramente aditiva: nova tabela, sem alterar dados existentes. Previsão não é
-- receita realizada, por isso fica fora de "Transaction".
CREATE TABLE IF NOT EXISTS "EventReceivable" (
    "id" TEXT NOT NULL,
    "eventId" DOUBLE PRECISION NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "dueDate" TEXT NOT NULL,
    "paymentMethod" TEXT,
    "accountId" TEXT,
    "description" TEXT,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'Pendente',
    "source" TEXT,
    "idempotencyKey" TEXT,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EventReceivable_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EventReceivable_idempotencyKey_key" ON "EventReceivable"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "EventReceivable_eventId_idx" ON "EventReceivable"("eventId");
CREATE INDEX IF NOT EXISTS "EventReceivable_dueDate_idx" ON "EventReceivable"("dueDate");
CREATE INDEX IF NOT EXISTS "EventReceivable_status_idx" ON "EventReceivable"("status");

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EventReceivable_eventId_fkey') THEN
        ALTER TABLE "EventReceivable" ADD CONSTRAINT "EventReceivable_eventId_fkey"
            FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EventReceivable_accountId_fkey') THEN
        ALTER TABLE "EventReceivable" ADD CONSTRAINT "EventReceivable_accountId_fkey"
            FOREIGN KEY ("accountId") REFERENCES "BankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;
