-- Regularização em lote dos desligamentos antigos (v1.223.0). Só colunas
-- novas e anuláveis: nada é reescrito nem apagado por esta migration — a
-- regularização em si só acontece quando a diretoria confirma na tela.
ALTER TABLE "rh"."Colaborador" ADD COLUMN IF NOT EXISTS "regularizacaoHistorica" TEXT;
ALTER TABLE "rh"."Colaborador" ADD COLUMN IF NOT EXISTS "regularizacaoHistoricaEm" TIMESTAMP(3);
ALTER TABLE "rh"."Colaborador" ADD COLUMN IF NOT EXISTS "regularizacaoHistoricaPor" TEXT;
