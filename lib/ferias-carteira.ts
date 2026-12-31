// A busca que alimenta lib/ferias-faixas.ts — a MESMA para a tela de Férias, o
// Dashboard, o contador de Pendências e os avisos ao RH. Cada um ter a sua foi
// o que já fez cartão e lista discordarem.
import type { Cliente } from "@/lib/prisma";
import { hojeUTC, somarDiasUTC } from "@/lib/datas";
import { SELECT_AUSENCIAS_PARA_FERIAS, WHERE_AUSENCIAS_PARA_FERIAS } from "@/lib/ferias-clt";
import {
  noDashboard,
  situacaoDosPeriodos,
  DIAS_VAI_VENCER,
  type FaixasFerias,
  type SituacaoDoPeriodo,
} from "@/lib/ferias-faixas";

export const SELECT_FERIAS_CARTEIRA = {
  ferias: {
    where: { status: { in: ["APROVADA", "PENDENTE"] as string[] } },
    select: {
      periodoAquisitivoInicio: true,
      dias: true,
      diasAbono: true,
      status: true,
      dataInicio: true,
      dataFim: true,
      dobraPagaEm: true,
    },
  },
  ausencias: { where: WHERE_AUSENCIAS_PARA_FERIAS, select: SELECT_AUSENCIAS_PARA_FERIAS },
  // O motivo NÃO vem: ele só aparece na ficha.
  analisesFerias: {
    where: { encerradaEm: null },
    select: { id: true, periodoAquisitivoInicio: true, revisarEm: true },
  },
  cienciasFerias: { select: { periodoAquisitivoInicio: true } },
} as const;

type NaCarteira = {
  dataAdmissao: Date | null;
  ferias: Parameters<typeof situacaoDosPeriodos>[1];
  ausencias: NonNullable<Parameters<typeof situacaoDosPeriodos>[2]>["ausencias"];
  analisesFerias: { periodoAquisitivoInicio: Date; revisarEm: Date }[];
  cienciasFerias: { periodoAquisitivoInicio: Date }[];
};

export function situacaoNaCarteira(c: NaCarteira, faixas: FaixasFerias, hoje: Date = hojeUTC()): SituacaoDoPeriodo[] {
  if (!c.dataAdmissao) return [];
  return situacaoDosPeriodos(c.dataAdmissao, c.ferias, {
    hoje,
    faixas,
    ausencias: c.ausencias,
    analises: c.analisesFerias,
    ciencias: c.cienciasFerias,
  });
}

/** Uma linha do quadro de avisos: um período de uma pessoa. */
export type LinhaQuadro = {
  colaboradorId: string;
  nome: string;
  empresaId: string;
  empresa: string;
  setor: string;
  periodoInicio: Date;
  periodoFim: Date;
  gozarAte: Date;
  comecarAte: Date | null;
  /** Saldo a programar; no grupo "vão vencer", o direito do período. */
  dias: number;
  grupo: NonNullable<SituacaoDoPeriodo["grupo"]>;
  faixa: SituacaoDoPeriodo["faixa"];
  programadaPara: Date | null;
  emAnaliseAte: Date | null;
  ciente: boolean;
  noDashboard: boolean;
};

export function linhasDoQuadro(
  c: { id: string; nome: string; empresaId: string; empresa: { nome: string }; setor: { nome: string } },
  situacoes: readonly SituacaoDoPeriodo[],
): LinhaQuadro[] {
  return situacoes.flatMap((s) =>
    s.grupo
      ? [
          {
            colaboradorId: c.id,
            nome: c.nome,
            empresaId: c.empresaId,
            empresa: c.empresa.nome,
            setor: c.setor.nome,
            periodoInicio: s.periodo.inicio,
            periodoFim: s.periodo.fim,
            gozarAte: s.periodo.limiteConcessivo,
            comecarAte: s.comecarAte,
            dias: s.grupo === "VENCIDA" ? s.aProgramar : s.periodo.direito,
            grupo: s.grupo,
            faixa: s.faixa,
            programadaPara: s.programadaPara,
            emAnaliseAte: s.emAnaliseAte,
            ciente: s.ciente,
            noDashboard: noDashboard(s),
          },
        ]
      : [],
  );
}

/** O quadro inteiro de um recorte de CNPJs, na ordem de quem precisa começar primeiro. */
export async function quadroDeFerias(
  db: Cliente,
  empresaIds: string[],
  faixas: FaixasFerias,
  hoje: Date = hojeUTC(),
): Promise<LinhaQuadro[]> {
  const pessoas = await db.colaborador.findMany({
    where: {
      empresaId: { in: empresaIds },
      ativo: true,
      // Quem fecha o 1º período nos próximos 30 dias já entra.
      dataAdmissao: { not: null, lte: somarDiasUTC(hoje, DIAS_VAI_VENCER - 364) },
    },
    select: {
      id: true,
      nome: true,
      empresaId: true,
      dataAdmissao: true,
      empresa: { select: { nome: true } },
      setor: { select: { nome: true } },
      ...SELECT_FERIAS_CARTEIRA,
    },
  });
  return pessoas.flatMap((p) => linhasDoQuadro(p, situacaoNaCarteira(p, faixas, hoje))).sort(porUrgencia);
}

/** Começar até primeiro; quem ainda vai vencer ou já está programado, pelo fim do período. */
export function porUrgencia(a: LinhaQuadro, b: LinhaQuadro): number {
  return (
    (a.comecarAte ?? a.gozarAte).getTime() - (b.comecarAte ?? b.gozarAte).getTime() ||
    a.nome.localeCompare(b.nome, "pt-BR")
  );
}
