// Fumaça do relatório gerencial mensal (lib/relatorio-gerencial-mensal.ts)
// contra o banco de verdade — SÓ LEITURA: monta o panorama do escopo das
// primeiras empresas ativas e confere que as consultas rodam e os números
// fecham entre si. Nada é gravado e nenhum e-mail sai.
//
//   npx tsx scripts/smoke-relatorio-gerencial.ts
import "dotenv/config";
import { prisma } from "../lib/prisma";
import { montarPanorama, renderizarPanorama } from "../lib/relatorio-gerencial-mensal";

let falhas = 0;
function ok(cond: boolean, msg: string) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    falhas++;
    console.error(`  ✗ FALHOU: ${msg}`);
  }
}

async function main() {
  const empresas = await prisma.empresa.findMany({ where: { ativo: true }, select: { id: true }, take: 5 });
  const escopo = empresas.map((e) => e.id);
  console.log(`Relatório gerencial — escopo de ${escopo.length} empresa(s)\n`);

  ok((await montarPanorama([])) === null, "escopo vazio não monta relatório");
  if (escopo.length === 0) {
    console.log("  (banco sem empresa ativa — só a checagem de escopo vazio)");
    return;
  }
  const p = await montarPanorama(escopo);
  ok(p !== null, "monta o panorama");
  if (!p) return;
  ok(p.saidasDoMes.length === p.mes.desligados, `lista do mês bate com o total (${p.saidasDoMes.length} = ${p.mes.desligados})`);
  ok(p.porCausa.reduce((s, c) => s + c.total, 0) === p.mes.desligados, "causas somam os desligamentos do mês");
  ok(p.pedidosNoMes + p.empresaNoMes <= p.mes.desligados, "pedido + empresa não passa do total");
  ok(p.quadroHoje >= 0 && p.placar.desligamentos >= 0, "números não negativos");
  const r = renderizarPanorama(p, null);
  ok(r.html.includes("Relatório gerencial de RH") && r.texto.length > 0, "renderiza HTML e texto");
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
