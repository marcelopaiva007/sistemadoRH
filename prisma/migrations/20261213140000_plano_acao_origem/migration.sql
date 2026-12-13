-- Plano de ação do relatório gerencial mensal (v1.222.0). Só colunas novas,
-- anuláveis: nada é reescrito nem apagado.
ALTER TABLE "rh"."PlanoAcao" ADD COLUMN IF NOT EXISTS "origem" TEXT;
ALTER TABLE "rh"."PlanoAcao" ADD COLUMN IF NOT EXISTS "chaveOrigem" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "PlanoAcao_chaveOrigem_key" ON "rh"."PlanoAcao"("chaveOrigem");
CREATE INDEX IF NOT EXISTS "PlanoAcao_origem_idx" ON "rh"."PlanoAcao"("origem");
ALTER TABLE "rh"."PlanoAcao" ADD COLUMN IF NOT EXISTS "motivoAtraso" TEXT;
ALTER TABLE "rh"."PlanoAcao" ADD COLUMN IF NOT EXISTS "motivoAtrasoEm" TIMESTAMP(3);
ALTER TABLE "rh"."PlanoAcao" ADD COLUMN IF NOT EXISTS "motivoAtrasoPor" TEXT;
