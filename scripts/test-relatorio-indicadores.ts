// Indicadores novos do relatório gerencial (lib/relatorio-indicadores-extras.ts) — sem banco.
//
//   npx tsx scripts/test-relatorio-indicadores.ts
import {
  absenteismoNoPeriodo,
  descreverBomDesempenho,
  perdaDeBonsDesempenhos,
  quadroAcimaDoNegocio,
  type SaidaParaDesempenho,
} from "../lib/relatorio-indicadores-extras";

let falhas = 0;
function ok(cond: boolean, msg: string) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    falhas++;
    console.error(`  ✗ FALHOU: ${msg}`);
  }
}

const d = (a: number, m: number, dia: number) => new Date(Date.UTC(a, m - 1, dia));
const inicioNov = d(2026, 11, 1);
const fimNov = d(2026, 11, 30);

console.log("Absenteísmo\n");
const abs = absenteismoNoPeriodo(
  [
    { dataInicio: d(2026, 11, 3), dataFim: d(2026, 11, 4), dias: 2 }, // inteira no mês
    { dataInicio: d(2026, 10, 28), dataFim: d(2026, 11, 2), dias: 6 }, // começou antes: 2 dias em novembro
    { dataInicio: d(2026, 11, 29), dataFim: d(2026, 12, 3), dias: 5 }, // termina depois: 2 dias em novembro
    { dataInicio: d(2026, 12, 5), dataFim: d(2026, 12, 6), dias: 2 }, // fora do mês
  ],
  10,
  inicioNov,
  fimNov,
);
ok(abs.diasFalta === 6, `conta só os dias dentro do mês (${abs.diasFalta})`);
ok(abs.pct !== null && Math.abs(abs.pct - 2) < 1e-9, `6 dias ÷ (10 pessoas × 30 dias) = 2% (${abs.pct})`);
ok(absenteismoNoPeriodo([], 0, inicioNov, fimNov).pct === null, "quadro zerado: sem base, sem taxa");
ok(absenteismoNoPeriodo([], 10, inicioNov, fimNov).pct === 0, "sem falta: 0%");

console.log("\nPerda de bons desempenhos\n");
const saida = (id: string, data: Date, setor = "Vendas"): SaidaParaDesempenho => ({ id, nome: id, setor, dataDesligamento: data });
const r = perdaDeBonsDesempenhos(
  [
    saida("Ana", d(2026, 11, 10)), // nota alta → boa, no mês
    saida("Bruno", d(2026, 11, 12)), // nota média, potencial alto → boa
    saida("Carla", d(2026, 11, 15)), // nota baixa → avaliada, não boa
    saida("Davi", d(2026, 11, 20)), // sem avaliação
    saida("Eva", d(2026, 6, 1)), // 12 meses, boa
    saida("Fábio", d(2026, 11, 25)), // só tem avaliação DEPOIS da saída → não conta
  ],
  [
    { colaboradorId: "Ana", notaFinal: 2.5, potencial: null, concluidaEm: d(2025, 12, 1) },
    { colaboradorId: "Ana", notaFinal: 4.2, potencial: null, concluidaEm: d(2026, 6, 1) }, // a mais recente vale
    { colaboradorId: "Bruno", notaFinal: 3.2, potencial: "ALTO", concluidaEm: d(2026, 6, 1) },
    { colaboradorId: "Carla", notaFinal: 2.1, potencial: "BAIXO", concluidaEm: d(2026, 6, 1) },
    { colaboradorId: "Eva", notaFinal: 4.8, potencial: null, concluidaEm: d(2026, 1, 1) },
    { colaboradorId: "Fábio", notaFinal: 5, potencial: null, concluidaEm: d(2026, 12, 1) },
  ],
  inicioNov,
  fimNov,
);
ok(r.mes.map((b) => b.nome).join(",") === "Ana,Bruno", `no mês: Ana (nota alta) e Bruno (potencial alto) — ${r.mes.map((b) => b.nome).join(",")}`);
ok(r.saidasNoMes === 5 && r.avaliadasNoMes === 3, `5 saídas no mês, 3 com avaliação antes da saída (${r.saidasNoMes}/${r.avaliadasNoMes})`);
ok(r.doze.saidas === 6 && r.doze.avaliadas === 4 && r.doze.bons === 3, `12 meses: 3 bons de 4 avaliados, 6 saídas (${JSON.stringify(r.doze)})`);
ok(r.mes[0].nota === 4.2, "usa a avaliação mais recente antes da saída, não a mais antiga");
ok(descreverBomDesempenho(r.mes[1]) === "Bruno (Vendas, nota 3,2, potencial alto)", `descrição: ${descreverBomDesempenho(r.mes[1])}`);

console.log("\nQuadro contra o negócio\n");
const q = (quadro: number | null, fat: number | null) => ({ ano: 2026, emAndamento: false, crescimentoQuadroPct: quadro, crescimentoFaturamentoPct: fat, crescimentoClientesPct: null });
ok(quadroAcimaDoNegocio(q(12, 5)) === 7, "quadro 12% contra faturamento 5%: 7 pontos acima");
ok(quadroAcimaDoNegocio(q(6, 5)) === null, "diferença de até 2 pontos não acusa");
ok(quadroAcimaDoNegocio(q(12, null)) === null, "faturamento não informado: não acusa");
ok(quadroAcimaDoNegocio(null) === null, "sem linha do ano: não acusa");

if (falhas) {
  console.error(`\n${falhas} falha(s)`);
  process.exit(1);
}
console.log("\nTudo certo.");
