// Teste do resumo mensal de alertas (lib/alertas-resumo-mensal.ts) — só a
// parte pura: agrupamento por pessoa e montagem do e-mail. Sem banco, sem SMTP.
//
//   npx tsx scripts/test-alertas-resumo-mensal.ts
import { agruparPorDestinatario, montarResumo } from "../lib/alertas-resumo-mensal";
import type { ItemAlerta } from "../lib/alertas";
import { avaliarEntregas, chaveOrigemDaAcao, mesDeReferencia, planoDeAcao, pontosDeAtencao, renderizarPanorama, situacaoDaAcao, type Panorama, type PlanoParaCobranca } from "../lib/relatorio-gerencial-mensal";
import { writeFileSync } from "node:fs";

let falhas = 0;
function ok(cond: boolean, msg: string) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    falhas++;
    console.error(`  ✗ FALHOU: ${msg}`);
  }
}

process.env.NEXT_PUBLIC_APP_URL = "https://rh.exemplo.com/";

const diretor = { email: "Diretor@Exemplo.com", nome: "Diretor" };
const gestorVendas = { email: "gestor@exemplo.com", nome: "Gestor Vendas" };

const itens: ItemAlerta[] = [
  {
    tipo: "AL10",
    empresaId: "emp1",
    empresaNome: "Empresa Um",
    titulo: '3 desligamentos no setor "Vendas" nos últimos 90 dias — turnover concentrado, vale investigar.',
    detalhes: [
      "Ana — saiu em 01/10/2026 · gestor: Rogério · causa: Desempenho",
      "Bruno <script> — saiu em 05/11/2026 · gestor: gestor não informado · causa: causa não informada",
    ],
    destinatarios: [diretor],
  },
  {
    tipo: "AL09",
    empresaId: "emp2",
    empresaNome: "Empresa Dois",
    titulo: 'Plano de ação "X" venceu em 29/11/2026 e ainda não foi concluído.',
    detalhes: [],
    destinatarios: [diretor, { email: "diretor@exemplo.com", nome: "Diretor" }],
  },
  {
    tipo: "AL08",
    empresaId: "emp1",
    empresaNome: "Empresa Um",
    titulo: 'Taxa de resposta do setor "Vendas" na pesquisa "eNPS" está em 18% (5/28), abaixo da meta de 60%.',
    detalhes: [],
    destinatarios: [diretor, gestorVendas, { email: null, nome: "Sem e-mail" }],
  },
];

console.log("Agrupamento\n");
const grupos = agruparPorDestinatario(itens);
ok(grupos.size === 2, `2 pessoas com e-mail (achou ${grupos.size})`);
ok(grupos.get("diretor@exemplo.com")?.itens.length === 3, "diretor recebe os 3 itens num só e-mail, sem duplicar");
ok(grupos.get("gestor@exemplo.com")?.itens.length === 1, "gestor recebe só o item do setor dele");

console.log("\nMontagem\n");
const r = montarResumo("Diretor", grupos.get("diretor@exemplo.com")!.itens, 2027, 1);
ok(r.assunto === "[RH] Resumo mensal de alertas — janeiro/2027 (3 itens)", `assunto: ${r.assunto}`);
ok(r.texto.indexOf("Desligamentos") < r.texto.indexOf("Planos de ação") && r.texto.indexOf("Planos de ação") < r.texto.indexOf("Taxa de resposta"), "ordem das seções: desligamentos, planos, taxa");
ok(r.texto.includes("Ana — saiu em 01/10/2026 · gestor: Rogério · causa: Desempenho"), "traz quem saiu, gestor e causa");
ok(r.html.includes("https://rh.exemplo.com/rh/emp1/desligamentos"), "link para Desligamentos da empresa");
ok(r.html.includes("https://rh.exemplo.com/rh/emp2/sinais"), "link para a Central de Sinais");
ok(!r.html.includes("<script>") && r.html.includes("&lt;script&gt;"), "HTML escapa nomes");

const r1 = montarResumo("Gestor", grupos.get("gestor@exemplo.com")!.itens, 2027, 1);
ok(r1.assunto.endsWith("(1 item)") && !r1.texto.includes("Desligamentos concentrados"), "e-mail do gestor só com a seção dele");

console.log("\nRelatório gerencial\n");
ok(mesDeReferencia(new Date(Date.UTC(2027, 0, 1))).rotulo === "dezembro/2026", "em 01/01/2027 o mês de referência é dezembro/2026");
ok(mesDeReferencia(new Date(Date.UTC(2026, 11, 3))).fim.getUTCDate() === 30, "novembro termina no dia 30");

const turn = (adm: number, desl: number, fim: number) => ({
  desligados: desl, admissoes: adm, saidasPorTransferencia: 0, entradasPorTransferencia: 0,
  headcountInicio: fim - adm + desl, headcountFim: fim, headcountMedio: fim, taxaPct: (desl / fim) * 100,
});
const base: Omit<Panorama, "pontosDeAtencao" | "planoDeAcao" | "cobranca"> = {
  competencia: "2026-12",
  mesRotulo: "dezembro/2026", geradoEm: "01/01/2027", empresas: 6, quadroHoje: 410,
  mes: turn(12, 18, 410), mesAnterior: turn(15, 9, 416), mesAnteriorRotulo: "novembro/2026",
  placar: {
    ano: 2026, emAndamento: false, quadroMedio: 400, desligamentos: 88, realizadoPct: 22, metaPessoas: 40, limitePessoas: 60,
    faixa: "vermelho", projecao: null, mesMetaUltrapassada: "jun/2026", mesLimiteUltrapassado: "set/2026", serie: [], transferencias: 4,
    custo: { porDesligamento: 4000, total: 352000, acimaDaMeta: 192000, acimaDoLimite: 112000 },
  },
  saidasDoMes: [{ nome: "Ana", data: "05/12/2026", setor: "Vendas", gestor: "Rogério", causa: "Desempenho", quemDecidiu: "pela empresa", diasDeCasa: 45 }],
  porCausa: [{ causa: "Pedido do colaborador", total: 10 }, { causa: "Sem causa registrada", total: 3 }],
  pedidosNoMes: 10, empresaNoMes: 7, semCausaNoMes: 3,
  contratacao12m: { saidasAte90: 14, saidas: 88, admissoes: 120, admissoesQueSairam: 30, pctAdmissoesQueSairam: 25 },
  gestoresContratacao: [{ nome: "Rogério", ate90: 5, saidas: 12 }],
  rankingSetores: [{ nome: "Vendas", ativos: 30, saidas12m: 15, turnover12mPct: 45, pedidos: 9, dispensasEmpresa: 6, custo: 60000 }],
  rankingGestores: [{ nome: "Rogério", ativos: 20, saidas12m: 12, turnover12mPct: 52, pedidos: 7, dispensasEmpresa: 5, custo: 48000 }],
  limitePct: 15, metaPct: 10,
  pendencias: [{ rotulo: "Férias a programar ou em dobra", total: 7 }],
  sinais: { criticos: 1, altos: 4, atencao: 2, parados: 3 },
  vagasAbertas: { vagas: 3, posicoes: 5 },
  enps: { geral: { score: -12, respostas: 60, zona: "Crítica" }, pesquisas: 4 },
  indicadores: {
    absenteismo: { mes: { diasFalta: 63, pct: 4.2 }, mesAnterior: { diasFalta: 30, pct: 2 }, registradas12m: 40 },
    bonsDesempenhos: {
      mes: [{ nome: "Paula Lima", setor: "Vendas", nota: 4.5, potencial: "ALTO" }],
      saidasNoMes: 15,
      avaliadasNoMes: 6,
      doze: { saidas: 90, avaliadas: 40, bons: 9 },
    },
    quadroContraNegocio: { ano: 2026, emAndamento: false, crescimentoQuadroPct: 12, crescimentoFaturamentoPct: 5, crescimentoClientesPct: 8 },
  },
};
const indicadoresNeutros = {
  absenteismo: { mes: { diasFalta: 0, pct: 0 }, mesAnterior: { diasFalta: 0, pct: 0 }, registradas12m: 0 },
  bonsDesempenhos: { mes: [], saidasNoMes: 0, avaliadasNoMes: 0, doze: { saidas: 0, avaliadas: 0, bons: 0 } },
  quadroContraNegocio: null,
};
const pontos = pontosDeAtencao(base);
ok(pontos[0].startsWith("Turnover em 2026: 22%") && pontos[0].includes("R$"), `1º ponto é o placar do ano: ${pontos[0]}`);
ok(pontos.some((x) => x.includes("9 a mais")), "compara com o mês anterior");
ok(pontos.some((x) => x.includes("a pedido")), "aponta maioria a pedido");
ok(pontos.some((x) => x.includes("antes de 90 dias")), "aponta contratação errada");
ok(pontos.some((x) => x.includes("eNPS negativo")), "aponta eNPS negativo");
ok(pontos.some((x) => x.includes("férias em dobra ou perto do prazo")), "aponta férias perto da dobra");
ok(pontos.some((x) => x.startsWith("Perda de bons desempenhos: 1 pessoa saiu") && x.includes("Paula Lima (Vendas, nota 4,5, potencial alto)")), "aponta a perda de bom desempenho, com nome");
ok(pontos.some((x) => x.startsWith("Absenteísmo de 4,2%") && x.includes("2% no mês anterior")), "aponta absenteísmo acima de 3%, com o mês anterior");
ok(pontos.some((x) => x.includes("Quadro crescendo mais que o negócio em 2026") && x.includes("12%") && x.includes("5%")), "aponta quadro crescendo mais que o faturamento");
const semAusencias = pontosDeAtencao({ ...base, indicadores: { ...base.indicadores, absenteismo: { ...base.indicadores.absenteismo, registradas12m: 0 } } });
ok(!semAusencias.some((x) => x.startsWith("Absenteísmo")), "sem ausências lançadas no ano, não acusa absenteísmo (0 não quer dizer nada)");
console.log("\nCobrança do plano anterior\n");
const HOJE_REL = new Date(Date.UTC(2027, 0, 1, 12));
const d = (a: number, m: number, dia: number) => new Date(Date.UTC(a, m - 1, dia));
const prazoNov = d(2026, 12, 10);
ok(situacaoDaAcao({ status: "CONCLUIDO", prazo: prazoNov, concluidoEm: new Date(Date.UTC(2026, 11, 10, 22)) }, HOJE_REL).situacao === "NO_PRAZO", "concluída no próprio dia do prazo conta no prazo");
ok(situacaoDaAcao({ status: "CONCLUIDO", prazo: prazoNov, concluidoEm: d(2026, 12, 14) }, HOJE_REL).diasDeAtraso === 4, "concluída 4 dias depois = com atraso de 4 dias");
ok(situacaoDaAcao({ status: "ABERTO", prazo: prazoNov, concluidoEm: null }, HOJE_REL).situacao === "ATRASADA", "aberta com prazo vencido = não entregue");
ok(situacaoDaAcao({ status: "EM_ANDAMENTO", prazo: d(2027, 1, 20), concluidoEm: null }, HOJE_REL).situacao === "EM_DIA", "aberta no prazo = em andamento");
// Por padrão cada nome tem um usuário por trás (escolhido na tela Planos de
// ação); `semPessoa` simula a ação que ficou só com o papel sugerido.
const pl = (titulo: string, resp: string, status: string, prazo: Date, concluidoEm: Date | null, competencia = "2026-11", semPessoa = false): PlanoParaCobranca =>
  ({ titulo, responsavelId: semPessoa ? null : `user:${resp}`, responsavelNome: resp, prazo, status, concluidoEm, motivoDecisao: null, competencia });
const cob = avaliarEntregas(
  [
    pl("Reunião de gerentes", "Diretoria", "CONCLUIDO", prazoNov, d(2026, 12, 9)),
    { ...pl("Conversa com Rogério", "Diretoria + Rogério", "ABERTO", prazoNov, null), motivoAtraso: "Rogério de férias" },
    pl("Revisar integração", "RH + Rogério", "ABERTO", prazoNov, null),
    pl("Férias vencidas", "RH + gestores", "CONCLUIDO", prazoNov, d(2026, 12, 20)),
    pl("Plano antigo", "RH", "ABERTO", d(2026, 11, 5), null, "2026-10"),
    pl("Antigo entregue", "RH", "CONCLUIDO", d(2026, 11, 5), d(2026, 11, 1), "2026-10"),
  ],
  "2026-11",
  HOJE_REL,
)!;
ok(cob.planoDe === "novembro/2026" && cob.total === 4, "cobra as 4 ações do plano de novembro");
ok(cob.entreguesNoPrazo === 1 && cob.naoEntregues === 3, `1 no prazo, 3 não entregues (2 do mês + 1 antiga) — ${cob.naoEntregues}`);
ok(cob.antigasAtrasadas.length === 1 && cob.antigasAtrasadas[0].titulo === "Plano antigo", "ação antiga ainda aberta volta à cobrança; a antiga entregue não");
ok(cob.acoes[0].situacao === "ATRASADA", "não entregues aparecem primeiro");
ok(cob.porResponsavel[0].atrasadas >= 1, "placar começa por quem mais deve");
const dir = cob.porResponsavel.find((r) => r.responsavel === "Diretoria")!;
const rogerio = cob.porResponsavel.find((r) => r.responsavel === "Diretoria + Rogério")!;
ok(dir.pctNoPrazo === 100 && !dir.conversaIndividual, "quem entregou tudo no prazo: 100%, sem conversa");
ok(rogerio.pctNoPrazo === 0 && rogerio.conversaIndividual, "quem não entregou: 0%, vai para conversa individual");
ok(cob.reconhecimento.includes("Diretoria") && !cob.reconhecimento.includes("Diretoria + Rogério"), "reconhecimento só para quem entregou tudo no prazo");
ok(cob.pctTimeNoPrazo !== null && Math.round(cob.pctTimeNoPrazo) === 20, `time: 1 de 5 vencidas no prazo = 20% (${cob.pctTimeNoPrazo})`);
ok(avaliarEntregas([], "2026-11", HOJE_REL) === null, "sem plano anterior, sem cobrança");
ok(cob.semPessoa === 0 && cob.porResponsavel.every((r) => r.temPessoa), "com todo mundo escolhido, nenhuma ação sem pessoa");

console.log("\nPapel sem pessoa escolhida (v1.224.0)\n");
const mista = avaliarEntregas(
  [
    pl("Ação do RH sem dono", "RH", "ABERTO", prazoNov, null, "2026-11", true),
    pl("Outra do RH sem dono", "RH", "CONCLUIDO", prazoNov, d(2026, 12, 1), "2026-11", true),
    pl("Ação da Ana", "Ana", "ABERTO", prazoNov, null),
    pl("Ação do usuário chamado RH", "RH", "CONCLUIDO", prazoNov, d(2026, 12, 1)),
  ],
  "2026-11",
  HOJE_REL,
)!;
const papelRH = mista.porResponsavel.find((r) => r.responsavel === "RH" && !r.temPessoa)!;
const pessoaRH = mista.porResponsavel.find((r) => r.responsavel === "RH" && r.temPessoa)!;
ok(papelRH && pessoaRH && mista.porResponsavel.length === 3, "papel \"RH\" e usuário chamado RH ficam em linhas separadas");
ok(papelRH.pctNoPrazo === 50 && !papelRH.conversaIndividual, "papel abaixo de 70% não vai para conversa individual (não é gente)");
ok(mista.porResponsavel.find((r) => r.responsavel === "Ana")!.conversaIndividual, "pessoa abaixo de 70% vai");
ok(mista.reconhecimento.length === 1 && mista.reconhecimento[0] === "RH" && pessoaRH.pctNoPrazo === 100, "reconhecimento só para pessoa");
ok(mista.semPessoa === 2, `conta as ações sem pessoa (${mista.semPessoa})`);
ok(mista.acoes.filter((l) => !l.temPessoa).length === 2, "a linha da ação diz se tem pessoa");
ok(chaveOrigemDaAcao("2026-12", ["b", "a"], "x") === chaveOrigemDaAcao("2026-12", ["a", "b"], "x"), "chave do escopo não depende da ordem");

const plano = planoDeAcao({ ...base, cobranca: cob }, new Date(Date.UTC(2027, 0, 1)));
ok(plano[0].chave === "cobrar-atrasadas" && plano[0].acao.includes("Diretoria + Rogério"), "1ª ação: cobrar quem não entregou, com nome");
ok(pontosDeAtencao({ ...base, cobranca: cob })[0].startsWith("Plano de ação cobrado: 3 ações não foram entregues"), "1º ponto de atenção: quem não entregou");
const reuniao = plano.find((x) => x.chave === "reuniao-gerentes")!;
ok(reuniao.responsavel === "Diretoria" && reuniao.prazo === "até 08/01/2027", `reunião de gerentes em 7 dias (${reuniao.prazo})`);
ok(plano.some((x) => x.acao.startsWith("Conversa individual com Rogério")), "ação individual com o gestor acima do limite");
ok(plano.some((x) => x.acao.includes("30, 60 e 90 dias")), "ação de contratação errada");
ok(plano.some((x) => x.acao.includes("em dobra ou perto do prazo") && x.prazo === "até 16/01/2027"), "ação de férias em 15 dias");
ok(plano.some((x) => x.acao.includes("Central de Sinais")), "ação para os sinais parados");
ok(["bons-desempenhos", "absenteismo", "quadro-negocio"].every((c) => plano.some((x) => x.chave === c)), "plano ganha as ações de bons desempenhos, absenteísmo e quadro contra o negócio");
const verde = planoDeAcao({ ...base, placar: { ...base.placar, faixa: "verde" }, rankingGestores: [], pedidosNoMes: 0, contratacao12m: { ...base.contratacao12m, saidasAte90: 0 }, enps: { geral: null, pesquisas: 0 }, pendencias: [], sinais: { criticos: 0, altos: 0, atencao: 0, parados: 0 }, semCausaNoMes: 0, indicadores: indicadoresNeutros }, new Date());
ok(verde.length === 0, "mês sem problema não gera ação");
const painel: Panorama = { ...base, cobranca: cob, pontosDeAtencao: pontosDeAtencao({ ...base, cobranca: cob }), planoDeAcao: plano };
const rp = renderizarPanorama(painel, "https://rh.exemplo.com/rh/emp1/desligamentos");
ok(rp.html.includes("Quem saiu em dezembro/2026") && rp.html.includes("Rogério") && rp.html.includes("45 dias"), "lista quem saiu com gestor e tempo de casa");
ok(rp.html.includes("Gestores com turnover acima da meta"), "ranking de gestores");
ok(rp.html.includes("Indicadores de pessoas") && rp.html.includes("4,2%") && rp.html.includes("9 de 40 saídas avaliadas"), "seção Indicadores de pessoas no e-mail");
const rpVazio = renderizarPanorama({ ...painel, indicadores: indicadoresNeutros }, null);
ok(rpVazio.html.includes("sem ausências registradas no sistema") && rpVazio.html.includes("nenhuma saída no mês"), "sem dado, o e-mail diz que não há dado em vez de mostrar 0%");
const comPainel = montarResumo("Marcelo", grupos.get("diretor@exemplo.com")!.itens, 2027, 1, { dados: painel, ...rp });
ok(comPainel.assunto.startsWith("[RH] Relatório gerencial de RH — dezembro/2026"), `assunto gerencial: ${comPainel.assunto}`);
ok(comPainel.html.indexOf("Cobrança do plano de ação de novembro/2026") < comPainel.html.indexOf("Plano de ação sugerido"), "cobrança do plano anterior antes do plano novo");
ok(comPainel.html.includes("NÃO ENTREGUE — prazo vencido") && comPainel.html.includes("plano de outubro/2026"), "mostra quem não entregou e a ação antiga");
ok(comPainel.html.includes("motivo do atraso: Rogério de férias") && comPainel.html.includes("sem motivo informado"), "mostra o motivo do atraso (ou a falta dele)");
ok(comPainel.html.includes("Para a reunião geral") && comPainel.html.includes("Conversa individual"), "versão da reunião geral e marca de conversa individual");
ok(plano.filter((x) => x.chave === "conversas-individuais").length === 1 && plano.some((x) => x.acao.includes("Diretoria + Rogério (0%)")), "uma ação só de conversas individuais, com os nomes abaixo de 70%");
ok(comPainel.html.indexOf("Pontos de atenção") < comPainel.html.indexOf("Alertas em aberto hoje"), "panorama antes dos alertas");
ok(comPainel.html.indexOf("Pontos de atenção") < comPainel.html.indexOf("Plano de ação sugerido") && comPainel.html.indexOf("Plano de ação sugerido") < comPainel.html.indexOf("Meta de desligamento"), "plano de ação logo depois dos pontos de atenção");
if (process.env.SALVAR_EXEMPLO) writeFileSync(process.env.SALVAR_EXEMPLO, comPainel.html);

if (falhas) {
  console.error(`\n${falhas} falha(s)`);
  process.exit(1);
}
console.log("\nTudo certo.");
