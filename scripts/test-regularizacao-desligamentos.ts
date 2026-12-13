// Regras da regularização dos desligamentos antigos (lib/desligamentos/regularizacao.ts) — sem banco.
//
//   npx tsx scripts/test-regularizacao-desligamentos.ts
import { planejarRegularizacao, type FichaParaRegularizar, type ReferenciaDeCargo } from "../lib/desligamentos/regularizacao";
import { CAUSA_SEM_REGISTRO, causaDesligamentoLabel, ehCausaDesligamento, ehCausaOuSemRegistro, opcoesDeCausa, PRIMEIRO_DESLIGAMENTO_COBRADO } from "../lib/constants-dp";

let falhas = 0;
function ok(cond: boolean, msg: string) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    falhas++;
    console.error(`  ✗ FALHOU: ${msg}`);
  }
}

const d = (a: number, m: number, dia: number) => new Date(Date.UTC(a, m - 1, dia));
const ficha = (id: string, extra: Partial<FichaParaRegularizar>): FichaParaRegularizar => ({
  id,
  empresaId: "e1",
  nome: id,
  dataDesligamento: d(2025, 3, 10),
  motivoDesligamento: "SEM_JUSTA_CAUSA",
  causaDesligamento: null,
  setorId: "s-dem",
  setorNome: "Demitidos",
  posicaoNome: "Técnico de Campo",
  jaRegularizada: false,
  ...extra,
});
const ref = (id: string, empresaId: string, cargo: string, setorId: string, setorNome: string): ReferenciaDeCargo => ({ id, empresaId, posicaoNome: cargo, setorId, setorNome });

const referencias: ReferenciaDeCargo[] = [
  ref("r1", "e1", "Técnico de Campo", "s-tec", "Área Técnica"),
  ref("r2", "e1", "Tecnico de campo ", "s-tec", "Área Técnica"),
  ref("r3", "e1", "Técnico de Campo", "s-tec", "Área Técnica"),
  ref("r4", "e1", "Técnico de Campo", "s-ven", "Vendas"),
  ref("r5", "e1", "Auxiliar", "s-tec", "Área Técnica"),
  ref("r6", "e1", "Auxiliar", "s-ven", "Vendas"),
  ref("r7", "e2", "Vendedor Externo", "x-ven", "Vendas"),
  ref("r8", "e2", "Vendedor Externo", "x-ven", "Vendas"),
  ref("r9", "e1", "Técnico de Campo", "s-dem", "Demitidos"),
];
const setores = [
  { id: "s-tec", empresaId: "e1", nome: "Área Técnica" },
  { id: "s-ven", empresaId: "e1", nome: "Vendas" },
  { id: "s-dem", empresaId: "e1", nome: "Demitidos" },
];

console.log("Regularização de desligamentos antigos\n");
const plano = planejarRegularizacao(
  [
    ficha("tecnico-pedido", { motivoDesligamento: "PEDIDO_DEMISSAO" }),
    ficha("auxiliar-dividido", { posicaoNome: "Auxiliar" }),
    ficha("vendedor-grupo", { posicaoNome: "Vendedor Externo" }),
    ficha("so-causa", { setorId: "s-ven", setorNome: "Vendas", motivoDesligamento: "FIM_CONTRATO" }),
    ficha("completa", { setorId: "s-ven", setorNome: "Vendas", causaDesligamento: "DESEMPENHO" }),
    ficha("recente", { dataDesligamento: d(2026, 10, 3) }),
    ficha("no-corte", { dataDesligamento: PRIMEIRO_DESLIGAMENTO_COBRADO }),
    ficha("transferencia", { motivoDesligamento: "TRANSFERENCIA_GRUPO" }),
    ficha("ja-feita", { jaRegularizada: true }),
  ],
  referencias,
  setores,
  PRIMEIRO_DESLIGAMENTO_COBRADO,
);
const por = (id: string) => plano.acoes.find((a) => a.id === id);

ok(plano.acoes.length === 4, `só as 4 antigas e incompletas entram (${plano.acoes.map((a) => a.id).join(", ")})`);
ok(!por("recente") && !por("no-corte"), "saída a partir de 16/08/2026 fica para o RH e o gestor responderem");
ok(!por("transferencia") && !por("ja-feita") && !por("completa"), "transferência, já regularizada e ficha completa ficam de fora");

const t = por("tecnico-pedido")!;
ok(t.causaNova === "PEDIDO_COLABORADOR", "pedido de demissão → causa 'Pedido do colaborador'");
ok(t.setorNovo?.id === "s-tec", "setor deduzido pelo cargo: 3 de 4 técnicos do CNPJ na Área Técnica (75%)");
ok(t.descricao.includes("3 de 4") && t.descricao.includes("pelo motivo legal"), `explica a dedução: ${t.descricao}`);

const a = por("auxiliar-dividido")!;
ok(a.causaNova === CAUSA_SEM_REGISTRO, "dispensa sem justa causa → causa 'sem registro' (não dá para saber se foi desempenho ou corte)");
ok(a.setorNovo === null && a.setorSemDeducao, "auxiliar dividido 50/50 → não deduz setor");

const v = por("vendedor-grupo")!;
ok(v.setorNovo?.id === "s-ven" && v.descricao.includes("no grupo"), "sem gente do cargo no CNPJ: usa a maioria do grupo e o setor de mesmo nome do CNPJ da ficha");
const semSetorNoCnpj = planejarRegularizacao([ficha("x", { empresaId: "e9", posicaoNome: "Vendedor Externo" })], referencias, setores, PRIMEIRO_DESLIGAMENTO_COBRADO);
ok(semSetorNoCnpj.acoes[0].setorSemDeducao, "CNPJ da ficha sem setor de mesmo nome → não deduz (não cria setor)");
const soUm = planejarRegularizacao([ficha("y", { posicaoNome: "Cargo Raro" })], [ref("u", "e1", "Cargo Raro", "s-tec", "Área Técnica")], setores, PRIMEIRO_DESLIGAMENTO_COBRADO);
ok(soUm.acoes[0].setorSemDeducao, "uma pessoa só com o cargo não basta para deduzir");

const s = por("so-causa")!;
ok(s.causaNova === "FIM_CONTRATO" && s.setorNovo === null && !s.setorSemDeducao, "só sem causa: fim de contrato → causa 'Fim de contrato', setor intocado");

ok(plano.causaPeloMotivo === 2 && plano.causaSemRegistro === 2, `contagem das causas (${plano.causaPeloMotivo} pelo motivo, ${plano.causaSemRegistro} sem registro)`);
ok(plano.setorDeduzido === 2 && plano.setorSemDeducao === 1, `contagem dos setores (${plano.setorDeduzido} deduzidos, ${plano.setorSemDeducao} sem dedução)`);

console.log("\nCargo falso (\"Demitidos\") não deduz setor\n");
const falso = planejarRegularizacao(
  [ficha("cargo-demitidos", { posicaoNome: "Demitidos" })],
  [ref("d1", "e1", "Demitidos", "s-tec", "Área Técnica"), ref("d2", "e1", "Demitidos", "s-tec", "Área Técnica"), ref("d3", "e1", "DEMITIDOS", "s-tec", "Área Técnica")],
  setores,
  PRIMEIRO_DESLIGAMENTO_COBRADO,
);
ok(falso.acoes[0].setorNovo === null && falso.acoes[0].setorSemDeducao, "ficha com cargo 'Demitidos' não ganha setor, mesmo com 3 'Demitidos' na Área Técnica");
ok(falso.acoes[0].descricao.includes("não tem cargo registrado"), "a ficha diz que o cargo também não estava registrado");
const naoVota = planejarRegularizacao(
  [ficha("tecnico", {})],
  [ref("t1", "e1", "Técnico de Campo", "s-ven", "Vendas"), ref("t2", "e1", "Técnico de Campo", "s-ven", "Vendas"), ref("x1", "e1", "Demitidos", "s-tec", "Área Técnica")],
  setores,
  PRIMEIRO_DESLIGAMENTO_COBRADO,
);
ok(naoVota.acoes[0].setorNovo?.id === "s-ven", "quem tem cargo 'Demitidos' não vota na dedução dos outros");

console.log("\nCausa 'sem registro' fora do formulário\n");
ok(!ehCausaDesligamento(CAUSA_SEM_REGISTRO), "desligamento NOVO não aceita 'sem registro'");
ok(ehCausaOuSemRegistro(CAUSA_SEM_REGISTRO) && ehCausaOuSemRegistro("DESEMPENHO") && !ehCausaOuSemRegistro("XYZ"), "correção de ficha aceita manter 'sem registro'");
ok(!opcoesDeCausa("DESEMPENHO").some((o) => o.value === CAUSA_SEM_REGISTRO), "opção 'sem registro' não aparece para ficha normal");
ok(opcoesDeCausa(CAUSA_SEM_REGISTRO).some((o) => o.value === CAUSA_SEM_REGISTRO), "aparece só na ficha que já está assim");
ok(causaDesligamentoLabel(CAUSA_SEM_REGISTRO) === "Sem registro (anterior ao sistema)", "rótulo da causa");

if (falhas) {
  console.error(`\n${falhas} falha(s)`);
  process.exit(1);
}
console.log("\nTudo certo.");
