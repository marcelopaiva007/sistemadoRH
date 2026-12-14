// Relatório gerencial mensal de RH — o "panorama" que abre o resumo mensal de
// alertas (lib/alertas-resumo-mensal.ts) para quem dirige: ADMIN e DIRETORIA.
//
// Pedido do CEO (13/12/2026): "um alerta maior, mais completo, gerencial, para
// ajudar na gestão". Desenho a partir do que os softwares de RH de mercado
// põem no relatório mensal para a diretoria (Workday, Personio, Gupy, Sólides):
//   - o que mudou no mês (entradas, saídas, quadro) contra o mês anterior;
//   - turnover separado em PEDIDO × EMPRESA (voluntário × involuntário) e por
//     causa — cada um pede uma resposta diferente;
//   - turnover de recém-contratados (saída antes de 90 dias = contratação
//     errada), cruzado com o gestor;
//   - o custo da rotatividade em reais, contra a meta do ano;
//   - concentração por setor e por gestor ("pessoas saem do chefe");
//   - um indicador que ANTECIPA (eNPS) ao lado dos que só confirmam;
//   - riscos de prazo/legais (férias vencidas, contratos, NR, eSocial);
//   - e um resumo de "pontos de atenção" no topo, para ler em 1 minuto.
//
// Nada de conta nova: todo número sai dos motores que as telas já usam
// (lib/desligamentos/*, lib/bi.ts, lib/pendencias.ts, Central de Sinais) —
// se a tela e o e-mail discordassem, ninguém confiaria em nenhum dos dois.
//
// ESCOPO: o mesmo das telas (`empresasVisiveis` de quem recebe). Diretoria
// presa a algumas marcas recebe só o panorama dessas marcas.
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { formatarData, hojeUTC, somarDiasUTC, somarMesesUTC } from "@/lib/datas";
import { carregarBaseDaArea, indicadoresDoNegocio } from "@/lib/desligamentos/base";
import {
  classeDoMotivo,
  ehDesligamento,
  linhaSemDono,
  placarDaMeta,
  quadroPorGestor,
  quadroPorSetor,
  type FichaDoPainel,
  type LinhaDoQuadro,
  type Periodo,
  type PlacarDaMeta,
} from "@/lib/desligamentos/painel";
import { comparacaoAnual, contratacaoErrada, diasDeCasaNaSaida, motivosDasSaidas, SEM_CAUSA } from "@/lib/desligamentos/analises";
import {
  absenteismoNoPeriodo,
  descreverBomDesempenho,
  LIMITE_ABSENTEISMO_PCT,
  perdaDeBonsDesempenhos,
  quadroAcimaDoNegocio,
  type Absenteismo,
  type PerdaDeBonsDesempenhos,
  type QuadroContraNegocio,
} from "@/lib/relatorio-indicadores-extras";
import { turnoverNoPeriodo, type ResultadoTurnover } from "@/lib/bi";
import { causaDesligamentoLabel } from "@/lib/constants-dp";
import { pendenciasPorEmpresa, ROTULOS_PENDENCIA, zeradas, type Pendencias } from "@/lib/pendencias";
import { STATUS_SINAL_VIVOS } from "@/lib/sinais";
import { calcularResultadoEnps } from "@/lib/pesquisa-enps-resultado";

const MESES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

/** Linhas de saída listadas por nome no e-mail — acima disso, "e mais N". */
const MAX_SAIDAS_LISTADAS = 25;
const MAX_RANKING = 5;
/** Piso de anonimato do eNPS: abaixo disso não se mostra nota (regra das pesquisas). */
const N_MINIMO_ENPS = 5;
/** Sinal aberto sem dono há mais que isto = "parado". */
const DIAS_SINAL_PARADO = 15;

/** Pendências que são prazo, risco legal ou dinheiro — as que a diretoria precisa ver. */
const PENDENCIAS_DE_RISCO: (keyof Pendencias)[] = [
  "feriasVencidas",
  "contratosVencendo",
  "certificadosVencendo",
  "epiVencido",
  "catPendente",
  "esocialAEnviar",
  "avisoPrevio",
  "desligamentosIncompletos",
  "horasExtrasExcedidas",
  "atestadosSemDocumento",
  "planosAcaoVencidos",
];

export type SaidaDoMes = {
  nome: string;
  data: string;
  setor: string;
  gestor: string;
  causa: string;
  quemDecidiu: "a pedido" | "pela empresa" | "outros";
  diasDeCasa: number | null;
};

export type LinhaRanking = {
  nome: string;
  ativos: number;
  saidas12m: number;
  turnover12mPct: number;
  pedidos: number;
  dispensasEmpresa: number;
  custo: number;
};

export type Panorama = {
  /** Competência do relatório ("2026-12" = relatório de dezembro, enviado em janeiro). */
  competencia: string;
  mesRotulo: string;
  geradoEm: string;
  empresas: number;
  quadroHoje: number;
  mes: ResultadoTurnover;
  mesAnterior: ResultadoTurnover;
  mesAnteriorRotulo: string;
  placar: PlacarDaMeta;
  saidasDoMes: SaidaDoMes[];
  porCausa: { causa: string; total: number }[];
  pedidosNoMes: number;
  empresaNoMes: number;
  semCausaNoMes: number;
  contratacao12m: { saidasAte90: number; saidas: number; admissoes: number; admissoesQueSairam: number; pctAdmissoesQueSairam: number | null };
  gestoresContratacao: { nome: string; ate90: number; saidas: number }[];
  rankingSetores: LinhaRanking[];
  rankingGestores: LinhaRanking[];
  limitePct: number;
  metaPct: number;
  pendencias: { rotulo: string; total: number }[];
  sinais: { criticos: number; altos: number; atencao: number; parados: number };
  vagasAbertas: { vagas: number; posicoes: number };
  enps: { geral: { score: number; respostas: number; zona: string | null } | null; pesquisas: number };
  /** Absenteísmo, perda de bons desempenhos e quadro contra o negócio (v1.225.0). */
  indicadores: IndicadoresDoMes;
  pontosDeAtencao: string[];
  planoDeAcao: AcaoDoPlano[];
  /** Cobrança do plano do relatório anterior (null quando não há plano anterior registrado). */
  cobranca: Cobranca | null;
};

export type IndicadoresDoMes = {
  absenteismo: {
    mes: Absenteismo;
    mesAnterior: Absenteismo;
    /** Ausências registradas no escopo nos últimos 12 meses — 0 = o recurso não é usado, e 0% não quer dizer nada. */
    registradas12m: number;
  };
  bonsDesempenhos: PerdaDeBonsDesempenhos;
  quadroContraNegocio: QuadroContraNegocio | null;
};

/** Uma linha do plano de ação sugerido: o que fazer, quem puxa e até quando. */
export type AcaoDoPlano = {
  /** Identifica a ação dentro do mês (ex.: "reuniao-gerentes", "gestor:Rogério") — base da chave que evita gravar duas vezes. */
  chave: string;
  acao: string;
  responsavel: string;
  prazo: string;
  prazoData: Date;
};

/** Como ficou uma ação de um plano anterior, no dia do relatório. */
export type SituacaoEntrega = "NO_PRAZO" | "COM_ATRASO" | "ATRASADA" | "EM_DIA" | "CANCELADA";

export const ROTULO_SITUACAO: Record<SituacaoEntrega, string> = {
  NO_PRAZO: "Entregue no prazo",
  COM_ATRASO: "Entregue com atraso",
  ATRASADA: "NÃO ENTREGUE — prazo vencido",
  EM_DIA: "Em andamento, dentro do prazo",
  CANCELADA: "Cancelada",
};

export type PlanoParaCobranca = {
  titulo: string;
  /**
   * Usuário escolhido na tela Planos de ação (v1.224.0). Nulo = ninguém
   * escolhido ainda: o nome é só o papel sugerido ("Diretoria", "RH"), que não
   * vai para conversa individual nem para o reconhecimento.
   */
  responsavelId: string | null;
  responsavelNome: string | null;
  prazo: Date;
  status: string;
  concluidoEm: Date | null;
  motivoDecisao: string | null;
  /** O que o responsável escreveu na tela sobre o atraso. */
  motivoAtraso?: string | null;
  /** Competência do relatório que gerou a ação ("2026-12"). */
  competencia: string;
};

export type LinhaCobranca = {
  titulo: string;
  responsavel: string;
  /** Há um usuário por trás do nome (e não só um papel como "Diretoria"). */
  temPessoa: boolean;
  prazo: string;
  situacao: SituacaoEntrega;
  diasDeAtraso: number;
  competencia: string;
  motivo: string | null;
  motivoAtraso: string | null;
};

export type PlacarDeResponsavel = {
  responsavel: string;
  /** false = papel sem pessoa escolhida: aparece no placar, mas sem conversa individual nem reconhecimento. */
  temPessoa: boolean;
  noPrazo: number;
  comAtraso: number;
  atrasadas: number;
  emDia: number;
  canceladas: number;
  /** % entregue no prazo sobre as ações que já tinham de estar prontas (no prazo + com atraso + não entregues). null = nenhuma vencida ainda. */
  pctNoPrazo: number | null;
  /** Abaixo do mínimo: vai para conversa individual com a diretoria. */
  conversaIndividual: boolean;
};

/** Abaixo disto de entrega no prazo, o responsável vai para conversa individual (combinado com o CEO em 13/12/2026). */
export const PCT_MINIMO_NO_PRAZO = 70;

export type Cobranca = {
  /** Rótulo do mês do plano cobrado ("dezembro/2026"). */
  planoDe: string;
  acoes: LinhaCobranca[];
  /** Ações de planos mais antigos que continuam abertas e vencidas. */
  antigasAtrasadas: LinhaCobranca[];
  porResponsavel: PlacarDeResponsavel[];
  total: number;
  entreguesNoPrazo: number;
  naoEntregues: number;
  /** % do time no prazo (para a reunião geral — sem nomes de quem atrasou). */
  pctTimeNoPrazo: number | null;
  /** Quem entregou tudo o que vencia, no prazo — o reconhecimento da reunião geral. */
  reconhecimento: string[];
  /** Ações cobradas sem pessoa escolhida (só o papel sugerido). */
  semPessoa: number;
};

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const pct = (v: number) => `${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;

/** O mês fechado anterior a `hoje` (o relatório sai no início do mês seguinte). */
export function mesDeReferencia(hoje: Date): Periodo {
  const ano = hoje.getUTCFullYear();
  const mes0 = hoje.getUTCMonth();
  const inicio = new Date(Date.UTC(mes0 === 0 ? ano - 1 : ano, mes0 === 0 ? 11 : mes0 - 1, 1));
  return periodoDoMes(inicio);
}

function periodoDoMes(inicio: Date): Periodo {
  const fim = new Date(Date.UTC(inicio.getUTCFullYear(), inicio.getUTCMonth() + 1, 0));
  return {
    chave: "personalizado",
    inicio,
    fim,
    rotulo: `${MESES[inicio.getUTCMonth()]}/${inicio.getUTCFullYear()}`,
  };
}

function paraRanking(l: LinhaDoQuadro): LinhaRanking {
  return {
    nome: l.nome,
    ativos: l.ativos,
    saidas12m: l.saidas,
    turnover12mPct: l.turnover12mPct ?? 0,
    pedidos: l.pedidos,
    dispensasEmpresa: l.dispensasEmpresa,
    custo: l.custo,
  };
}

/** Os piores do ranking de 12 meses: equipes de verdade (sem balde "sem dono" nem amostra pequena), acima da meta. */
function piores(linhas: LinhaDoQuadro[], metaPct: number): LinhaRanking[] {
  return linhas
    .filter((l) => !linhaSemDono(l) && !l.amostraPequena && l.turnover12mPct !== null && l.turnover12mPct > metaPct)
    .sort((a, b) => (b.turnover12mPct ?? 0) - (a.turnover12mPct ?? 0) || b.saidas - a.saidas)
    .slice(0, MAX_RANKING)
    .map(paraRanking);
}

/** Pontos de atenção: frases curtas, do mais grave para o menos — o "leia isto primeiro". */
export function pontosDeAtencao(p: Omit<Panorama, "pontosDeAtencao" | "planoDeAcao" | "cobranca"> & { cobranca?: Cobranca | null }): string[] {
  const pts: string[] = [];
  const pl = p.placar;
  const cb = p.cobranca;
  if (cb && cb.naoEntregues > 0) {
    const nomes = cb.porResponsavel.filter((r) => r.atrasadas > 0).map((r) => `${r.responsavel} (${r.atrasadas})`).join(", ");
    pts.push(`Plano de ação cobrado: ${cb.naoEntregues} ${cb.naoEntregues === 1 ? "ação não foi entregue" : "ações não foram entregues"} no prazo — ${nomes}.`);
  }
  const conversa = cb?.porResponsavel.filter((r) => r.conversaIndividual) ?? [];
  if (conversa.length) {
    pts.push(`Abaixo de ${PCT_MINIMO_NO_PRAZO}% de entrega no prazo (conversa individual): ${conversa.map((r) => `${r.responsavel} (${pct(r.pctNoPrazo!)})`).join(", ")}.`);
  }
  const anoTxt = pl.emAndamento ? `em ${pl.ano} (até agora)` : `em ${pl.ano}`;
  if (pl.faixa === "vermelho") {
    pts.push(
      `Turnover ${anoTxt}: ${pct(pl.realizadoPct)} — acima do limite de ${pct(p.limitePct)}${pl.mesLimiteUltrapassado ? ` desde ${pl.mesLimiteUltrapassado}` : ""}. ${pl.desligamentos} desligamentos, ${brl(pl.custo.acimaDaMeta)} além do que a meta permitia.`,
    );
  } else if (pl.faixa === "amarelo") {
    pts.push(`Turnover ${anoTxt}: ${pct(pl.realizadoPct)} — passou da meta de ${pct(p.metaPct)}, ainda abaixo do limite de ${pct(p.limitePct)}.`);
  }
  if (pl.projecao && pl.projecao.faixa !== "verde") {
    pts.push(`No ritmo atual, o ano fecha com ${pl.projecao.desligamentos} desligamentos (${pct(pl.projecao.pct)}).`);
  }
  const delta = p.mes.desligados - p.mesAnterior.desligados;
  if (delta > 0) {
    pts.push(`${p.mesRotulo}: ${p.mes.desligados} desligamentos, ${delta} a mais que em ${p.mesAnteriorRotulo}.`);
  }
  if (p.mes.desligados >= 3 && p.pedidosNoMes / p.mes.desligados > 0.5) {
    pts.push(`A maioria das saídas do mês foi a pedido (${p.pedidosNoMes} de ${p.mes.desligados}) — sinal de retenção, não de corte.`);
  }
  if (p.contratacao12m.saidasAte90 > 0) {
    const g = p.gestoresContratacao[0];
    pts.push(
      `${p.contratacao12m.saidasAte90} pessoas saíram antes de 90 dias de casa nos últimos 12 meses (contratação errada)${g ? `; quem mais perdeu: ${g.nome} (${g.ate90})` : ""}.`,
    );
  }
  const pior = p.rankingGestores[0];
  if (pior && pior.turnover12mPct > p.limitePct) {
    pts.push(`Equipe com maior turnover: ${pior.nome} — ${pct(pior.turnover12mPct)} em 12 meses (${pior.saidas12m} saídas, ${pior.ativos} ativos hoje).`);
  }
  if (p.enps.geral && p.enps.geral.score < 0) {
    pts.push(`eNPS negativo (${p.enps.geral.score}): mais detratores que promotores — tende a virar pedido de demissão nos próximos meses.`);
  }
  const ferias = p.pendencias.find((x) => x.rotulo === ROTULOS_PENDENCIA.feriasVencidas);
  if (ferias) pts.push(`${ferias.total} ${ferias.total === 1 ? "pessoa está" : "pessoas estão"} com férias vencidas — risco de pagar em dobro (CLT art. 137).`);
  if (p.sinais.criticos > 0) pts.push(`${p.sinais.criticos} sinal(is) crítico(s) aberto(s) na Central de Sinais.`);
  if (p.sinais.parados > 0) pts.push(`${p.sinais.parados} sinal(is) aberto(s) há mais de ${DIAS_SINAL_PARADO} dias sem dono.`);
  if (p.semCausaNoMes > 0) pts.push(`${p.semCausaNoMes} saída(s) do mês sem causa registrada — sem isso não dá para saber o porquê.`);
  const ind = p.indicadores;
  if (ind.bonsDesempenhos.mes.length) {
    pts.push(`Perda de bons desempenhos: ${ind.bonsDesempenhos.mes.length} ${ind.bonsDesempenhos.mes.length === 1 ? "pessoa saiu" : "pessoas saíram"} no mês com avaliação alta — ${ind.bonsDesempenhos.mes.map(descreverBomDesempenho).join(", ")}.`);
  }
  const abs = ind.absenteismo;
  if (abs.registradas12m > 0 && abs.mes.pct !== null && abs.mes.pct > LIMITE_ABSENTEISMO_PCT) {
    pts.push(`Absenteísmo de ${pct(abs.mes.pct)} no mês (${abs.mes.diasFalta} dias de falta não abonada)${abs.mesAnterior.pct !== null ? `, contra ${pct(abs.mesAnterior.pct)} no mês anterior` : ""} — acima da referência de ${pct(LIMITE_ABSENTEISMO_PCT)}.`);
  }
  const acima = quadroAcimaDoNegocio(ind.quadroContraNegocio);
  if (acima !== null && ind.quadroContraNegocio) {
    const q = ind.quadroContraNegocio;
    pts.push(`Quadro crescendo mais que o negócio em ${q.ano}${q.emAndamento ? " (até agora)" : ""}: equipe ${pct(q.crescimentoQuadroPct!)} contra faturamento ${pct(q.crescimentoFaturamentoPct!)}.`);
  }
  return pts;
}

/**
 * Plano de ação sugerido (pedido do CEO, 13/12/2026: "um plano de ação junto
 * do relatório"). Uma ação por problema encontrado, do mais grave para o
 * menos grave, com responsável e prazo contados da data do relatório. As
 * práticas seguem o que o mercado recomenda para cada sintoma: conversa
 * individual com o gestor que concentra saídas, conversa de permanência com
 * quem fica quando as saídas são a pedido (o grupo não faz entrevista com quem
 * sai — decisão do CEO de 14/12/2026),
 * acompanhamento de 30/60/90 dias quando a saída é de gente nova, devolutiva
 * do eNPS às equipes. É sugestão: quem decide é a diretoria, e o registro
 * formal fica na Central de Sinais (onde a ação ganha dono e desfecho).
 */
export function planoDeAcao(p: Omit<Panorama, "pontosDeAtencao" | "planoDeAcao" | "cobranca"> & { cobranca?: Cobranca | null }, hoje: Date): AcaoDoPlano[] {
  const a: AcaoDoPlano[] = [];
  const add = (chave: string, acao: string, responsavel: string, dias: number) => {
    const prazoData = somarDiasUTC(hoje, dias);
    a.push({ chave, acao, responsavel, prazo: `até ${formatarData(prazoData)}`, prazoData });
  };
  const pl = p.placar;

  if (p.cobranca && p.cobranca.naoEntregues > 0) {
    const nomes = p.cobranca.porResponsavel.filter((r) => r.atrasadas > 0).map((r) => r.responsavel).join(", ");
    add("cobrar-atrasadas", `Cobrar as ${p.cobranca.naoEntregues} ações do plano anterior que não foram entregues (${nomes}): motivo do atraso e nova data, ou cancelamento com motivo, na tela de Planos de ação.`, "Diretoria", 5);
  }
  const abaixo = p.cobranca?.porResponsavel.filter((x) => x.conversaIndividual) ?? [];
  if (abaixo.length) {
    add(
      "conversas-individuais",
      `Conversa individual com quem ficou abaixo de ${PCT_MINIMO_NO_PRAZO}% de entrega no prazo: ${abaixo.map((r) => `${r.responsavel} (${pct(r.pctNoPrazo!)})`).join(", ")}. Entender os motivos e combinar o que muda.`,
      "Diretoria",
      10,
    );
  }
  if (pl.faixa !== "verde") {
    add("reuniao-gerentes", `Reunião de gerentes para apresentar o placar de desligamento (${pct(pl.realizadoPct)} contra meta de ${pct(p.metaPct)}) e o custo do ano; cada gestor do ranking traz o plano de retenção da própria equipe.`, "Diretoria", 7);
  }
  for (const g of p.rankingGestores.filter((x) => x.turnover12mPct > p.limitePct).slice(0, 3)) {
    add(`gestor:${g.nome}`, `Conversa individual com ${g.nome}: causas das ${g.saidas12m} saídas em 12 meses (${pct(g.turnover12mPct)}) e metas de retenção da equipe para o próximo trimestre.`, `Diretoria + ${g.nome}`, 15);
  }
  if (p.mes.desligados >= 3 && p.pedidosNoMes / p.mes.desligados > 0.5) {
    add("entrevistas-pedido", "Conversa de permanência (o que faria você ficar?) com quem continua nos setores que mais perderam gente a pedido, e causa de cada pedido de demissão registrada pelo RH com o gestor.", "RH", 30);
  }
  if (p.contratacao12m.saidasAte90 > 0) {
    const g = p.gestoresContratacao[0];
    add("contratacao-errada", `Revisar perfil da vaga e integração${g ? ` com ${g.nome}` : ""}; acompanhar todo contratado novo aos 30, 60 e 90 dias (${p.contratacao12m.saidasAte90} saíram antes de 90 dias no último ano).`, g ? `RH + ${g.nome}` : "RH + gestores", 30);
  }
  if (p.enps.geral && p.enps.geral.score < 0) {
    add("enps", `Devolutiva do eNPS (${p.enps.geral.score}) para as equipes e 3 ações de clima com dono e prazo, ouvindo os detratores.`, "RH + gestores", 30);
  }
  const ferias = p.pendencias.find((x) => x.rotulo === ROTULOS_PENDENCIA.feriasVencidas);
  if (ferias) {
    add("ferias-vencidas", `Programar as férias das ${ferias.total} pessoas com férias vencidas antes que vire pagamento em dobro.`, "RH + gestores", 15);
  }
  const prazos = p.pendencias.filter((x) => x.rotulo !== ROTULOS_PENDENCIA.feriasVencidas);
  if (prazos.length) {
    add("pendencias-prazo", `Zerar as pendências de prazo e risco: ${prazos.map((x) => `${x.rotulo.toLowerCase()} (${x.total})`).join(", ")}.`, "RH", 10);
  }
  if (p.sinais.criticos > 0 || p.sinais.parados > 0) {
    add("sinais", `Central de Sinais: dar dono e prazo aos sinais abertos${p.sinais.criticos ? ` — começando pelos ${p.sinais.criticos} críticos` : ""}${p.sinais.parados ? `; ${p.sinais.parados} estão parados há mais de ${DIAS_SINAL_PARADO} dias` : ""}.`, p.sinais.criticos ? "Diretoria + RH" : "RH", 5);
  }
  if (p.semCausaNoMes > 0) {
    add("saidas-sem-causa", `Registrar a causa das ${p.semCausaNoMes} saídas do mês que estão sem causa (sem isso o relatório não explica o porquê).`, "RH + gestores", 5);
  }
  if (p.indicadores.bonsDesempenhos.mes.length) {
    add("bons-desempenhos", `Revisar com o gestor a causa da saída de quem tinha avaliação alta (${p.indicadores.bonsDesempenhos.mes.map((b) => b.nome).join(", ")}) e conversa de permanência com os demais de avaliação alta dos mesmos setores.`, "RH + gestores", 15);
  }
  const absMes = p.indicadores.absenteismo;
  if (absMes.registradas12m > 0 && absMes.mes.pct !== null && absMes.mes.pct > LIMITE_ABSENTEISMO_PCT) {
    add("absenteismo", `Absenteísmo de ${pct(absMes.mes.pct)}: levantar na tela de Indicadores os setores com mais faltas e combinar com cada gestor o que muda (escala, conversa individual, saúde ocupacional).`, "RH + gestores", 15);
  }
  if (quadroAcimaDoNegocio(p.indicadores.quadroContraNegocio) !== null) {
    add("quadro-negocio", "Revisar as vagas abertas e as próximas contratações contra o crescimento do faturamento: toda posição nova precisa de justificativa de receita ou de produtividade.", "Diretoria", 15);
  }
  return a;
}


// ---------------------------------------------------------------
// Plano gravado e cobrança no mês seguinte
// ---------------------------------------------------------------

export const ORIGEM_RELATORIO_MENSAL = "RELATORIO_MENSAL";

/** Impressão digital do escopo: diretorias com escopos diferentes têm planos separados. */
export function chaveDoEscopo(escopo: string[]): string {
  return createHash("sha1").update([...escopo].sort().join(",")).digest("hex").slice(0, 10);
}

/** "2026-12" de um período mensal. */
export function competenciaDe(periodo: Periodo): string {
  return `${periodo.inicio.getUTCFullYear()}-${String(periodo.inicio.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function chaveOrigemDaAcao(competencia: string, escopo: string[], chaveAcao: string): string {
  return `${ORIGEM_RELATORIO_MENSAL}:${competencia}:${chaveDoEscopo(escopo)}:${chaveAcao}`;
}

function rotuloDaCompetencia(c: string): string {
  const [a, m] = c.split("-").map(Number);
  return `${MESES[m - 1]}/${a}`;
}

const DIA = 24 * 3600 * 1000;

/** Situação de uma ação no dia do relatório. Concluir até o fim do dia do prazo conta como no prazo. */
export function situacaoDaAcao(p: Pick<PlanoParaCobranca, "status" | "prazo" | "concluidoEm">, hoje: Date): { situacao: SituacaoEntrega; diasDeAtraso: number } {
  const fimDoPrazo = p.prazo.getTime() + DIA - 1;
  if (p.status === "CANCELADO") return { situacao: "CANCELADA", diasDeAtraso: 0 };
  if (p.status === "CONCLUIDO" && p.concluidoEm) {
    const atraso = Math.max(0, Math.ceil((p.concluidoEm.getTime() - fimDoPrazo) / DIA));
    return { situacao: atraso > 0 ? "COM_ATRASO" : "NO_PRAZO", diasDeAtraso: atraso };
  }
  if (hoje.getTime() > fimDoPrazo) return { situacao: "ATRASADA", diasDeAtraso: Math.ceil((hoje.getTime() - fimDoPrazo) / DIA) };
  return { situacao: "EM_DIA", diasDeAtraso: 0 };
}

/**
 * A cobrança do plano anterior: cada ação com a situação, e o placar por
 * responsável (pedido do CEO, 13/12/2026: "ver quem entregou e quem não
 * entregou, com nome"). Pura — testável sem banco.
 */
export function avaliarEntregas(planos: PlanoParaCobranca[], competenciaCobrada: string, hoje: Date): Cobranca | null {
  const linha = (p: PlanoParaCobranca): LinhaCobranca => {
    const { situacao, diasDeAtraso } = situacaoDaAcao(p, hoje);
    return {
      titulo: p.titulo,
      responsavel: p.responsavelNome?.trim() || "Sem responsável",
      temPessoa: !!p.responsavelId,
      prazo: formatarData(p.prazo),
      situacao,
      diasDeAtraso,
      competencia: p.competencia,
      motivo: p.motivoDecisao,
      motivoAtraso: p.motivoAtraso ?? null,
    };
  };
  const doMes = planos.filter((p) => p.competencia === competenciaCobrada).map(linha);
  const antigasAtrasadas = planos
    .filter((p) => p.competencia < competenciaCobrada)
    .map(linha)
    .filter((l) => l.situacao === "ATRASADA")
    .sort((a, b) => b.diasDeAtraso - a.diasDeAtraso);
  if (doMes.length === 0 && antigasAtrasadas.length === 0) return null;

  const placar = new Map<string, PlacarDeResponsavel>();
  for (const l of [...doMes, ...antigasAtrasadas]) {
    // A chave separa pessoa de papel: um usuário chamado "RH" não se mistura
    // com o papel "RH" que ninguém assumiu.
    const chave = `${l.temPessoa ? "p" : "r"}:${l.responsavel}`;
    const r = placar.get(chave) ?? {
      responsavel: l.responsavel, temPessoa: l.temPessoa, noPrazo: 0, comAtraso: 0, atrasadas: 0, emDia: 0, canceladas: 0, pctNoPrazo: null, conversaIndividual: false,
    };
    if (l.situacao === "NO_PRAZO") r.noPrazo++;
    else if (l.situacao === "COM_ATRASO") r.comAtraso++;
    else if (l.situacao === "ATRASADA") r.atrasadas++;
    else if (l.situacao === "EM_DIA") r.emDia++;
    else r.canceladas++;
    placar.set(chave, r);
  }
  for (const r of placar.values()) {
    const devidas = r.noPrazo + r.comAtraso + r.atrasadas;
    r.pctNoPrazo = devidas > 0 ? (r.noPrazo / devidas) * 100 : null;
    // Conversa individual é com gente: papel sem pessoa fica de fora.
    r.conversaIndividual = r.temPessoa && r.pctNoPrazo !== null && r.pctNoPrazo < PCT_MINIMO_NO_PRAZO;
  }
  const todosNoPlacar = [...placar.values()];
  const devidasTime = todosNoPlacar.reduce((s, r) => s + r.noPrazo + r.comAtraso + r.atrasadas, 0);
  const noPrazoTime = todosNoPlacar.reduce((s, r) => s + r.noPrazo, 0);
  const ordem: Record<SituacaoEntrega, number> = { ATRASADA: 0, COM_ATRASO: 1, EM_DIA: 2, CANCELADA: 3, NO_PRAZO: 4 };
  return {
    planoDe: rotuloDaCompetencia(competenciaCobrada),
    acoes: doMes.sort((a, b) => ordem[a.situacao] - ordem[b.situacao] || b.diasDeAtraso - a.diasDeAtraso),
    antigasAtrasadas,
    porResponsavel: [...placar.values()].sort((a, b) => b.atrasadas - a.atrasadas || b.comAtraso - a.comAtraso || a.responsavel.localeCompare(b.responsavel, "pt-BR")),
    total: doMes.length,
    entreguesNoPrazo: doMes.filter((l) => l.situacao === "NO_PRAZO").length,
    naoEntregues: doMes.filter((l) => l.situacao === "ATRASADA").length + antigasAtrasadas.length,
    pctTimeNoPrazo: devidasTime > 0 ? (noPrazoTime / devidasTime) * 100 : null,
    reconhecimento: todosNoPlacar
      .filter((r) => r.temPessoa && r.pctNoPrazo === 100)
      .map((r) => r.responsavel)
      .sort((a, b) => a.localeCompare(b, "pt-BR")),
    semPessoa: [...doMes, ...antigasAtrasadas].filter((l) => !l.temPessoa).length,
  };
}

/** Planos que relatórios anteriores gravaram para este escopo. */
async function carregarCobranca(escopo: string[], mesRef: Periodo, hoje: Date): Promise<Cobranca | null> {
  const marca = `:${chaveDoEscopo(escopo)}:`;
  const planos = await prisma.planoAcao.findMany({
    where: { origem: ORIGEM_RELATORIO_MENSAL, chaveOrigem: { contains: marca } },
    select: { titulo: true, responsavelId: true, responsavelNome: true, prazo: true, status: true, concluidoEm: true, motivoDecisao: true, motivoAtraso: true, chaveOrigem: true },
  });
  const atual = competenciaDe(mesRef);
  const anterior = competenciaDe(periodoDoMes(new Date(Date.UTC(mesRef.inicio.getUTCFullYear(), mesRef.inicio.getUTCMonth() - 1, 1))));
  const comCompetencia = planos
    .map((p) => ({ ...p, competencia: p.chaveOrigem?.split(":")[1] ?? "" }))
    // O plano do próprio mês ainda não é cobrado (acabou de nascer).
    .filter((p) => p.competencia && p.competencia < atual);
  return avaliarEntregas(comCompetencia, anterior, hoje);
}

export async function montarPanorama(escopo: string[], hoje: Date = hojeUTC()): Promise<Panorama | null> {
  if (escopo.length === 0) return null;
  const mesRef = mesDeReferencia(hoje);
  const mesAnt = periodoDoMes(new Date(Date.UTC(mesRef.inicio.getUTCFullYear(), mesRef.inicio.getUTCMonth() - 1, 1)));
  const doze: Periodo = { chave: "12m", inicio: somarMesesUTC(hoje, -12), fim: hoje, rotulo: "últimos 12 meses" };

  const [base, pendMapa, sinaisVivos, vagas, enps, cobranca, ausencias, ausencias12m, negocio] = await Promise.all([
    carregarBaseDaArea(escopo[0], escopo),
    pendenciasPorEmpresa(escopo),
    prisma.sinal.findMany({
      where: { empresaId: { in: escopo }, status: { in: STATUS_SINAL_VIVOS } },
      select: { gravidade: true, donoUserId: true, detectadoEm: true },
    }),
    prisma.vaga.findMany({ where: { empresaId: { in: escopo }, status: "ABERTA" }, select: { quantidade: true } }),
    enpsRecente(escopo, hoje),
    carregarCobranca(escopo, mesRef, hoje),
    // Falta = ausência aprovada e não abonada (o mesmo filtro do Painel e dos
    // Indicadores), que toque o mês anterior ou o de referência.
    prisma.ausencia.findMany({
      where: { empresaId: { in: escopo }, abonada: false, status: "APROVADA", dataInicio: { lte: mesRef.fim }, dataFim: { gte: mesAnt.inicio } },
      select: { dataInicio: true, dataFim: true, dias: true },
    }),
    prisma.ausencia.count({ where: { empresaId: { in: escopo }, dataInicio: { gte: doze.inicio } } }),
    indicadoresDoNegocio(escopo[0]),
  ]);

  const fichas: FichaDoPainel[] = base.fichas;
  const config = base.config;
  const ativosHoje = fichas.filter((f) => f.ativo).length;

  const mes = turnoverNoPeriodo(fichas, ativosHoje, mesRef.inicio, mesRef.fim, hoje);
  const mesAnterior = turnoverNoPeriodo(fichas, ativosHoje, mesAnt.inicio, mesAnt.fim, hoje);
  const placar = placarDaMeta(fichas, ativosHoje, mesRef.inicio.getUTCFullYear(), hoje, config);

  const saidas = fichas
    .filter((f) => ehDesligamento(f) && f.dataDesligamento! >= mesRef.inicio && f.dataDesligamento! <= mesRef.fim)
    .sort((a, b) => a.dataDesligamento!.getTime() - b.dataDesligamento!.getTime());
  const classe = (m: string | null): SaidaDoMes["quemDecidiu"] => {
    const c = classeDoMotivo(m);
    return c === "pedido" ? "a pedido" : c === "empresa" ? "pela empresa" : "outros";
  };
  const saidasDoMes: SaidaDoMes[] = saidas.map((f) => ({
    nome: f.nome,
    data: formatarData(f.dataDesligamento),
    setor: f.setor,
    gestor: f.gestorNome,
    causa: f.causaDesligamento ? causaDesligamentoLabel(f.causaDesligamento) : "não informada",
    quemDecidiu: classe(f.motivoDesligamento),
    diasDeCasa: diasDeCasaNaSaida(f),
  }));

  const motivos = motivosDasSaidas(fichas, mesRef, hoje);
  const porCausa = Object.entries(motivos.geral.porCausa)
    .filter(([, n]) => n > 0)
    .map(([c, n]) => ({ causa: c === SEM_CAUSA ? "Sem causa registrada" : causaDesligamentoLabel(c), total: n }))
    .sort((a, b) => b.total - a.total);

  const contr = contratacaoErrada(fichas, doze, hoje, formatarData);
  const gestoresContratacao = contr.porGestor
    .filter((l) => !linhaSemDono(l) && l.ate90 > 0)
    .sort((a, b) => b.ate90 - a.ate90)
    .slice(0, 3)
    .map((l) => ({ nome: l.nome, ate90: l.ate90, saidas: l.saidas }));

  const somaPend = zeradas();
  for (const p of pendMapa.values()) for (const k of Object.keys(somaPend) as (keyof Pendencias)[]) somaPend[k] += p[k];
  const pendencias = PENDENCIAS_DE_RISCO.filter((k) => somaPend[k] > 0).map((k) => ({ rotulo: ROTULOS_PENDENCIA[k], total: somaPend[k] }));

  const limiteParado = hoje.getTime() - DIAS_SINAL_PARADO * 24 * 3600 * 1000;

  // Perda de bons desempenhos: saídas dos últimos 12 meses (até o fim do mês
  // de referência) com a avaliação de gestor concluída de cada uma.
  const saidasDoze = fichas
    .filter((f) => ehDesligamento(f) && f.dataDesligamento! >= doze.inicio && f.dataDesligamento! <= mesRef.fim)
    .map((f) => ({ id: f.id, nome: f.nome, setor: f.setor, dataDesligamento: f.dataDesligamento! }));
  const avaliacoes = saidasDoze.length
    ? await prisma.avaliacaoDesempenho.findMany({
        where: { colaboradorId: { in: saidasDoze.map((s) => s.id) }, tipoAvaliador: "GESTOR", status: "CONCLUIDA", notaFinal: { not: null } },
        select: { colaboradorId: true, notaFinal: true, potencial: true, concluidaEm: true },
      })
    : [];
  const anoRef = mesRef.inicio.getUTCFullYear();
  const linhaDoAno = comparacaoAnual(fichas, ativosHoje, [anoRef], hoje, negocio)[0];
  const indicadores: IndicadoresDoMes = {
    absenteismo: {
      mes: absenteismoNoPeriodo(ausencias, mes.headcountMedio, mesRef.inicio, mesRef.fim),
      mesAnterior: absenteismoNoPeriodo(ausencias, mesAnterior.headcountMedio, mesAnt.inicio, mesAnt.fim),
      registradas12m: ausencias12m,
    },
    bonsDesempenhos: perdaDeBonsDesempenhos(
      saidasDoze,
      avaliacoes.map((a) => ({ ...a, notaFinal: a.notaFinal! })),
      mesRef.inicio,
      mesRef.fim,
    ),
    quadroContraNegocio: linhaDoAno
      ? {
          ano: anoRef,
          emAndamento: linhaDoAno.emAndamento,
          crescimentoQuadroPct: linhaDoAno.crescimentoQuadroPct,
          crescimentoFaturamentoPct: linhaDoAno.crescimentoFaturamentoPct,
          crescimentoClientesPct: linhaDoAno.crescimentoClientesPct,
        }
      : null,
  };

  const semPontos: Omit<Panorama, "pontosDeAtencao" | "planoDeAcao" | "cobranca"> & { cobranca?: Cobranca | null } = {
    competencia: competenciaDe(mesRef),
    mesRotulo: mesRef.rotulo,
    geradoEm: formatarData(hoje),
    empresas: escopo.length,
    quadroHoje: ativosHoje,
    mes,
    mesAnterior,
    mesAnteriorRotulo: mesAnt.rotulo,
    placar,
    saidasDoMes,
    porCausa,
    pedidosNoMes: motivos.geral.pedido,
    empresaNoMes: motivos.geral.empresa,
    semCausaNoMes: motivos.geral.porCausa[SEM_CAUSA] ?? 0,
    contratacao12m: {
      saidasAte90: contr.total.ate90,
      saidas: contr.total.saidas,
      admissoes: contr.total.admissoes,
      admissoesQueSairam: contr.total.admissoesQueSairam,
      pctAdmissoesQueSairam: contr.total.pctAdmissoesQueSairam,
    },
    gestoresContratacao,
    rankingSetores: piores(quadroPorSetor(fichas, doze, hoje, config), config.metaPct),
    rankingGestores: piores(quadroPorGestor(fichas, doze, hoje, config), config.metaPct),
    limitePct: config.limitePct,
    metaPct: config.metaPct,
    pendencias,
    sinais: {
      criticos: sinaisVivos.filter((s) => s.gravidade === "CRITICA").length,
      altos: sinaisVivos.filter((s) => s.gravidade === "ALTA").length,
      atencao: sinaisVivos.filter((s) => s.gravidade === "ATENCAO").length,
      parados: sinaisVivos.filter((s) => !s.donoUserId && s.detectadoEm.getTime() < limiteParado).length,
    },
    vagasAbertas: { vagas: vagas.length, posicoes: vagas.reduce((s, v) => s + v.quantidade, 0) },
    enps,
    indicadores,
  };
  const comCobranca = { ...semPontos, cobranca };
  return { ...comCobranca, pontosDeAtencao: pontosDeAtencao(comCobranca), planoDeAcao: planoDeAcao(comCobranca, hoje) };
}

/** eNPS das pesquisas P05-ENPS iniciadas nos últimos 75 dias no escopo, somadas. Abaixo do piso de anonimato, sem nota. */
async function enpsRecente(escopo: string[], hoje: Date): Promise<Panorama["enps"]> {
  const desde = new Date(hoje.getTime() - 75 * 24 * 3600 * 1000);
  const pesquisas = await prisma.pesquisa.findMany({
    where: { empresaId: { in: escopo }, modelo: "P05-ENPS", status: { in: ["ACTIVE", "FINISHED"] }, iniciadaEm: { gte: desde } },
    select: { id: true },
  });
  if (pesquisas.length === 0) return { geral: null, pesquisas: 0 };
  const itens = await prisma.respostaItem.findMany({
    where: { resposta: { pesquisaId: { in: pesquisas.map((p) => p.id) } }, pergunta: { tipo: "NPS_10" } },
    select: { valorNumerico: true },
  });
  const r = calcularResultadoEnps(itens);
  if (!r || r.total < N_MINIMO_ENPS) return { geral: null, pesquisas: pesquisas.length };
  return { geral: { score: r.score, respostas: r.total, zona: r.zona?.rotulo ?? null }, pesquisas: pesquisas.length };
}

// ---------------------------------------------------------------
// Texto e HTML do panorama (puros)
// ---------------------------------------------------------------

function escapar(t: string): string {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const COR_FAIXA = { verde: "#1b7f3b", amarelo: "#b7791f", vermelho: "#c53030" } as const;
const ROTULO_FAIXA = { verde: "dentro da meta", amarelo: "acima da meta", vermelho: "acima do limite" } as const;

const th = (t: string) => `<th style="text-align:left;padding:4px 8px;border-bottom:1px solid #ccc;font-size:12px;color:#555">${escapar(t)}</th>`;
const td = (t: string, extra = "") => `<td style="padding:4px 8px;border-bottom:1px solid #eee;font-size:13px${extra}">${escapar(t)}</td>`;
const h3 = (t: string) => `<h3 style="margin:24px 0 8px;font-size:15px;border-bottom:1px solid #ddd;padding-bottom:4px">${escapar(t)}</h3>`;
const tabela = (cab: string[], linhas: string[][]) =>
  `<table style="border-collapse:collapse;width:100%;margin:4px 0 8px"><tr>${cab.map(th).join("")}</tr>${linhas
    .map((l) => `<tr>${l.map((c) => td(c)).join("")}</tr>`)
    .join("")}</table>`;

function variacao(atual: number, anterior: number): string {
  const d = atual - anterior;
  return d === 0 ? "igual" : d > 0 ? `+${d}` : `${d}`;
}

export function renderizarPanorama(p: Panorama, linkPainel: string | null): { html: string; texto: string } {
  const h: string[] = [];
  const t: string[] = [];
  const pl = p.placar;

  h.push(`<h2 style="font-size:18px;margin:8px 0 4px">Relatório gerencial de RH — ${escapar(p.mesRotulo)}</h2>`);
  h.push(`<p style="margin:0 0 12px;color:#666;font-size:12px">${p.empresas} empresa(s) · quadro hoje: ${p.quadroHoje} pessoas · gerado em ${escapar(p.geradoEm)}</p>`);
  t.push(`RELATÓRIO GERENCIAL DE RH — ${p.mesRotulo}`, `${p.empresas} empresa(s) · quadro hoje: ${p.quadroHoje} pessoas`);

  // 1. Pontos de atenção
  if (p.pontosDeAtencao.length) {
    h.push(`<div style="background:#fff8e6;border-left:4px solid #b7791f;padding:8px 12px;margin:8px 0"><strong>Pontos de atenção</strong><ul style="margin:6px 0 0;padding-left:20px">`);
    for (const x of p.pontosDeAtencao) h.push(`<li style="margin-bottom:4px">${escapar(x)}</li>`);
    h.push(`</ul></div>`);
    t.push("", "PONTOS DE ATENÇÃO", ...p.pontosDeAtencao.map((x) => `- ${x}`));
  } else {
    h.push(`<p style="background:#eef8f1;border-left:4px solid #1b7f3b;padding:8px 12px">Nenhum ponto de atenção neste mês.</p>`);
    t.push("", "Nenhum ponto de atenção neste mês.");
  }

  // 1a. Cobrança do plano anterior
  const cb = p.cobranca;
  if (cb) {
    h.push(h3(`Cobrança do plano de ação de ${cb.planoDe}`));
    h.push(`<p style="margin:4px 0;font-size:13px">${cb.entreguesNoPrazo} de ${cb.total} ações entregues no prazo · <strong style="color:${cb.naoEntregues ? "#c53030" : "#1b7f3b"}">${cb.naoEntregues} não entregues</strong></p>`);
    h.push(
      tabela(
        ["Responsável", "% no prazo", "No prazo", "Com atraso", "Não entregues", "Em andamento", "Canceladas", ""],
        cb.porResponsavel.map((r) => [
          r.temPessoa ? r.responsavel : `${r.responsavel} (sem pessoa definida)`,
          r.pctNoPrazo === null ? "—" : pct(r.pctNoPrazo),
          String(r.noPrazo),
          String(r.comAtraso),
          String(r.atrasadas),
          String(r.emDia),
          String(r.canceladas),
          r.conversaIndividual ? "Conversa individual" : "",
        ]),
      ),
    );
    if (cb.semPessoa > 0) {
      h.push(`<p style="font-size:12px;color:#c53030;margin:0 0 8px">${cb.semPessoa} ${cb.semPessoa === 1 ? "ação ficou" : "ações ficaram"} sem pessoa escolhida (só o papel sugerido) — sem nome, ninguém é cobrado. Escolha o responsável na tela Planos de ação.</p>`);
    }
    const todas = [...cb.acoes, ...cb.antigasAtrasadas];
    h.push(
      tabela(
        ["Ação", "Responsável", "Prazo", "Situação"],
        todas.map((l) => [
          l.titulo,
          l.responsavel,
          l.prazo,
          `${ROTULO_SITUACAO[l.situacao]}${l.diasDeAtraso ? ` (${l.diasDeAtraso} dias)` : ""}${l.motivo ? ` — ${l.motivo}` : ""}${l.motivoAtraso ? ` — motivo do atraso: ${l.motivoAtraso}` : l.situacao === "ATRASADA" ? " — sem motivo informado" : ""}${cb.antigasAtrasadas.includes(l) ? ` · plano de ${rotuloDaCompetencia(l.competencia)}` : ""}`,
        ]),
      ),
    );
    h.push(
      `<div style="background:#eef6ff;border-left:4px solid #2b6cb0;padding:8px 12px;margin:8px 0;font-size:13px"><strong>Para a reunião geral</strong> (sem expor quem atrasou — a cobrança individual é em conversa a dois):<br>Time: ${cb.pctTimeNoPrazo === null ? "nenhuma ação vencida ainda" : `${pct(cb.pctTimeNoPrazo)} das ações entregues no prazo`}.${cb.reconhecimento.length ? `<br>Reconhecimento — entregaram tudo no prazo: <strong>${escapar(cb.reconhecimento.join(", "))}</strong>.` : ""}</div>`,
    );
    t.push(
      "",
      `COBRANÇA DO PLANO DE ${cb.planoDe.toUpperCase()}: ${cb.entreguesNoPrazo}/${cb.total} no prazo, ${cb.naoEntregues} não entregues`,
      ...cb.porResponsavel.map((r) => `- ${r.responsavel}${r.temPessoa ? "" : " (sem pessoa definida)"}: ${r.pctNoPrazo === null ? "—" : pct(r.pctNoPrazo)} no prazo (${r.noPrazo} no prazo, ${r.comAtraso} com atraso, ${r.atrasadas} não entregues, ${r.emDia} em andamento)${r.conversaIndividual ? " — CONVERSA INDIVIDUAL" : ""}`),
      `Reunião geral: time ${cb.pctTimeNoPrazo === null ? "—" : pct(cb.pctTimeNoPrazo)} no prazo${cb.reconhecimento.length ? `; reconhecimento: ${cb.reconhecimento.join(", ")}` : ""}`,
      ...(cb.semPessoa ? [`${cb.semPessoa} ações sem pessoa escolhida — escolha o responsável na tela Planos de ação.`] : []),
      ...todas.map((l) => `  · ${l.titulo} — ${l.responsavel} — ${ROTULO_SITUACAO[l.situacao]}${l.diasDeAtraso ? ` (${l.diasDeAtraso} dias)` : ""}`),
    );
  }

  // 1b. Plano de ação
  if (p.planoDeAcao.length) {
    h.push(h3(`Plano de ação sugerido (${p.planoDeAcao.length})`));
    h.push(tabela(["#", "Ação", "Responsável", "Prazo"], p.planoDeAcao.map((x, i) => [String(i + 1), x.acao, x.responsavel, x.prazo])));
    h.push(`<p style="font-size:12px;color:#666;margin:0 0 8px">Gerado a partir dos números do mês e já registrado na tela Planos de ação. O responsável aqui é o papel sugerido: escolha lá a pessoa de cada ação (entre os usuários do sistema) e marque o que for concluído (ou cancele com motivo). O relatório do mês que vem cobra cada pessoa pelo nome.</p>`);
    t.push("", "PLANO DE AÇÃO SUGERIDO", ...p.planoDeAcao.map((x, i) => `${i + 1}. ${x.acao} — ${x.responsavel}, ${x.prazo}`));
  }

  // 2. Meta do ano
  h.push(h3(`Meta de desligamento ${pl.ano}`));
  h.push(
    `<p style="margin:4px 0"><span style="color:${COR_FAIXA[pl.faixa]};font-weight:bold">${pct(pl.realizadoPct)} — ${ROTULO_FAIXA[pl.faixa]}</span> · ${pl.desligamentos} desligamentos sobre quadro médio de ${Math.round(pl.quadroMedio)} · meta ${pct(p.metaPct)} (${pl.metaPessoas} pessoas) · limite ${pct(p.limitePct)} (${pl.limitePessoas} pessoas)</p>`,
  );
  h.push(
    `<p style="margin:4px 0">Custo estimado no ano: <strong>${brl(pl.custo.total)}</strong> (${brl(pl.custo.porDesligamento)} por desligamento)${pl.custo.acimaDaMeta > 0 ? ` · <span style="color:#c53030">${brl(pl.custo.acimaDaMeta)} acima da meta</span>` : ""}</p>`,
  );
  if (pl.projecao) h.push(`<p style="margin:4px 0">Projeção para 31/12: ${pl.projecao.desligamentos} desligamentos (${pct(pl.projecao.pct)}).</p>`);
  t.push(
    "",
    `META DE DESLIGAMENTO ${pl.ano}: ${pct(pl.realizadoPct)} (${ROTULO_FAIXA[pl.faixa]}) — ${pl.desligamentos} desligamentos; meta ${pct(p.metaPct)}, limite ${pct(p.limitePct)}`,
    `Custo estimado no ano: ${brl(pl.custo.total)}${pl.custo.acimaDaMeta > 0 ? ` (${brl(pl.custo.acimaDaMeta)} acima da meta)` : ""}`,
  );

  // 3. Movimento do mês
  h.push(h3(`Movimento de ${p.mesRotulo}`));
  h.push(
    tabela(
      ["", p.mesRotulo, p.mesAnteriorRotulo, "Variação"],
      [
        ["Admissões", String(p.mes.admissoes), String(p.mesAnterior.admissoes), variacao(p.mes.admissoes, p.mesAnterior.admissoes)],
        ["Desligamentos", String(p.mes.desligados), String(p.mesAnterior.desligados), variacao(p.mes.desligados, p.mesAnterior.desligados)],
        ["Saldo", String(p.mes.admissoes - p.mes.desligados), String(p.mesAnterior.admissoes - p.mesAnterior.desligados), ""],
        ["Turnover do mês", pct(p.mes.taxaPct), pct(p.mesAnterior.taxaPct), ""],
        ["Quadro no fim do mês", String(p.mes.headcountFim), String(p.mesAnterior.headcountFim), variacao(p.mes.headcountFim, p.mesAnterior.headcountFim)],
      ],
    ),
  );
  h.push(`<p style="margin:4px 0;font-size:13px">Das saídas do mês: <strong>${p.pedidosNoMes}</strong> a pedido do colaborador · <strong>${p.empresaNoMes}</strong> por decisão da empresa.</p>`);
  t.push(
    "",
    `MOVIMENTO DE ${p.mesRotulo.toUpperCase()}: ${p.mes.admissoes} admissões, ${p.mes.desligados} desligamentos (${variacao(p.mes.desligados, p.mesAnterior.desligados)} vs ${p.mesAnteriorRotulo}), turnover ${pct(p.mes.taxaPct)}`,
    `Saídas: ${p.pedidosNoMes} a pedido, ${p.empresaNoMes} pela empresa`,
  );

  // 4. Por que saíram
  if (p.porCausa.length) {
    h.push(h3("Por que saíram (causa gerencial)"));
    h.push(tabela(["Causa", "Saídas"], p.porCausa.map((c) => [c.causa, String(c.total)])));
    t.push("", "POR QUE SAÍRAM", ...p.porCausa.map((c) => `- ${c.causa}: ${c.total}`));
  }

  // 5. Quem saiu
  if (p.saidasDoMes.length) {
    h.push(h3(`Quem saiu em ${p.mesRotulo} (${p.saidasDoMes.length})`));
    const lista = p.saidasDoMes.slice(0, MAX_SAIDAS_LISTADAS);
    h.push(
      tabela(
        ["Nome", "Saída", "Setor", "Gestor", "Causa", "Decisão", "Tempo de casa"],
        lista.map((s) => [s.nome, s.data, s.setor, s.gestor, s.causa, s.quemDecidiu, s.diasDeCasa === null ? "—" : `${s.diasDeCasa} dias`]),
      ),
    );
    if (p.saidasDoMes.length > lista.length) h.push(`<p style="font-size:12px;color:#666">e mais ${p.saidasDoMes.length - lista.length} — lista completa na tela de Desligamentos.</p>`);
    t.push("", `QUEM SAIU (${p.saidasDoMes.length})`, ...lista.map((s) => `- ${s.nome} — ${s.data} · ${s.setor} · gestor: ${s.gestor} · causa: ${s.causa} · ${s.quemDecidiu}`));
  }

  // 6. Contratação errada
  h.push(h3("Contratação errada (últimos 12 meses)"));
  const c = p.contratacao12m;
  h.push(
    `<p style="margin:4px 0;font-size:13px"><strong>${c.saidasAte90}</strong> de ${c.saidas} saídas foram de pessoas com menos de 90 dias de casa. Das ${c.admissoes} contratações do período, <strong>${c.admissoesQueSairam}</strong> já saíram${c.pctAdmissoesQueSairam !== null ? ` (${pct(c.pctAdmissoesQueSairam)})` : ""}.</p>`,
  );
  if (p.gestoresContratacao.length) {
    h.push(tabela(["Gestor", "Saídas antes de 90 dias", "Saídas no período"], p.gestoresContratacao.map((g) => [g.nome, String(g.ate90), String(g.saidas)])));
  }
  t.push("", `CONTRATAÇÃO ERRADA (12m): ${c.saidasAte90} saídas antes de 90 dias; ${c.admissoesQueSairam} de ${c.admissoes} contratados já saíram`);

  // 7. Rankings
  const rank = (titulo: string, linhas: LinhaRanking[], col: string) => {
    if (!linhas.length) return;
    h.push(h3(titulo));
    h.push(
      tabela(
        [col, "Ativos", "Saídas 12m", "Turnover 12m", "A pedido", "Pela empresa", "Custo"],
        linhas.map((l) => [l.nome, String(l.ativos), String(l.saidas12m), pct(l.turnover12mPct), String(l.pedidos), String(l.dispensasEmpresa), brl(l.custo)]),
      ),
    );
    t.push("", titulo.toUpperCase(), ...linhas.map((l) => `- ${l.nome}: ${pct(l.turnover12mPct)} (${l.saidas12m} saídas, ${l.ativos} ativos, ${brl(l.custo)})`));
  };
  rank("Gestores com turnover acima da meta (12 meses)", p.rankingGestores, "Gestor");
  rank("Setores com turnover acima da meta (12 meses)", p.rankingSetores, "Setor");

  // 7b. Indicadores de pessoas (v1.225.0)
  const ind = p.indicadores;
  const sinal = (v: number) => `${v > 0 ? "+" : ""}${pct(v)}`;
  const linhasInd: string[][] = [];
  const abs = ind.absenteismo;
  linhasInd.push([
    `Absenteísmo de ${p.mesRotulo}`,
    abs.registradas12m === 0
      ? "sem ausências registradas no sistema nos últimos 12 meses — o número só existe quando as faltas são lançadas em Ausências"
      : `${abs.mes.pct === null ? "—" : pct(abs.mes.pct)} (${abs.mes.diasFalta} dias de falta não abonada) · mês anterior ${abs.mesAnterior.pct === null ? "—" : pct(abs.mesAnterior.pct)} · referência até ${pct(LIMITE_ABSENTEISMO_PCT)}`,
  ]);
  const bd = ind.bonsDesempenhos;
  linhasInd.push([
    "Perda de bons desempenhos no mês",
    bd.saidasNoMes === 0
      ? "nenhuma saída no mês"
      : bd.avaliadasNoMes === 0
        ? `nenhuma das ${bd.saidasNoMes} saídas tinha avaliação de gestor concluída`
        : `${bd.mes.length} de ${bd.avaliadasNoMes} saídas avaliadas${bd.mes.length ? ` — ${bd.mes.map(descreverBomDesempenho).join(", ")}` : ""} (${bd.saidasNoMes - bd.avaliadasNoMes} saídas sem avaliação)`,
  ]);
  linhasInd.push([
    "Perda de bons desempenhos em 12 meses",
    bd.doze.avaliadas === 0
      ? `nenhuma das ${bd.doze.saidas} saídas tinha avaliação de gestor concluída`
      : `${bd.doze.bons} de ${bd.doze.avaliadas} saídas avaliadas (${pct((bd.doze.bons / bd.doze.avaliadas) * 100)}) · ${bd.doze.saidas} saídas no total`,
  ]);
  const q = ind.quadroContraNegocio;
  linhasInd.push([
    q ? `Quadro contra o negócio em ${q.ano}${q.emAndamento ? " (até agora)" : ""}` : "Quadro contra o negócio",
    !q
      ? "—"
      : `equipe ${q.crescimentoQuadroPct === null ? "—" : sinal(q.crescimentoQuadroPct)} · faturamento ${q.crescimentoFaturamentoPct === null ? "não informado" : sinal(q.crescimentoFaturamentoPct)} · clientes ${q.crescimentoClientesPct === null ? "não informado" : sinal(q.crescimentoClientesPct)}${q.crescimentoFaturamentoPct === null ? " (a diretoria informa em Desligamentos → Comparações)" : ""}`,
  ]);
  h.push(h3("Indicadores de pessoas"));
  h.push(tabela(["Indicador", "Situação"], linhasInd));
  h.push(`<p style="font-size:11px;color:#888;margin:0 0 8px">Absenteísmo = dias de falta aprovada e não abonada ÷ (quadro médio × dias do mês). Bom desempenho = última avaliação de gestor concluída antes da saída com nota na faixa Alta (≥ 3,75) ou potencial Alto, o mesmo corte do nine-box.</p>`);
  t.push("", "INDICADORES DE PESSOAS", ...linhasInd.map(([a, b]) => `- ${a}: ${b}`));

  // 8. Clima, riscos e operação
  h.push(h3("Clima, riscos e operação"));
  const linhasOp: string[][] = [];
  linhasOp.push([
    "eNPS (pesquisas recentes)",
    p.enps.geral ? `${p.enps.geral.score}${p.enps.geral.zona ? ` — ${p.enps.geral.zona}` : ""} (${p.enps.geral.respostas} respostas)` : p.enps.pesquisas ? "respostas abaixo do mínimo para mostrar nota" : "sem pesquisa recente",
  ]);
  linhasOp.push(["Sinais abertos na Central", `${p.sinais.criticos} críticos · ${p.sinais.altos} altos · ${p.sinais.atencao} atenção${p.sinais.parados ? ` · ${p.sinais.parados} parados sem dono` : ""}`]);
  linhasOp.push(["Vagas abertas", `${p.vagasAbertas.vagas} vagas (${p.vagasAbertas.posicoes} posições)`]);
  for (const x of p.pendencias) linhasOp.push([x.rotulo, String(x.total)]);
  h.push(tabela(["Item", "Situação"], linhasOp));
  t.push("", "CLIMA, RISCOS E OPERAÇÃO", ...linhasOp.map(([a, b]) => `- ${a}: ${b}`));

  if (linkPainel) {
    h.push(`<p style="margin:12px 0"><a href="${escapar(linkPainel)}">Abrir o painel de Desligamentos →</a></p>`);
    t.push("", `Painel de Desligamentos: ${linkPainel}`);
  }
  h.push(`<p style="font-size:11px;color:#888">Mesmos números das telas do sistema (Desligamentos, Pendências, Central de Sinais). Transferências entre empresas do grupo não contam como desligamento. Custo = custo mínimo por desligamento configurado em Desligamentos.</p>`);

  return { html: h.join(""), texto: t.join("\n") };
}

/**
 * Grava o plano sugerido na tela Planos de ação (uma vez por mês e escopo —
 * `chaveOrigem` única). É o que permite o relatório seguinte cobrar quem
 * entregou. Gravado no CNPJ de menor id do escopo: a tela de Planos lista
 * tudo o que o usuário enxerga, então qualquer CNPJ do escopo serve, e fixar
 * um evita a mesma ação em dois lugares.
 */
export async function registrarPlanoDoRelatorio(escopo: string[], panorama: Pick<Panorama, "competencia" | "mesRotulo" | "planoDeAcao">): Promise<number> {
  if (escopo.length === 0 || panorama.planoDeAcao.length === 0) return 0;
  const empresaId = [...escopo].sort()[0];
  const r = await prisma.planoAcao.createMany({
    data: panorama.planoDeAcao.map((a) => ({
      empresaId,
      titulo: a.acao.length > 180 ? `${a.acao.slice(0, 177)}...` : a.acao,
      descricao: `Ação sugerida pelo relatório gerencial de RH de ${panorama.mesRotulo}.\n\n${a.acao}\n\nResponsável sugerido: ${a.responsavel}. Escolha a pessoa na coluna Responsável — é por ela que o relatório do mês seguinte cobra a entrega.`,
      responsavelNome: a.responsavel,
      prazo: a.prazoData,
      origem: ORIGEM_RELATORIO_MENSAL,
      chaveOrigem: chaveOrigemDaAcao(panorama.competencia, escopo, a.chave),
      criadoPorNome: "Relatório gerencial mensal",
    })),
    skipDuplicates: true,
  });
  return r.count;
}
