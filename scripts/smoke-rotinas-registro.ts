// Registro das rotinas automáticas contra o banco de verdade
// (lib/rotinas-registro.ts). Usa a chave "backup-db" (que não está agendada) e
// apaga o que gravou.
//
//   npx tsx scripts/smoke-rotinas-registro.ts
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "../lib/prisma";
import { comRegistro } from "../lib/rotinas-registro";

let falhas = 0;
function ok(cond: boolean, msg: string) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    falhas++;
    console.error(`  ✗ FALHOU: ${msg}`);
  }
}

const ROTINA = "backup-db" as const;
const req = () => new NextRequest("http://localhost/api/cron/backup-db");
const limpar = () =>
  prisma.$transaction([prisma.execucaoRotina.deleteMany({ where: { rotina: ROTINA } }), prisma.rotinaEstado.deleteMany({ where: { rotina: ROTINA } })]);

async function main() {
  await limpar();
  try {
    console.log("Registro das rotinas (banco)\n");
    const naoAutorizado = await comRegistro(ROTINA, async () => NextResponse.json({ error: "Unauthorized" }, { status: 401 }))(req());
    ok(naoAutorizado.status === 401 && (await prisma.rotinaEstado.count({ where: { rotina: ROTINA } })) === 0, "401 não registra nada");

    const pulada = await comRegistro(ROTINA, async () => NextResponse.json({ ok: true, pulado: true }))(req());
    const estado1 = await prisma.rotinaEstado.findUnique({ where: { rotina: ROTINA } });
    ok(pulada.status === 200 && (await pulada.json()).pulado === true, "a resposta da rota volta intacta");
    ok(!!estado1 && estado1.ultimaExecucaoEm === null && (await prisma.execucaoRotina.count({ where: { rotina: ROTINA } })) === 0, "chamada fora do horário: só a batida, sem histórico");

    await comRegistro(ROTINA, async () => NextResponse.json({ ok: true, enviados: 7 }))(req());
    const exec = await prisma.execucaoRotina.findFirst({ where: { rotina: ROTINA } });
    const estado2 = await prisma.rotinaEstado.findUnique({ where: { rotina: ROTINA } });
    ok(exec?.situacao === "OK" && exec.resumo === '{"ok":true,"enviados":7}' && exec.duracaoMs >= 0, "execução OK entra no histórico com o resumo e a duração");
    ok(estado2?.ultimaSituacao === "OK" && estado2.ultimaExecucaoEm !== null, "estado guarda a última execução");

    await comRegistro(ROTINA, async () => NextResponse.json({ error: "Backup falhou" }, { status: 500 }))(req());
    const erro = await prisma.execucaoRotina.findFirst({ where: { rotina: ROTINA, situacao: "ERRO" } });
    ok(erro?.erro === "Backup falhou" && erro.resumo === null, "500 vira ERRO com a mensagem");

    let relancou = false;
    try {
      await comRegistro(ROTINA, async () => {
        throw new Error("explodiu");
      })(req());
    } catch {
      relancou = true;
    }
    const explodiu = await prisma.execucaoRotina.findFirst({ where: { rotina: ROTINA, erro: "explodiu" } });
    ok(relancou && explodiu?.situacao === "ERRO", "exceção é registrada e relançada (a rota falha como antes)");

    const antiga = new Date(Date.now() - 100 * 24 * 3600 * 1000);
    await prisma.execucaoRotina.create({ data: { rotina: ROTINA, iniciadaEm: antiga, duracaoMs: 1, situacao: "OK" } });
    await comRegistro(ROTINA, async () => NextResponse.json({ ok: true }))(req());
    ok((await prisma.execucaoRotina.count({ where: { rotina: ROTINA, iniciadaEm: { lt: new Date(Date.now() - 95 * 24 * 3600 * 1000) } } })) === 0, "histórico de mais de 90 dias é apagado");
  } finally {
    await limpar();
    await prisma.$disconnect();
  }
  if (falhas) {
    console.error(`\n${falhas} falha(s)`);
    process.exit(1);
  }
  console.log("\nTudo certo.");
}

main();
