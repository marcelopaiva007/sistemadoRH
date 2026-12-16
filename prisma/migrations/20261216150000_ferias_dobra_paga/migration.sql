-- Dobra paga (v1.232.0): o RH registra que a dobra de um gozo fora do prazo
-- (CLT art. 137) já foi paga. Só colunas novas, opcionais — nada muda nos
-- registros existentes.
ALTER TABLE "rh"."SolicitacaoFerias" ADD COLUMN IF NOT EXISTS "dobraPagaEm" TIMESTAMP(3);
ALTER TABLE "rh"."SolicitacaoFerias" ADD COLUMN IF NOT EXISTS "dobraPagaPorNome" TEXT;
