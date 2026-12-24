-- Adiciona suporte a itens de brinde/cortesia (isGift) e especificidade por item (specification)
-- em EventItem, EventExternalRental e PropostaItem.
-- Puramente aditivo, idempotente (IF NOT EXISTS) e retrocompatível com backups anteriores.
ALTER TABLE "EventItem" ADD COLUMN IF NOT EXISTS "isGift" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "EventItem" ADD COLUMN IF NOT EXISTS "specification" TEXT;
ALTER TABLE "EventExternalRental" ADD COLUMN IF NOT EXISTS "isGift" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "EventExternalRental" ADD COLUMN IF NOT EXISTS "specification" TEXT;
ALTER TABLE "PropostaItem" ADD COLUMN IF NOT EXISTS "isGift" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PropostaItem" ADD COLUMN IF NOT EXISTS "specification" TEXT;
