-- Adiciona suporte a horários escalonados (múltiplos turnos/blocos não contínuos) em Event.
-- Coluna puramente aditiva e opcional (NULL = horário contínuo único via startTime/endTime).
ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "timeSlots" TEXT;
