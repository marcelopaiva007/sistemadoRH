// Fumaça da regularização dos desligamentos antigos (v1.223.0) contra o banco
// de verdade, em transação com rollback proposital: nada fica gravado.
//
//   npx tsx scripts/smoke-regularizacao-desligamentos.ts
import "dotenv/config";
import { PrismaClient } from "../app/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { aplicarRegularizacao, carregarPlanoDeRegularizacao } from "../lib/desligamentos/regularizacao-banco";
import { CAUSA_SEM_REGISTRO } from "../lib/constants-dp";

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
class RollbackProposital extends Error {}

let falhas = 0;
function ok(cond: boolean, msg: string) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    falhas++;
    console.error(`  ✗ FALHOU: ${msg}`);
  }
}

async function main() {
  console.log("Regularização de desligamentos antigos (banco)\n");
  try {
    await prisma.$transaction(
      async (tx) => {
        const s = Date.now();
        const marca = await tx.marca.create({
          data: { nome: `__smoke_reg_${s}`, grupo: { connectOrCreate: { where: { nome: "CI Fixture" }, create: { nome: "CI Fixture" } } } },
        });
        const empresa = await tx.empresa.create({ data: { nome: `__smoke_reg_${s}`, marcaId: marca.id } });
        const [tec, dem] = await Promise.all([
          tx.setor.create({ data: { nome: "Área Técnica", empresaId: empresa.id } }),
          tx.setor.create({ data: { nome: "Demitidos", empresaId: empresa.id } }),
        ]);
        const [cargoTec, cargoRaro] = await Promise.all([
          tx.posicao.create({ data: { nome: "Técnico de Campo", empresaId: empresa.id } }),
          tx.posicao.create({ data: { nome: "Cargo Raro", empresaId: empresa.id } }),
        ]);
        for (const n of ["a", "b", "c"]) {
          await tx.colaborador.create({ data: { nome: `__ativo ${n}`, empresaId: empresa.id, setorId: tec.id, posicaoId: cargoTec.id, ativo: true } });
        }
        const antigo = await tx.colaborador.create({
          data: { nome: "__antigo tecnico", empresaId: empresa.id, setorId: dem.id, posicaoId: cargoTec.id, ativo: false, dataDesligamento: new Date(Date.UTC(2025, 2, 10)), motivoDesligamento: "PEDIDO_DEMISSAO" },
        });
        const raro = await tx.colaborador.create({
          data: { nome: "__antigo raro", empresaId: empresa.id, setorId: dem.id, posicaoId: cargoRaro.id, ativo: false, dataDesligamento: new Date(Date.UTC(2024, 5, 1)), motivoDesligamento: "SEM_JUSTA_CAUSA" },
        });
        const recente = await tx.colaborador.create({
          data: { nome: "__recente", empresaId: empresa.id, setorId: tec.id, posicaoId: cargoTec.id, ativo: false, dataDesligamento: new Date(Date.UTC(2026, 9, 20)), motivoDesligamento: "SEM_JUSTA_CAUSA" },
        });

        const escopo = [empresa.id];
        const previa = await carregarPlanoDeRegularizacao(escopo, tx);
        ok(previa.acoes.length === 2, `prévia: 2 fichas antigas (${previa.acoes.length})`);

        await aplicarRegularizacao(escopo, "smoke", tx);
        const [a, r, n] = await Promise.all(
          [antigo.id, raro.id, recente.id].map((id) =>
            tx.colaborador.findUniqueOrThrow({ where: { id }, select: { causaDesligamento: true, setorId: true, regularizacaoHistorica: true, regularizacaoHistoricaPor: true } }),
          ),
        );
        ok(a.causaDesligamento === "PEDIDO_COLABORADOR" && a.setorId === tec.id, "técnico antigo: causa pelo motivo e setor pelo cargo");
        ok(r.causaDesligamento === CAUSA_SEM_REGISTRO && r.setorId === dem.id, "cargo raro: causa 'sem registro', setor fica como estava");
        ok(!!a.regularizacaoHistorica && a.regularizacaoHistoricaPor === "smoke", "ficha guarda o que foi feito e por quem");
        ok(n.causaDesligamento === null && n.regularizacaoHistorica === null, "saída recente não é tocada");
        ok((await carregarPlanoDeRegularizacao(escopo, tx)).acoes.length === 0, "depois de aplicar, nada mais a regularizar");

        throw new RollbackProposital();
      },
      { timeout: 30_000 },
    );
  } catch (e) {
    if (!(e instanceof RollbackProposital)) throw e;
  }
}

main()
  .catch((e) => {
    falhas++;
    console.error(e);
  })
  .finally(async () => {
    await prisma.$disconnect();
    if (falhas) {
      console.error(`\n${falhas} falha(s)`);
      process.exit(1);
    }
    console.log("\nTudo certo.");
  });
