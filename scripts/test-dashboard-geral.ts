// Regras do Dashboard (lib/dashboard-geral.ts) — sem banco.
//
//   npx tsx scripts/test-dashboard-geral.ts
import { custoDeHoje, rotuloCurtoDaCompetencia, serieDaFolha } from "../lib/dashboard-geral";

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

if (falhas) {
  console.error(`\n${falhas} falha(s)`);
  process.exit(1);
}
console.log("\nTudo certo.");
