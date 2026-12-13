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
import { prisma } from "@/lib/prisma";
import { formatarData, hojeUTC, somarMesesUTC } from "@/lib/datas";
import { carregarBaseDaArea } from "@/lib/desligamentos/base";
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
import { contratacaoErrada, diasDeCasaNaSaida, motivosDasSaidas, SEM_CAUSA } from "@/lib/desligamentos/analises";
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
  pontosDeAtencao: string[];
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
export function pontosDeAtencao(p: Omit<Panorama, "pontosDeAtencao">): string[] {
  const pts: string[] = [];
  const pl = p.placar;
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
  return pts;
}

export async function montarPanorama(escopo: string[], hoje: Date = hojeUTC()): Promise<Panorama | null> {
  if (escopo.length === 0) return null;
  const mesRef = mesDeReferencia(hoje);
  const mesAnt = periodoDoMes(new Date(Date.UTC(mesRef.inicio.getUTCFullYear(), mesRef.inicio.getUTCMonth() - 1, 1)));
  const doze: Periodo = { chave: "12m", inicio: somarMesesUTC(hoje, -12), fim: hoje, rotulo: "últimos 12 meses" };

  const [base, pendMapa, sinaisVivos, vagas, enps] = await Promise.all([
    carregarBaseDaArea(escopo[0], escopo),
    pendenciasPorEmpresa(escopo),
    prisma.sinal.findMany({
      where: { empresaId: { in: escopo }, status: { in: STATUS_SINAL_VIVOS } },
      select: { gravidade: true, donoUserId: true, detectadoEm: true },
    }),
    prisma.vaga.findMany({ where: { empresaId: { in: escopo }, status: "ABERTA" }, select: { quantidade: true } }),
    enpsRecente(escopo, hoje),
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

  const semPontos: Omit<Panorama, "pontosDeAtencao"> = {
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
  };
  return { ...semPontos, pontosDeAtencao: pontosDeAtencao(semPontos) };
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
