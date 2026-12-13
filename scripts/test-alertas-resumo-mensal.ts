// Teste do resumo mensal de alertas (lib/alertas-resumo-mensal.ts) — só a
// parte pura: agrupamento por pessoa e montagem do e-mail. Sem banco, sem SMTP.
//
//   npx tsx scripts/test-alertas-resumo-mensal.ts
import { agruparPorDestinatario, montarResumo } from "../lib/alertas-resumo-mensal";
import type { ItemAlerta } from "../lib/alertas";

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

if (falhas) {
  console.error(`\n${falhas} falha(s)`);
  process.exit(1);
}
console.log("\nTudo certo.");
