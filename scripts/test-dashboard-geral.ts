// Regras do Dashboard (lib/dashboard-geral.ts) — sem banco.
//
//   npx tsx scripts/test-dashboard-geral.ts
import { custoDeHoje, funcionariosMesAMesPorSetor, rotuloCurtoDaCompetencia, serieDaFolha } from "../lib/dashboard-geral";
import { headcountMensal, movimentoMensal } from "../lib/bi";

let falhas = 0;
function ok(cond: boolean, msg: string) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    falhas++;
    console.error(`  ✗ FALHOU: ${msg}`);
  }
}

console.log("Folha mês a mês\n");
const foto = (competencia: string, folha: number | null, headcount: number, com: number, sem: number) => ({ competencia, folhaSalarial: folha, headcount, comSalario: com, semSalario: sem });
const serie = serieDaFolha(
  [
    foto("2026-11", 50000, 20, 20, 0),
    foto("2026-09", 1000, 40, 1, 39), // cobertura 2,5%: não descreve o quadro
    foto("2026-11", 30000, 15, 15, 0), // outro CNPJ/setor da mesma competência
    foto("2026-10", 70000, 34, 30, 4),
    foto("2026-10", null, 2, 0, 2),
  ],
  12,
);
ok(serie.map((p) => p.competencia).join(",") === "2026-09,2026-10,2026-11", "ordena do mais antigo ao mais novo");
ok(serie[2].folha === 80000 && serie[2].headcount === 35, `soma os CNPJs e setores da competência (${serie[2].folha})`);
ok(!serie[0].confiavel && serie[1].confiavel && serie[2].confiavel, "cobertura abaixo de 50% não é confiável");
ok(Math.abs(serie[1].cobertura - 30 / 36) < 1e-9, "cobertura = com salário ÷ (com + sem)");
ok(serie[1].rotulo === "out/26", `rótulo curto (${serie[1].rotulo})`);
ok(serieDaFolha([foto("2026-01", 1, 1, 1, 0), foto("2026-02", 1, 1, 1, 0), foto("2026-03", 1, 1, 1, 0)], 2).map((p) => p.competencia).join(",") === "2026-02,2026-03", "guarda só os últimos N meses");
ok(serieDaFolha([], 12).length === 0, "sem foto, sem série (não inventa meses)");
ok(rotuloCurtoDaCompetencia("lixo") === "lixo", "competência inválida volta como veio");

console.log("\nCusto de hoje\n");
const c = custoDeHoje(150000, 20000, 100, 80);
ok(c.custoMedioPorPessoa !== null && Math.abs(c.custoMedioPorPessoa - (150000 / 80 + 200)) < 1e-9, `média = folha ÷ quem tem salário + benefício médio (${c.custoMedioPorPessoa})`);
ok(custoDeHoje(1621, 0, 39, 1).custoMedioPorPessoa === null, "1 salário em 39 ativos: sem custo médio");
ok(custoDeHoje(0, 0, 0, 0).custoMedioPorPessoa === null && custoDeHoje(0, 0, 0, 0).cobertura === 0, "quadro vazio não divide por zero");

console.log("\nFuncionários mês a mês por setor\n");
const d = (x: string) => new Date(x + "T00:00:00Z");
const hojeT = d("2026-12-14");
let seq = 0;
const ficha = (setor: string, adm: string | null, saida: string | null = null, extra: Record<string, unknown> = {}) => ({
  id: `c${++seq}`,
  ativo: saida === null,
  setor,
  dataAdmissao: adm ? d(adm) : null,
  dataDesligamento: saida ? d(saida) : null,
  ...extra,
});
const fichasT = [
  ficha("Vendas", "2024-01-10"),
  ficha("Vendas", "2026-03-05"),
  ficha("vendas", "2026-08-01"),
  ficha("Técnico", "2023-05-01"),
  ficha("Técnico", "2025-02-01", "2026-06-15"),
  ficha("Técnico", "2026-02-01", "2026-04-30", { saidaPorTransferencia: true }),
  ficha("Técnico", "2026-04-30", null, { entradaPorTransferencia: true }),
  ficha("Suporte", "2022-01-01"), // c8: veio do Técnico em 10/09/2026
  ficha("Demitidos", "2021-01-01", "2026-02-10"),
  ficha("Financeiro", "2020-01-01", "2025-11-20"), // saiu antes da janela
  { ...ficha("Estoque", "2020-01-01"), ativo: false, dataDesligamento: null }, // inativo sem data: fora
];
const trocasT = [{ colaboradorId: "c8", data: d("2026-09-10"), setorAnterior: "Técnico" }];
const ps = funcionariosMesAMesPorSetor(fichasT, trocasT, hojeT, 12);
const de = (nome: string) => ps.find((p) => p.setor === nome)!;
const noMes = (nome: string, mes: string) => de(nome).serie.find((m) => m.mes === mes)!;
ok(de("Vendas").ativos === 3 && de("Vendas").variacao === 2, "mesmo setor em grafias diferentes soma junto; Vendas 1 → 3");
ok(noMes("Vendas", "03/2026").admissoes === 1 && noMes("Vendas", "08/2026").admissoes === 1, "admissões caem no mês certo");
ok(noMes("Técnico", "06/2026").desligamentos === 1, "desligamento no mês da saída");
ok(noMes("Técnico", "04/2026").desligamentos === 0 && noMes("Técnico", "04/2026").admissoes === 0, "transferência entre CNPJs não é admissão nem desligamento");
ok(noMes("Técnico", "08/2026").quadro === 3 && noMes("Técnico", "09/2026").quadro === 2, "troca de setor tira do Técnico no mês da troca");
ok(noMes("Suporte", "08/2026").quadro === 0 && noMes("Suporte", "09/2026").quadro === 1, "...e põe no Suporte, sem contar admissão");
ok(noMes("Suporte", "09/2026").admissoes === 0, "troca de setor não vira admissão");
ok(de("Sem setor definido")?.serie.find((m) => m.mes === "02/2026")?.desligamentos === 1 && ps.at(-1)?.setor === "Sem setor definido", "\"Demitidos\" vira Sem setor definido, no fim da lista");
ok(!ps.some((p) => p.setor === "Financeiro" || p.setor === "Estoque"), "setor sem ninguém na janela e inativo sem data ficam fora");
// A soma dos setores tem de bater com o gráfico geral (mesma janela, mesmas fichas).
const validasT = fichasT.filter((f) => f.ativo || f.dataDesligamento !== null);
const geral = headcountMensal(validasT, validasT.filter((f) => f.ativo).length, hojeT, 12);
const mov = movimentoMensal(validasT, hojeT, 12);
const somaOk = geral.every((g, i) => ps.reduce((acc, p) => acc + p.serie[i].quadro, 0) === g.total);
const movOk = mov.every((m, i) => ps.reduce((a, p) => a + p.serie[i].admissoes, 0) === m.admissoes && ps.reduce((a, p) => a + p.serie[i].desligamentos, 0) === m.desligamentos);
ok(somaOk, "soma do quadro dos setores = linha de Funcionários do gráfico geral, mês a mês");
ok(movOk, "soma de admissões e desligamentos dos setores = barras do gráfico geral");

if (falhas) {
  console.error(`\n${falhas} falha(s)`);
  process.exit(1);
}
console.log("\nTudo certo.");
