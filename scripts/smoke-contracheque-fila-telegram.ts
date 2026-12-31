// O Telegram do contracheque só sai depois do e-mail (v1.233.0).
//
// Sobe um servidor SMTP de mentira e troca o `fetch` do Telegram por um que só
// anota: o caminho inteiro (envio → teto → fila → lembrete) roda de verdade,
// contra o banco, sem mandar nada a ninguém.
//   DATABASE_URL=... npx tsx scripts/smoke-contracheque-fila-telegram.ts
import "dotenv/config";
import assert from "node:assert/strict";
import net from "node:net";

const telegrams: { chat: string; texto: string }[] = [];
const fetchReal = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  if (!String(url).includes("api.telegram.org")) return fetchReal(url as string, init);
  const corpo = JSON.parse(String(init?.body));
  telegrams.push({ chat: corpo.chat_id, texto: corpo.text });
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}) as typeof fetch;

const emails: string[] = [];
const smtp = net.createServer((s) => {
  let emDados = false;
  s.on("error", () => {});
  s.write("220 teste\r\n");
  s.on("data", (b) => {
    for (const linha of b.toString().split("\r\n")) {
      if (emDados) {
        if (linha === ".") {
          emDados = false;
          s.write("250 ok\r\n");
        }
        continue;
      }
      if (!linha) continue;
      if (/^EHLO/i.test(linha)) s.write("250-teste\r\n250 AUTH PLAIN\r\n");
      else if (/^AUTH/i.test(linha)) s.write("235 ok\r\n");
      else if (/^RCPT TO:<(.+)>/i.test(linha)) {
        emails.push(linha.match(/<(.+)>/)![1]);
        s.write("250 ok\r\n");
      } else if (/^DATA/i.test(linha)) {
        emDados = true;
        s.write("354 manda\r\n");
      } else if (/^QUIT/i.test(linha)) s.end("221 tchau\r\n");
      else s.write("250 ok\r\n");
    }
  });
});

async function main() {
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  Object.assign(process.env, {
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String((smtp.address() as net.AddressInfo).port),
    SMTP_USER: "u",
    SMTP_PASS: "p",
    EMAIL_FROM: "rh@teste.local",
    TELEGRAM_BOT_TOKEN: "teste",
  });
  const { prisma } = await import("../lib/prisma");
  const { enviarContracheques } = await import("../lib/contracheques/envio");
  const { processarFilaEmailContracheque } = await import("../lib/contracheques/fila-email");
  const { rodadaLembreteContracheque } = await import("../lib/contracheques/lembretes");
  const { LIMITE_DIARIO_ENVIOS } = await import("../lib/constants-rh");

  const setor = await prisma.setor.findFirstOrThrow({ where: { ativo: true }, select: { id: true, empresaId: true } });
  const posicao = await prisma.posicao.findFirstOrThrow({ where: { empresaId: setor.empresaId } });
  const marca = `smoke-fila-${Date.now()}`;
  const ids: string[] = [];
  const docs: Record<string, string> = {};
  try {
    for (const [nome, email, chat] of [
      ["Comum", `a@${marca}.com`, `${marca}-a`],
      ["Semmail", null, `${marca}-b`],
      ["Nafila", `c@${marca}.com`, `${marca}-c`],
    ] as const) {
      const c = await prisma.colaborador.create({
        data: {
          empresaId: setor.empresaId,
          setorId: setor.id,
          posicaoId: posicao.id,
          nome: `${nome} SMOKE`,
          email,
          telegramChatId: chat,
          ativo: true,
        },
      });
      ids.push(c.id);
      const arq = await prisma.arquivo.create({
        data: { empresaId: setor.empresaId, nome: "c.pdf", mimeType: "application/pdf", tamanhoBytes: 1, conteudo: Buffer.from("x") },
      });
      const d = await prisma.documentoColaborador.create({
        data: {
          empresaId: setor.empresaId,
          colaboradorId: c.id,
          tipo: "CONTRACHEQUE",
          competencia: new Date("2026-11-01T00:00:00Z"),
          arquivoId: arq.id,
        },
      });
      docs[nome] = d.id;
    }
    const recibo = (n: string) => prisma.reciboContracheque.findUnique({ where: { documentoId: docs[n] } });

    // 1. Dia com saldo: e-mail e Telegram.
    let r = await enviarContracheques([docs.Comum], { nome: "smoke" });
    assert.equal(r.avisados, 1);
    assert.deepEqual([emails.length, telegrams.length], [1, 1]);
    assert.equal((await recibo("Comum"))!.canal, "AMBOS");

    // 2. Sem e-mail: nada sai, nem Telegram, e continua "não enviado".
    r = await enviarContracheques([docs.Semmail], { nome: "smoke" });
    assert.equal(r.semCanal, 1);
    assert.equal(telegrams.length, 1);
    assert.equal((await recibo("Semmail"))!.enviadoEm, null);

    // 3. Teto estourado: vai para a fila SEM avisar no Telegram.
    await prisma.emailEnviado.createMany({
      data: Array.from({ length: LIMITE_DIARIO_ENVIOS }, () => ({ para: `${marca}@x.com`, assunto: "smoke", ok: true, enviadoEm: new Date() })),
    });
    r = await enviarContracheques([docs.Nafila], { nome: "smoke" });
    assert.equal(r.naFila, 1);
    assert.equal(telegrams.length, 1, "Telegram não pode sair com o e-mail na fila");
    assert.ok((await recibo("Nafila"))!.emailNaFilaDesde);

    // 4. Na fila não se cobra, mesmo no "dia 2".
    const daqui2 = new Date(Date.now() + 2 * 86_400_000);
    await rodadaLembreteContracheque(daqui2);
    assert.equal(telegrams.filter((t) => t.chat === `${marca}-c`).length, 0);

    // 5. Saldo voltou: e-mail e Telegram juntos, e o prazo recomeça ali.
    await prisma.reciboContracheque.update({
      where: { documentoId: docs.Nafila },
      data: { enviadoEm: new Date(Date.now() - 4 * 86_400_000) },
    });
    await prisma.emailEnviado.deleteMany({ where: { para: `${marca}@x.com` } });
    const f = await processarFilaEmailContracheque();
    assert.equal(f.enviados, 1);
    const daFila = (await recibo("Nafila"))!;
    assert.equal(daFila.canal, "AMBOS");
    assert.equal(daFila.emailNaFilaDesde, null);
    assert.ok(Date.now() - daFila.enviadoEm!.getTime() < 60_000);
    assert.equal(telegrams.filter((t) => t.chat === `${marca}-c`).length, 1);

    // 6. Dois dias depois da SAÍDA do e-mail, aí sim o lembrete.
    await rodadaLembreteContracheque(daqui2);
    assert.equal(telegrams.filter((t) => t.chat === `${marca}-c`).length, 2);
    console.log("Contracheque: Telegram só depois do e-mail — tudo certo.");
  } finally {
    await prisma.reciboContracheque.deleteMany({ where: { colaboradorId: { in: ids } } });
    const comArquivo = await prisma.documentoColaborador.findMany({ where: { colaboradorId: { in: ids } }, select: { arquivoId: true } });
    await prisma.documentoColaborador.deleteMany({ where: { colaboradorId: { in: ids } } });
    await prisma.arquivo.deleteMany({ where: { id: { in: comArquivo.map((d) => d.arquivoId!).filter(Boolean) } } });
    await prisma.colaborador.deleteMany({ where: { id: { in: ids } } });
    await prisma.emailEnviado.deleteMany({ where: { para: { contains: marca } } });
    await prisma.$disconnect();
    smtp.close();
  }
}

main().then(() => process.exit(0), (e) => {
  console.error(e);
  process.exit(1);
});
