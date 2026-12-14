// Indicadores que o relatório gerencial mensal ganhou na v1.225.0 (pedido do
// CEO em 13/12/2026, a partir da análise geral do sistema e do que os softwares
// maiores de RH mostram à diretoria):
//
//   1. Absenteísmo do mês — dias de falta não abonada sobre os dias que o
//      quadro tinha para trabalhar, comparado com o mês anterior;
//   2. Perda de bons desempenhos — quem saiu tendo avaliação alta. Turnover
//      alto de gente fraca pode ser saudável; perder os melhores nunca é. É o
//      "regrettable turnover" dos relatórios de mercado;
//   3. Quadro contra o negócio — quanto o quadro cresceu no ano contra o
//      crescimento do faturamento e da base de clientes que a diretoria digita
//      em Desligamentos → Comparações (IndicadorNegocioAno).
//
// Puro: nada de banco aqui, para o teste rodar sem Postgres. Quem busca os
// dados é `montarPanorama` (lib/relatorio-gerencial-mensal.ts).

import { diasDaAusenciaNoIntervalo } from "@/lib/folha-ausencias";
import { diferencaEmDiasUTC } from "@/lib/datas";
import { faixaDesempenho, potencialLabel } from "@/lib/constants-avaliacao";

/**
 * Acima disto, o absenteísmo do mês vira ponto de atenção. Referência usual de
 * mercado (faixa de 2% a 3% é tida como controlada); dá para virar
 * configuração da área depois, como a meta de desligamento.
 */
export const LIMITE_ABSENTEISMO_PCT = 3;

export type AusenciaDoMes = { dataInicio: Date; dataFim: Date; dias: number };

export type Absenteismo = {
  /** Dias de falta não abonada (aprovada) dentro do período. */
  diasFalta: number;
  /** null = quadro zerado no período (não há base para a conta). */
  pct: number | null;
};

/**
 * % do absenteísmo num período fechado: dias de falta não abonada que caem
 * DENTRO do período (o mesmo recorte da folha, lib/folha-ausencias.ts) sobre
 * quadro médio × dias corridos do período. Corridos nos dois lados: a
 * ausência também é contada em dias corridos (um afastamento de 15 dias são
 * 15 dias), e dividir por dias úteis inflaria a taxa.
 */
export function absenteismoNoPeriodo(
  ausencias: AusenciaDoMes[],
  quadroMedio: number,
  inicio: Date,
  fim: Date,
): Absenteismo {
  const diasFalta = ausencias.reduce((t, a) => t + diasDaAusenciaNoIntervalo(a, inicio, fim), 0);
  const diasDoPeriodo = diferencaEmDiasUTC(fim, inicio) + 1;
  const possiveis = quadroMedio * diasDoPeriodo;
  return { diasFalta, pct: possiveis > 0 ? (diasFalta / possiveis) * 100 : null };
}

export type SaidaParaDesempenho = { id: string; nome: string; setor: string; dataDesligamento: Date };
export type AvaliacaoParaDesempenho = {
  colaboradorId: string;
  notaFinal: number;
  potencial: string | null;
  concluidaEm: Date | null;
};

export type BomDesempenhoQueSaiu = { nome: string; setor: string; nota: number; potencial: string | null };

export type PerdaDeBonsDesempenhos = {
  /** Quem saiu no mês com avaliação alta (nota na faixa Alta ou potencial Alto). */
  mes: BomDesempenhoQueSaiu[];
  saidasNoMes: number;
  /** Das saídas do mês, quantas tinham alguma avaliação de gestor concluída. */
  avaliadasNoMes: number;
  doze: { saidas: number; avaliadas: number; bons: number };
};

/**
 * "Bom desempenho" é o mesmo corte do nine-box da tela de Avaliações: nota
 * final na faixa Alta (≥ 3,75, `faixaDesempenho`) OU potencial Alto, na
 * ÚLTIMA avaliação de gestor concluída até a data da saída. Saída sem
 * avaliação não conta como bom nem como ruim — o relatório diz quantas saídas
 * tinham avaliação, para o número não parecer maior do que a base permite.
 */
export function perdaDeBonsDesempenhos(
  saidasDoze: SaidaParaDesempenho[],
  avaliacoes: AvaliacaoParaDesempenho[],
  inicioMes: Date,
  fimMes: Date,
): PerdaDeBonsDesempenhos {
  const porColaborador = new Map<string, AvaliacaoParaDesempenho[]>();
  for (const a of avaliacoes) {
    const lista = porColaborador.get(a.colaboradorId) ?? [];
    lista.push(a);
    porColaborador.set(a.colaboradorId, lista);
  }
  const ultimaAte = (s: SaidaParaDesempenho): AvaliacaoParaDesempenho | null => {
    const antes = (porColaborador.get(s.id) ?? []).filter((a) => !a.concluidaEm || a.concluidaEm <= s.dataDesligamento);
    if (antes.length === 0) return null;
    return antes.reduce((m, a) => ((a.concluidaEm?.getTime() ?? 0) > (m.concluidaEm?.getTime() ?? 0) ? a : m));
  };
  const ehBom = (a: AvaliacaoParaDesempenho) => faixaDesempenho(a.notaFinal) === "ALTO" || a.potencial === "ALTO";

  const mes: BomDesempenhoQueSaiu[] = [];
  let saidasNoMes = 0;
  let avaliadasNoMes = 0;
  const doze = { saidas: 0, avaliadas: 0, bons: 0 };
  for (const s of saidasDoze) {
    const doMes = s.dataDesligamento >= inicioMes && s.dataDesligamento <= fimMes;
    const av = ultimaAte(s);
    doze.saidas++;
    if (doMes) saidasNoMes++;
    if (!av) continue;
    doze.avaliadas++;
    if (doMes) avaliadasNoMes++;
    if (!ehBom(av)) continue;
    doze.bons++;
    if (doMes) mes.push({ nome: s.nome, setor: s.setor, nota: av.notaFinal, potencial: av.potencial });
  }
  mes.sort((a, b) => b.nota - a.nota || a.nome.localeCompare(b.nome, "pt-BR"));
  return { mes, saidasNoMes, avaliadasNoMes, doze };
}

export function descreverBomDesempenho(b: BomDesempenhoQueSaiu): string {
  const nota = b.nota.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 });
  return `${b.nome} (${b.setor}, nota ${nota}${b.potencial ? `, potencial ${potencialLabel(b.potencial).toLowerCase()}` : ""})`;
}

export type QuadroContraNegocio = {
  ano: number;
  emAndamento: boolean;
  crescimentoQuadroPct: number | null;
  crescimentoFaturamentoPct: number | null;
  crescimentoClientesPct: number | null;
};

/**
 * O quadro cresceu mais que o negócio? Só responde quando os dois lados
 * existem: crescimento do quadro calculado e faturamento digitado pela
 * diretoria. Diferença de até 2 pontos é ruído de arredondamento.
 */
export function quadroAcimaDoNegocio(q: QuadroContraNegocio | null): number | null {
  if (!q || q.crescimentoQuadroPct === null || q.crescimentoFaturamentoPct === null) return null;
  const diferenca = q.crescimentoQuadroPct - q.crescimentoFaturamentoPct;
  return diferenca > 2 ? diferenca : null;
}
