// Férias em duas camadas (O.S. 31/12/2026, v1.233.0).
//
//   * QUADRO DE AVISOS — toda férias vencida (período completo, dentro do prazo)
//     com saldo. Informa; não é pendência e não entra em contador.
//   * PENDÊNCIA — só quando o prazo para evitar a dobra está chegando, contado
//     até "Começar até": a última data em que dá para gozar o saldo INTEIRO sem
//     passar do "Gozar até".
//
//       Começar até = Gozar até − (saldo − 1)
//
// Termos: "vencida" é o período completo ainda no prazo; "em dobra" é o que
// passou do "Gozar até" com saldo (CLT art. 137).
//
// Regra ÚNICA da tela de Férias, do Dashboard, do contador de Pendências, da
// ficha e dos avisos ao RH. Funções puras; quem busca no banco usa
// SELECT_FERIAS_CARTEIRA (lib/ferias-carteira.ts).
import { diferencaEmDiasUTC, hojeUTC, inicioDoDiaUTC, mesmoDiaUTC, somarDiasUTC } from "@/lib/datas";
import {
  calcularFerias,
  periodosEmRiscoDeDobra,
  type AusenciaParaFerias,
  type PeriodoAquisitivo,
  type SolicitacaoParaRiscoDobra,
} from "@/lib/ferias";

export type FaixasFerias = { planejar: number; programar: number; urgente: number };
export const FAIXAS_FERIAS_PADRAO: FaixasFerias = { planejar: 90, programar: 60, urgente: 30 };

/** Da mais grave para a mais branda — a ordem de toda lista. */
export const FAIXAS = ["EM_DOBRA", "URGENTE", "PROGRAMAR", "PLANEJAR"] as const;
export type Faixa = (typeof FAIXAS)[number];

export const FAIXA_LABEL: Record<Faixa, string> = {
  EM_DOBRA: "Em dobra",
  URGENTE: "Urgente",
  PROGRAMAR: "Programar",
  PLANEJAR: "Planejar",
};

/** Dias antes de fechar em que o período já aparece no quadro, para planejar o quadro de gente. */
export const DIAS_VAI_VENCER = 30;

export type GrupoQuadro = "VENCIDA" | "VAI_VENCER" | "PROGRAMADA";

export const GRUPO_QUADRO_LABEL: Record<GrupoQuadro, string> = {
  VENCIDA: "Vencidas a programar",
  VAI_VENCER: "Vão vencer nos próximos 30 dias",
  PROGRAMADA: "Programadas",
};

export type MarcacoesFerias = {
  /** Análises ABERTAS da pessoa (as encerradas não interessam aqui). */
  analises?: readonly { periodoAquisitivoInicio: Date; revisarEm: Date }[];
  ciencias?: readonly { periodoAquisitivoInicio: Date }[];
};

export type SituacaoDoPeriodo = {
  periodo: PeriodoAquisitivo;
  /** Dias de direito ainda sem gozo marcado DENTRO do prazo — o que precisa ser programado. */
  aProgramar: number;
  /** Última data para começar e gozar tudo no prazo. Nulo quando não há o que programar. */
  comecarAte: Date | null;
  /** Dias até `comecarAte`; negativo = já passou. */
  diasAteComecar: number | null;
  /** Nulo = não é pendência (está só no quadro, ou está em análise). */
  faixa: Faixa | null;
  /** Data de revisão da análise em vigor. Nulo quando não há ou quando a data chegou. */
  emAnaliseAte: Date | null;
  ciente: boolean;
  grupo: GrupoQuadro | null;
  /** Início da próxima férias já marcada para este período. */
  programadaPara: Date | null;
};

export function comecarAte(gozarAte: Date, saldo: number): Date {
  return somarDiasUTC(gozarAte, -(Math.max(1, saldo) - 1));
}

function faixaDo(diasAteLimite: number, diasAteComecar: number, f: FaixasFerias): Faixa | null {
  if (diasAteLimite < 0) return "EM_DOBRA";
  if (diasAteComecar <= f.urgente) return "URGENTE";
  if (diasAteComecar <= f.programar) return "PROGRAMAR";
  if (diasAteComecar <= f.planejar) return "PLANEJAR";
  return null;
}

/** Todos os períodos que têm algo a mostrar: vencidos com saldo, a vencer e programados. */
export function situacaoDosPeriodos(
  dataAdmissao: Date,
  solicitacoes: readonly SolicitacaoParaRiscoDobra[],
  opcoes: {
    hoje?: Date;
    faixas?: FaixasFerias;
    ausencias?: readonly AusenciaParaFerias[];
  } & MarcacoesFerias = {},
): SituacaoDoPeriodo[] {
  const hoje = inicioDoDiaUTC(opcoes.hoje ?? hojeUTC());
  const faixas = opcoes.faixas ?? FAIXAS_FERIAS_PADRAO;
  const ausencias = opcoes.ausencias ?? [];
  const vivas = solicitacoes.filter((s) => s.status === "APROVADA" || s.status === "PENDENTE");

  // Janela infinita: todo período fechado com dias descobertos, não só os perto
  // do fim. A cobertura (gozo dentro do prazo, dobra paga) continua sendo a de
  // `periodosEmRiscoDeDobra` — não há segunda conta.
  const descobertos = periodosEmRiscoDeDobra(dataAdmissao, vivas, hoje, Number.POSITIVE_INFINITY, ausencias);

  return calcularFerias(dataAdmissao, vivas, hoje, ausencias).periodos.map((periodo) => {
    const doPeriodo = <T extends { periodoAquisitivoInicio: Date }>(l: readonly T[] | undefined) =>
      l?.find((x) => mesmoDiaUTC(x.periodoAquisitivoInicio, periodo.inicio));
    const aProgramar = descobertos.find((d) => mesmoDiaUTC(d.periodo.inicio, periodo.inicio))?.diasDescobertos ?? 0;
    const limite = aProgramar > 0 ? comecarAte(periodo.limiteConcessivo, aProgramar) : null;
    const diasAteComecar = limite ? diferencaEmDiasUTC(limite, hoje) : null;

    // Na data de revisão a pendência volta: a análise vale ATÉ a véspera dela.
    const analise = doPeriodo(opcoes.analises);
    const emAnaliseAte = analise && inicioDoDiaUTC(analise.revisarEm) > hoje ? analise.revisarEm : null;

    const proxima = vivas
      .filter((s) => mesmoDiaUTC(s.periodoAquisitivoInicio, periodo.inicio) && inicioDoDiaUTC(s.dataFim) >= hoje)
      .sort((a, b) => a.dataInicio.getTime() - b.dataInicio.getTime())[0];

    let grupo: GrupoQuadro | null = null;
    if (aProgramar > 0) grupo = "VENCIDA";
    else if (periodo.status === "EM_CURSO") {
      if (periodo.direito > 0 && diferencaEmDiasUTC(periodo.fim, hoje) <= DIAS_VAI_VENCER) grupo = "VAI_VENCER";
    } else if (proxima) grupo = "PROGRAMADA";

    return {
      periodo,
      aProgramar,
      comecarAte: limite,
      diasAteComecar,
      faixa:
        diasAteComecar === null || emAnaliseAte
          ? null
          : faixaDo(periodo.diasAteLimite, diasAteComecar, faixas),
      emAnaliseAte,
      ciente: !!doPeriodo(opcoes.ciencias),
      grupo,
      programadaPara: proxima?.dataInicio ?? null,
    };
  });
}

/** A faixa mais grave entre os períodos — o que a pessoa conta em Pendências. */
export function piorFaixa(situacoes: readonly Pick<SituacaoDoPeriodo, "faixa">[]): Faixa | null {
  return FAIXAS.find((f) => situacoes.some((s) => s.faixa === f)) ?? null;
}

/**
 * Está no cartão do Dashboard? "Ciente" tira, mas só enquanto não há pendência:
 * ao entrar em Planejar o aviso volta sozinho. Em análise também sai — a
 * definição está com outra pessoa.
 */
export function noDashboard(s: SituacaoDoPeriodo): boolean {
  if (!s.grupo || s.emAnaliseAte) return false;
  return s.faixa !== null || !s.ciente;
}

/** A frase da pendência: o que fazer e quanto tempo há. */
export function textoDaFaixa(s: Pick<SituacaoDoPeriodo, "faixa" | "diasAteComecar" | "aProgramar">): string | null {
  const d = s.diasAteComecar ?? 0;
  const falta = d > 0 ? `faltam ${d} dia(s)` : d === 0 ? "hoje é o último dia para começar" : "não cabe mais inteira no prazo";
  switch (s.faixa) {
    case "EM_DOBRA":
      return `Em dobra — ${s.aProgramar} dia(s) a pagar em dobro`;
    case "URGENTE":
      return `Risco de dobra — ${falta}`;
    case "PROGRAMAR":
      return `Programar férias — ${falta}`;
    case "PLANEJAR":
      return `Planejar férias — ${falta} para o limite`;
    default:
      return null;
  }
}
