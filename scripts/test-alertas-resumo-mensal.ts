// Teste do resumo mensal de alertas (lib/alertas-resumo-mensal.ts) — só a
// parte pura: agrupamento por pessoa e montagem do e-mail. Sem banco, sem SMTP.
//
//   npx tsx scripts/test-alertas-resumo-mensal.ts
import { agruparPorDestinatario, montarResumo } from "../lib/alertas-resumo-mensal";
import type { ItemAlerta } from "../lib/alertas";
import { mesDeReferencia, pontosDeAtencao, renderizarPanorama, type Panorama } from "../lib/relatorio-gerencial-mensal";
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
const base: Omit<Panorama, "pontosDeAtencao"> = {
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
  pendencias: [{ rotulo: "Férias vencidas", total: 7 }],
  sinais: { criticos: 1, altos: 4, atencao: 2, parados: 3 },
  vagasAbertas: { vagas: 3, posicoes: 5 },
  enps: { geral: { score: -12, respostas: 60, zona: "Crítica" }, pesquisas: 4 },
};
const pontos = pontosDeAtencao(base);
ok(pontos[0].startsWith("Turnover em 2026: 22%") && pontos[0].includes("R$"), `1º ponto é o placar do ano: ${pontos[0]}`);
ok(pontos.some((x) => x.includes("9 a mais")), "compara com o mês anterior");
ok(pontos.some((x) => x.includes("a pedido")), "aponta maioria a pedido");
ok(pontos.some((x) => x.includes("antes de 90 dias")), "aponta contratação errada");
ok(pontos.some((x) => x.includes("eNPS negativo")), "aponta eNPS negativo");
ok(pontos.some((x) => x.includes("férias vencidas")), "aponta férias vencidas");
const painel: Panorama = { ...base, pontosDeAtencao: pontos };
const rp = renderizarPanorama(painel, "https://rh.exemplo.com/rh/emp1/desligamentos");
ok(rp.html.includes("Quem saiu em dezembro/2026") && rp.html.includes("Rogério") && rp.html.includes("45 dias"), "lista quem saiu com gestor e tempo de casa");
ok(rp.html.includes("Gestores com turnover acima da meta"), "ranking de gestores");
const comPainel = montarResumo("Marcelo", grupos.get("diretor@exemplo.com")!.itens, 2027, 1, { dados: painel, ...rp });
ok(comPainel.assunto.startsWith("[RH] Relatório gerencial de RH — dezembro/2026"), `assunto gerencial: ${comPainel.assunto}`);
ok(comPainel.html.indexOf("Pontos de atenção") < comPainel.html.indexOf("Alertas em aberto hoje"), "panorama antes dos alertas");
if (process.env.SALVAR_EXEMPLO) writeFileSync(process.env.SALVAR_EXEMPLO, comPainel.html);

if (falhas) {
  console.error(`\n${falhas} falha(s)`);
  process.exit(1);
}
console.log("\nTudo certo.");
