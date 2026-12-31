-- Pacote da O.S. de 31/12/2026 (v1.233.0). Só acréscimo: colunas opcionais ou
-- com padrão e tabelas novas. Nada é apagado e nenhum registro muda de sentido.

-- 1. Avaliação: período avaliado, citado no convite do Telegram. Até aqui o
-- texto dizia "1º semestre" para todo ciclo.
ALTER TABLE "rh"."CicloAvaliacao" ADD COLUMN IF NOT EXISTS "periodoAvaliado" TEXT;
-- Os ciclos que já trazem o período no nome ("Avaliação 2º semestre de 2026 -
-- janeiro") saem preenchidos; os demais, o RH informa em "Editar ciclo" — o
-- convite não sai enquanto estiver vazio.
UPDATE "rh"."CicloAvaliacao"
   SET "periodoAvaliado" = lower(substring("nome" from '(?i)[12]º semestre de [0-9]{4}'))
 WHERE "periodoAvaliado" IS NULL
   AND "nome" ~* '[12]º semestre de [0-9]{4}';

-- 2. Frota: motorista externo (quem dirige sem ser colaborador). É um Condutor
-- sem ficha: o vínculo com o colaborador passa a ser opcional e o nome vem dos
-- campos próprios. Todo condutor que já existe continua com o seu colaborador.
ALTER TABLE "rh"."Condutor" ALTER COLUMN "colaboradorId" DROP NOT NULL;
ALTER TABLE "rh"."Condutor" ADD COLUMN IF NOT EXISTS "nomeExterno" TEXT;
ALTER TABLE "rh"."Condutor" ADD COLUMN IF NOT EXISTS "cpfExterno" TEXT;
ALTER TABLE "rh"."Condutor" ADD COLUMN IF NOT EXISTS "telefoneExterno" TEXT;
ALTER TABLE "rh"."Condutor" ADD COLUMN IF NOT EXISTS "empresaExterna" TEXT;
ALTER TABLE "rh"."Condutor" ADD COLUMN IF NOT EXISTS "ativo" BOOLEAN NOT NULL DEFAULT true;
DO $$
BEGIN
  ALTER TABLE "rh"."Condutor" ADD CONSTRAINT "Condutor_tem_nome_check"
    CHECK ("colaboradorId" IS NOT NULL OR "nomeExterno" IS NOT NULL);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "rh"."Veiculo" ADD COLUMN IF NOT EXISTS "motoristaExternoId" TEXT;
DO $$
BEGIN
  ALTER TABLE "rh"."Veiculo" ADD CONSTRAINT "Veiculo_motoristaExternoId_fkey"
    FOREIGN KEY ("motoristaExternoId") REFERENCES "rh"."Condutor"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 3. Abono por período e horário. Na ausência, `periodo` nulo = dia(s)
-- inteiro(s), que é o que todo registro existente significa; no tratamento de
-- ponto, nulo = registro antigo, que não dizia quanto do dia cobria.
ALTER TABLE "rh"."Ausencia" ADD COLUMN IF NOT EXISTS "periodo" TEXT;
ALTER TABLE "rh"."Ausencia" ADD COLUMN IF NOT EXISTS "horaInicio" TEXT;
ALTER TABLE "rh"."Ausencia" ADD COLUMN IF NOT EXISTS "horaFim" TEXT;
ALTER TABLE "rh"."TratamentoPonto" ADD COLUMN IF NOT EXISTS "periodo" TEXT;
ALTER TABLE "rh"."TratamentoPonto" ADD COLUMN IF NOT EXISTS "horaInicio" TEXT;
ALTER TABLE "rh"."TratamentoPonto" ADD COLUMN IF NOT EXISTS "horaFim" TEXT;

-- 4. Preferências dos avisos (Configuração → Lembretes) que não são horário:
-- quais decisões avisam o colaborador e os dias das faixas de férias. Sem linha,
-- vale o padrão do código (lib/configuracao-avisos.ts).
CREATE TABLE IF NOT EXISTS "rh"."ConfiguracaoAviso" (
  "chave" TEXT NOT NULL,
  "valor" TEXT NOT NULL,
  "atualizadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizadoPor" TEXT,
  CONSTRAINT "ConfiguracaoAviso_pkey" PRIMARY KEY ("chave")
);

-- 5. O que o bot mandou a cada colaborador — a ficha mostra.
CREATE TABLE IF NOT EXISTS "rh"."MensagemTelegram" (
  "id" TEXT NOT NULL,
  "empresaId" TEXT NOT NULL,
  "colaboradorId" TEXT NOT NULL,
  "texto" TEXT NOT NULL,
  "entregue" BOOLEAN NOT NULL,
  "erro" TEXT,
  "enviadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MensagemTelegram_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "MensagemTelegram_colaboradorId_enviadaEm_idx"
  ON "rh"."MensagemTelegram"("colaboradorId", "enviadaEm");
DO $$
BEGIN
  ALTER TABLE "rh"."MensagemTelegram" ADD CONSTRAINT "MensagemTelegram_colaboradorId_fkey"
    FOREIGN KEY ("colaboradorId") REFERENCES "rh"."Colaborador"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 6. Férias. Períodos aquisitivos seguem calculados (não há tabela deles): as
-- marcações abaixo apontam para o período pela data de início dele.
ALTER TABLE "rh"."Colaborador" ADD COLUMN IF NOT EXISTS "feriasConferidasEm" TIMESTAMP(3);
ALTER TABLE "rh"."Colaborador" ADD COLUMN IF NOT EXISTS "feriasConferidasPorNome" TEXT;
ALTER TABLE "rh"."Colaborador" ADD COLUMN IF NOT EXISTS "feriasSaldoConferido" INTEGER;

CREATE TABLE IF NOT EXISTS "rh"."AnaliseFerias" (
  "id" TEXT NOT NULL,
  "empresaId" TEXT NOT NULL,
  "colaboradorId" TEXT NOT NULL,
  "periodoAquisitivoInicio" TIMESTAMP(3) NOT NULL,
  "motivo" TEXT NOT NULL,
  "revisarEm" TIMESTAMP(3) NOT NULL,
  "criadaPorId" TEXT,
  "criadaPorNome" TEXT,
  "criadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "encerradaEm" TIMESTAMP(3),
  "encerradaPorNome" TEXT,
  CONSTRAINT "AnaliseFerias_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "AnaliseFerias_colaboradorId_encerradaEm_idx"
  ON "rh"."AnaliseFerias"("colaboradorId", "encerradaEm");
CREATE INDEX IF NOT EXISTS "AnaliseFerias_empresaId_encerradaEm_idx"
  ON "rh"."AnaliseFerias"("empresaId", "encerradaEm");
-- Uma análise aberta por período. Índice parcial: o Prisma não o representa.
CREATE UNIQUE INDEX IF NOT EXISTS "AnaliseFerias_aberta_key"
  ON "rh"."AnaliseFerias"("colaboradorId", "periodoAquisitivoInicio")
  WHERE "encerradaEm" IS NULL;

CREATE TABLE IF NOT EXISTS "rh"."CienciaFerias" (
  "id" TEXT NOT NULL,
  "empresaId" TEXT NOT NULL,
  "colaboradorId" TEXT NOT NULL,
  "periodoAquisitivoInicio" TIMESTAMP(3) NOT NULL,
  "marcadaPorNome" TEXT,
  "marcadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CienciaFerias_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CienciaFerias_colaboradorId_periodoAquisitivoInicio_key"
  ON "rh"."CienciaFerias"("colaboradorId", "periodoAquisitivoInicio");
CREATE INDEX IF NOT EXISTS "CienciaFerias_empresaId_idx" ON "rh"."CienciaFerias"("empresaId");

DO $$
BEGIN
  ALTER TABLE "rh"."AnaliseFerias" ADD CONSTRAINT "AnaliseFerias_colaboradorId_fkey"
    FOREIGN KEY ("colaboradorId") REFERENCES "rh"."Colaborador"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER TABLE "rh"."CienciaFerias" ADD CONSTRAINT "CienciaFerias_colaboradorId_fkey"
    FOREIGN KEY ("colaboradorId") REFERENCES "rh"."Colaborador"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Aviso que já saiu não sai de novo: a chave diz qual foi (período que fechou,
-- data de revisão, resumo do mês).
CREATE TABLE IF NOT EXISTS "rh"."AvisoFeriasEnviado" (
  "chave" TEXT NOT NULL,
  "enviadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AvisoFeriasEnviado_pkey" PRIMARY KEY ("chave")
);
