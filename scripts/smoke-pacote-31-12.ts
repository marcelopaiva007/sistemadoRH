// Pacote da O.S. de 31/12/2026 (v1.233.0) contra o banco: avisos de decisão,
// histórico do bot, abono parcial, férias (faixas, análise, avisos ao RH) e
// motorista externo. O Telegram é de mentira — nada sai.
//   DATABASE_URL=... npx tsx scripts/smoke-pacote-31-12.ts
import "dotenv/config";
import assert from "node:assert/strict";
import { dataUTC, somarDiasUTC } from "../lib/datas";

const enviados: { chat: string; texto: string }[] = [];
const fetchReal = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  if (!String(url).includes("api.telegram.org")) return fetchReal(url as string, init);
  const corpo = JSON.parse(String(init?.body));
  enviados.push({ chat: corpo.chat_id, texto: corpo.text });
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}) as typeof fetch;
process.env.TELEGRAM_BOT_TOKEN = "teste";
for (const k of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS"]) delete process.env[k];

async function main() {
  const { prisma } = await import("../lib/prisma");
  const { avisarDecisao } = await import("../lib/avisos-decisao");
  const { sendTelegramMessage, enviarTelegramReservado } = await import("../lib/telegram");
  const { abonosDoMes } = await import("../lib/ponto-abonos");
  const { faixasDeFerias, CHAVES_CONFIG } = await import("../lib/configuracao-avisos");
  const { quadroDeFerias } = await import("../lib/ferias-carteira");
  const { feriasPorFaixa } = await import("../lib/pendencias");
  const { enviarAvisosDeFeriasAoRH, primeiroDiaUtil } = await import("../lib/avisos-ferias-rh");
  const { rotuloDoCondutor, SELECT_NOME_CONDUTOR, WHERE_CONDUTOR_ATIVO } = await import("../lib/processos/condutor");

  const comecou = new Date();
  const marca = `smoke3112-${Date.now()}`;
  const grupo = await prisma.grupo.create({ data: { nome: marca } });
  const m = await prisma.marca.create({ data: { nome: marca, grupoId: grupo.id } });
  const empresa = await prisma.empresa.create({ data: { nome: marca, marcaId: m.id, ativo: true } });
  const setor = await prisma.setor.create({ data: { empresaId: empresa.id, nome: "Técnica", ativo: true } });
  const posicao = await prisma.posicao.create({ data: { empresaId: empresa.id, nome: "Técnico" } });
  const pessoa = (nome: string, dataAdmissao: Date, telegramChatId: string | null = null) =>
    prisma.colaborador.create({
      data: { empresaId: empresa.id, setorId: setor.id, posicaoId: posicao.id, nome, dataAdmissao, telegramChatId, ativo: true },
    });
  const configsAntes = await prisma.configuracaoAviso.findMany();
  await prisma.configuracaoAviso.deleteMany();
  const usuarioIds: string[] = [];
  try {
    const hoje = dataUTC(2027, 1, 4);
    const ana = await pessoa("ANA SOUZA", dataUTC(2025, 12, 29), `${marca}-ana`);

    // --- Avisos de decisão
    const p = { colaboradorId: ana.id, texto: "Suas férias foram aprovadas." };
    assert.equal(await avisarDecisao({ tipo: "ferias", ...p }), false, "férias nasce desligado");
    assert.equal(await avisarDecisao({ tipo: "ausencias", ...p }), false);
    assert.equal(await avisarDecisao({ tipo: "ponto", ...p }), false);
    assert.equal(await avisarDecisao({ tipo: "documentos", ...p }), true, "documento devolvido já avisava");
    await prisma.configuracaoAviso.create({ data: { chave: CHAVES_CONFIG.decisao("ferias"), valor: "sim" } });
    assert.equal(await avisarDecisao({ tipo: "ferias", ...p, naoAvisar: true }), false, "a caixa vale com o aviso ligado");
    assert.equal(await avisarDecisao({ tipo: "ferias", ...p }), true);
    assert.equal(enviados.length, 2);
    assert.match(enviados[1].texto, /^Olá, Ana! Suas férias foram aprovadas\./);

    // --- Histórico do bot: guarda, mascara link e não expõe demanda
    await sendTelegramMessage(`${marca}-ana`, "Abra https://rh.assinelm.com/portal/entrar?t=abc e use 123456");
    await enviarTelegramReservado(`${marca}-ana`, "Demitir fulano até sexta");
    await sendTelegramMessage(`${marca}-ninguem`, "chat sem ficha não grava");
    const historico = await prisma.mensagemTelegram.findMany({ where: { colaboradorId: ana.id }, orderBy: { enviadaEm: "asc" } });
    assert.equal(historico.length, 4);
    assert.equal(historico[2].texto, "Abra [link] e use ••••••");
    assert.doesNotMatch(historico[3].texto, /fulano/);

    // --- Abono: 14h às 17h = 3 h; o mesmo atestado nos dois lugares não dobra
    const dia = dataUTC(2026, 12, 14);
    await prisma.ausencia.create({
      data: {
        empresaId: empresa.id, colaboradorId: ana.id, tipo: "ATESTADO", dataInicio: dia, dataFim: dia, dias: 0,
        abonada: true, status: "APROVADA", periodo: "HORARIO", horaInicio: "14:00", horaFim: "17:00",
      },
    });
    await prisma.tratamentoPonto.createMany({
      data: [
        { periodo: "HORARIO", horaInicio: "14:00", horaFim: "17:00", dataFato: dia },
        { periodo: "MANHA", dataFato: dataUTC(2026, 12, 15) },
        { periodo: "INTEIRO", dataFato: dataUTC(2026, 12, 16) },
        { periodo: null, dataFato: dataUTC(2026, 12, 17) }, // antigo: não diz quanto
        { periodo: "TARDE", dataFato: dataUTC(2026, 12, 18), status: "PENDENTE" },
      ].map((t) => ({
        empresaId: empresa.id, colaboradorId: ana.id, tipo: "ABONO_ATESTADO", motivo: "smoke", status: "APROVADO", ...t,
      })),
    });
    const abono = (await abonosDoMes(prisma, empresa.id, "2026-12")).get(ana.id)!;
    assert.deepEqual([abono.minutos, abono.dias], [3 * 60 + 4 * 60, 1]);
    assert.equal(abono.detalhes[0], "14/12/2026: 14:00 às 17:00 (3h)");

    // --- Férias: quadro × pendência, análise e avisos ao RH
    const sandra = await pessoa("SANDRA", dataUTC(2023, 6, 1));
    await pessoa("NOVATO", dataUTC(2026, 8, 1));
    const faixas = await faixasDeFerias();
    assert.deepEqual(faixas, { planejar: 90, programar: 60, urgente: 30 });
    const quadro = await quadroDeFerias(prisma, [empresa.id], faixas, hoje);
    assert.deepEqual(
      quadro.map((l) => [l.nome, l.faixa]),
      [["SANDRA", "EM_DOBRA"], ["SANDRA", "EM_DOBRA"], ["SANDRA", null], ["ANA SOUZA", null]],
    );
    // A pendência conta pessoa, e só a que está em faixa.
    assert.deepEqual(await feriasPorFaixa([empresa.id]), { EM_DOBRA: 1, URGENTE: 0, PROGRAMAR: 0, PLANEJAR: 0 });

    const periodo1 = dataUTC(2023, 6, 1);
    const analise = { empresaId: empresa.id, colaboradorId: sandra.id, periodoAquisitivoInicio: periodo1, motivo: "jurídico" };
    await prisma.analiseFerias.create({ data: { ...analise, revisarEm: hoje } });
    await assert.rejects(prisma.analiseFerias.create({ data: { ...analise, revisarEm: hoje } }), "uma aberta por período");
    await prisma.analiseFerias.create({
      data: { ...analise, periodoAquisitivoInicio: dataUTC(2024, 6, 1), revisarEm: dataUTC(2030, 1, 1) },
    });
    const [s1, s2] = (await quadroDeFerias(prisma, [empresa.id], faixas, hoje)).filter((l) => l.nome === "SANDRA");
    assert.deepEqual([s1.faixa, s2.faixa], ["EM_DOBRA", null], "revisão chegou → volta; a outra segue em análise");

    assert.equal(primeiroDiaUtil(dataUTC(2027, 1, 20)).toISOString().slice(0, 10), "2027-01-04");
    assert.equal(primeiroDiaUtil(dataUTC(2027, 2, 20)).toISOString().slice(0, 10), "2027-02-01");
    assert.equal(primeiroDiaUtil(dataUTC(2027, 5, 20)).toISOString().slice(0, 10), "2027-05-03");

    const rh = await pessoa("RH DE TESTE", dataUTC(2026, 9, 1), `${marca}-rh`);
    const criarUsuario = async (sufixo: string, colaboradorId: string | null, empresaId: string | null) => {
      const u = await prisma.user.create({
        data: {
          nome: `RH ${sufixo}`, username: `${marca}-${sufixo}`, passwordHash: "x", role: "RH_MANAGER", grupoId: grupo.id, colaboradorId,
          ...(empresaId ? { empresas: { create: { empresaId, role: "RH_MANAGER", ativo: true } } } : {}),
        },
      });
      usuarioIds.push(u.id);
    };
    await criarUsuario("com-acesso", rh.id, empresa.id);
    await criarUsuario("sem-acesso", null, null);
    enviados.length = 0;
    const r1 = await enviarAvisosDeFeriasAoRH(hoje);
    const doRh = enviados.filter((e) => e.chat === `${marca}-rh`);
    assert.equal(r1.avisados, 1);
    assert.equal(doRh.length, 1, "uma mensagem só por dia");
    assert.match(doRh[0].texto, /ANA SOUZA \(.*\) completou o período em 28\/12\/2026\. Prazo para começar as férias: 29\/11\/2027\./);
    assert.match(doRh[0].texto, /Análises para revisar \(1\)/);
    assert.match(doRh[0].texto, /Resumo: completaram em 12\/2026 \(1\)/);
    assert.doesNotMatch(doRh[0].texto, /jurídico/, "o motivo não sai do sistema");
    assert.equal(enviados.filter((e) => e.chat === `${marca}-ana`).length, 0, "colaborador não é avisado");
    enviados.length = 0;
    await enviarAvisosDeFeriasAoRH(somarDiasUTC(hoje, 1));
    assert.equal(enviados.length, 0, "não repete");

    // --- Frota: motorista externo
    await assert.rejects(prisma.condutor.create({ data: { empresaId: empresa.id } }), "sem ficha precisa de nome");
    const antes = await prisma.colaborador.count({ where: { empresaId: empresa.id } });
    const camila = await prisma.condutor.create({ data: { empresaId: empresa.id, nomeExterno: "Camila", condutorExterno: true } });
    const veiculo = await prisma.veiculo.create({
      data: { empresaId: empresa.id, placa: `T${String(Date.now()).slice(-6)}`, motoristaExternoId: camila.id, observacoes: "fica" },
    });
    assert.equal(await prisma.colaborador.count({ where: { empresaId: empresa.id } }), antes, "externo não é colaborador");
    const [lido] = await prisma.condutor.findMany({
      where: { empresaId: empresa.id, ...WHERE_CONDUTOR_ATIVO },
      select: SELECT_NOME_CONDUTOR,
    });
    assert.equal(rotuloDoCondutor(lido), "Camila (externo)");
    assert.equal((await prisma.veiculo.findUniqueOrThrow({ where: { id: veiculo.id } })).observacoes, "fica");
    console.log("Pacote 31/12: tudo certo.");
  } finally {
    await prisma.user.deleteMany({ where: { id: { in: usuarioIds } } });
    await prisma.veiculo.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.condutor.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.colaborador.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.posicao.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.setor.deleteMany({ where: { empresaId: empresa.id } });
    // A rodada marca avisos de TODA a base: desfaz, para o de verdade sair.
    await prisma.avisoFeriasEnviado.deleteMany({ where: { enviadoEm: { gte: comecou } } });
    await prisma.empresa.delete({ where: { id: empresa.id } });
    await prisma.marca.delete({ where: { id: m.id } });
    await prisma.grupo.delete({ where: { id: grupo.id } });
    await prisma.configuracaoAviso.deleteMany();
    if (configsAntes.length) await prisma.configuracaoAviso.createMany({ data: configsAntes });
    await prisma.$disconnect();
  }
}

main().then(() => process.exit(0), (e) => {
  console.error(e);
  process.exit(1);
});
