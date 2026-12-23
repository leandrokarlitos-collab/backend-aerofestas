-- Adiciona suporte a horários individuais por brinquedo/equipamento (brinquedos alternados em horários alternados).
-- Colunas opcionais (NULL = herda o horário geral do evento), puramente aditivas e retrocompatíveis com backups anteriores.
ALTER TABLE "EventItem" ADD COLUMN IF NOT EXISTS "startTime" TEXT;
ALTER TABLE "EventItem" ADD COLUMN IF NOT EXISTS "endTime" TEXT;
ALTER TABLE "EventExternalRental" ADD COLUMN IF NOT EXISTS "startTime" TEXT;
ALTER TABLE "EventExternalRental" ADD COLUMN IF NOT EXISTS "endTime" TEXT;
