-- Registro das rotinas automáticas (v1.226.0): estado por rotina e histórico
-- das execuções. Só tabelas novas — nada muda nas existentes.
CREATE TABLE IF NOT EXISTS "rh"."RotinaEstado" (
    "rotina" TEXT NOT NULL,
    "ultimaChamadaEm" TIMESTAMP(3) NOT NULL,
    "ultimaExecucaoEm" TIMESTAMP(3),
    "ultimaSituacao" TEXT,
    CONSTRAINT "RotinaEstado_pkey" PRIMARY KEY ("rotina")
);

CREATE TABLE IF NOT EXISTS "rh"."ExecucaoRotina" (
    "id" TEXT NOT NULL,
    "rotina" TEXT NOT NULL,
    "iniciadaEm" TIMESTAMP(3) NOT NULL,
    "duracaoMs" INTEGER NOT NULL,
    "situacao" TEXT NOT NULL,
    "resumo" TEXT,
    "erro" TEXT,
    CONSTRAINT "ExecucaoRotina_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ExecucaoRotina_rotina_iniciadaEm_idx" ON "rh"."ExecucaoRotina"("rotina", "iniciadaEm");
CREATE INDEX IF NOT EXISTS "ExecucaoRotina_situacao_iniciadaEm_idx" ON "rh"."ExecucaoRotina"("situacao", "iniciadaEm");
