-- Duração contratada (em horas) para eventos cujo horário é definido pelo cliente no link público.
-- Coluna opcional, puramente aditiva e retrocompatível com backups anteriores.
ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "contractedHours" DOUBLE PRECISION;
