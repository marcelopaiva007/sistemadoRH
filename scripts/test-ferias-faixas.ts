// Quadro de avisos × pendência de férias (lib/ferias-faixas.ts). Sem banco.
//   npx tsx scripts/test-ferias-faixas.ts
// Os quatro casos são os da O.S. de 31/12/2026, com as datas que o RH conferiu.
import assert from "node:assert/strict";
import { dataUTC, formatarData, somarDiasUTC } from "@/lib/datas";
import type { SolicitacaoParaRiscoDobra } from "@/lib/ferias";
import { comecarAte, noDashboard, piorFaixa, situacaoDosPeriodos, textoDaFaixa } from "@/lib/ferias-faixas";

const HOJE = dataUTC(2026, 12, 17);
const ferias = (periodo: Date, inicio: Date, dias: number, status = "APROVADA"): SolicitacaoParaRiscoDobra => ({
  periodoAquisitivoInicio: periodo,
  dataInicio: inicio,
  dataFim: somarDiasUTC(inicio, dias - 1),
  dias,
  diasAbono: 0,
  status,
});
const abertos = (adm: Date, sols: SolicitacaoParaRiscoDobra[] = [], o: Parameters<typeof situacaoDosPeriodos>[2] = {}) =>
  situacaoDosPeriodos(adm, sols, { hoje: HOJE, ...o }).filter((s) => s.aProgramar > 0);

// Começar até = Gozar até − (saldo − 1)
for (const [gozar, saldo, esperado] of [
  [dataUTC(2027, 8, 31), 30, "02/08/2027"],
  [dataUTC(2027, 9, 30), 15, "16/09/2027"],
  [dataUTC(2027, 10, 31), 30, "02/10/2027"],
] as const) {
  assert.equal(formatarData(comecarAte(gozar, saldo)), esperado);
}

// Quem acabou de completar o período está no quadro e NÃO é pendência; entra em
// cada faixa no dia certo.
const casos = [
  // admissão, o que já gozou, planejar, programar, urgente
  { nome: "Nielson", adm: dataUTC(2025, 9, 1), sols: [], datas: [[2027, 5, 4], [2027, 6, 3], [2027, 7, 3]] },
  { nome: "Janaina", adm: dataUTC(2025, 10, 1), sols: [ferias(dataUTC(2025, 10, 1), dataUTC(2026, 11, 3), 15)], datas: [[2027, 6, 18], [2027, 7, 18], [2027, 8, 17]] },
  { nome: "Douglas", adm: dataUTC(2025, 11, 1), sols: [], datas: [[2027, 7, 4], [2027, 8, 3], [2027, 9, 2]] },
] as const;
for (const c of casos) {
  const [s] = abertos(c.adm, [...c.sols]);
  assert.equal(s.grupo, "VENCIDA", `${c.nome} aparece no quadro`);
  assert.equal(s.faixa, null, `${c.nome} não é pendência em 17/12/2026`);
  (["PLANEJAR", "PROGRAMAR", "URGENTE"] as const).forEach((faixa, i) => {
    const dia = dataUTC(...(c.datas[i] as unknown as [number, number, number]));
    const em = (hoje: Date) => situacaoDosPeriodos(c.adm, [...c.sols], { hoje })[0].faixa;
    assert.equal(em(dia), faixa, `${c.nome} entra em ${faixa} em ${formatarData(dia)}`);
    assert.notEqual(em(somarDiasUTC(dia, -1)), faixa, `${c.nome} na véspera ainda não`);
  });
}

// Sandra: passou do "Gozar até" (31/05/2026) com saldo → em dobra.
const sandra = abertos(dataUTC(2023, 6, 1));
assert.equal(formatarData(sandra[1].periodo.limiteConcessivo), "31/05/2026");
assert.equal(sandra[1].faixa, "EM_DOBRA");
assert.equal(sandra[1].grupo, "VENCIDA");
assert.equal(piorFaixa(sandra), "EM_DOBRA");
assert.match(textoDaFaixa(sandra[1])!, /30 dia\(s\) a pagar em dobro/);

// Saída: só com o saldo inteiro marcado antes do limite.
const adm = dataUTC(2025, 1, 1); // gozar até 31/12/2026
assert.equal(piorFaixa(abertos(adm)), "URGENTE");
assert.equal(abertos(adm, [ferias(adm, dataUTC(2026, 12, 1), 30, "PENDENTE")]).length, 0, "programada cobre");
const parcial = abertos(adm, [ferias(adm, dataUTC(2026, 12, 1), 20)]);
assert.equal(parcial[0].aProgramar, 10, "parcial mantém o restante");
assert.equal(formatarData(parcial[0].comecarAte), "22/12/2026");
assert.equal(abertos(adm, [ferias(adm, dataUTC(2027, 1, 5), 30)])[0].faixa, "URGENTE", "depois do limite não cobre");

// Ciente some do Dashboard e volta sozinho ao entrar em Planejar.
const douglas = dataUTC(2025, 11, 1);
const ciencias = [{ periodoAquisitivoInicio: douglas }];
const dash = (hoje: Date) => noDashboard(situacaoDosPeriodos(douglas, [], { hoje, ciencias })[0]);
assert.equal(noDashboard(abertos(douglas)[0]), true);
assert.equal(dash(HOJE), false);
assert.equal(dash(dataUTC(2027, 7, 3)), false);
assert.equal(dash(dataUTC(2027, 7, 4)), true);

// Em análise: só o período escolhido sai; na data de revisão ele volta.
const p1 = dataUTC(2023, 6, 1);
const analises = [{ periodoAquisitivoInicio: p1, revisarEm: dataUTC(2027, 1, 20) }];
const [a1, a2] = situacaoDosPeriodos(p1, [], { hoje: HOJE, analises });
assert.equal(a1.faixa, null);
assert.equal(formatarData(a1.emAnaliseAte), "20/01/2027");
assert.equal(a1.aProgramar, 30, "saldo não muda");
assert.equal(a2.faixa, "EM_DOBRA", "o outro período continua alertando");
assert.equal(situacaoDosPeriodos(p1, [], { hoje: dataUTC(2027, 1, 20), analises })[0].faixa, "EM_DOBRA");

// Vai vencer em 30 dias: período em curso que fecha em 16/01/2027.
const fechaLogo = situacaoDosPeriodos(dataUTC(2026, 1, 17), [], { hoje: HOJE });
assert.equal(fechaLogo[0].grupo, "VAI_VENCER");
assert.equal(situacaoDosPeriodos(dataUTC(2026, 1, 18), [], { hoje: HOJE })[0].grupo, null);

// Programada: só acompanhamento.
const prog = situacaoDosPeriodos(douglas, [ferias(douglas, dataUTC(2027, 3, 1), 30)], { hoje: HOJE })[0];
assert.deepEqual([prog.grupo, prog.faixa, formatarData(prog.programadaPara)], ["PROGRAMADA", null, "01/03/2027"]);

// Dias configuráveis.
assert.equal(
  situacaoDosPeriodos(douglas, [], { hoje: HOJE, faixas: { planejar: 300, programar: 60, urgente: 30 } })[0].faixa,
  "PLANEJAR",
);
console.log("Férias: quadro de avisos, faixas, ciente e em análise — ok.");
