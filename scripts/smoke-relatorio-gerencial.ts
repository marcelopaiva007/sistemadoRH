// Fumaça do relatório gerencial mensal (lib/relatorio-gerencial-mensal.ts)
// contra o banco de verdade: monta o panorama do escopo das primeiras
// empresas ativas (só leitura) e, numa empresa de teste criada aqui e
// apagada no fim, grava o plano de ação duas vezes (a segunda não pode
// duplicar) e confere a cobrança no mês seguinte. Nenhum e-mail sai.
//
//   npx tsx scripts/smoke-relatorio-gerencial.ts
import "dotenv/config";
import { prisma } from "../lib/prisma";
import { montarPanorama, registrarPlanoDoRelatorio, renderizarPanorama, type Panorama } from "../lib/relatorio-gerencial-mensal";

let falhas = 0;
function ok(cond: boolean, msg: string) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    falhas++;
    console.error(`  ✗ FALHOU: ${msg}`);
  }
}

async function planoGravadoECobrado() {
  console.log("\nPlano de ação gravado e cobrado (empresa de teste)\n");
  const sufixo = Date.now();
  const marca = await prisma.marca.create({
    data: { nome: `__smoke_relger_${sufixo}`, grupo: { connectOrCreate: { where: { nome: "CI Fixture" }, create: { nome: "CI Fixture" } } } },
  });
  const empresa = await prisma.empresa.create({ data: { nome: `__smoke_relger_${sufixo}`, marcaId: marca.id } });
  try {
    const escopo = [empresa.id];
    const plano: Pick<Panorama, "competencia" | "mesRotulo" | "planoDeAcao"> = {
      competencia: "2026-11",
      mesRotulo: "novembro/2026",
      planoDeAcao: [
        { chave: "a", acao: "Ação entregue", responsavel: "Diretoria", prazo: "até 10/12/2026", prazoData: new Date(Date.UTC(2026, 11, 10)) },
        { chave: "b", acao: "Ação esquecida", responsavel: "Gestor X", prazo: "até 10/12/2026", prazoData: new Date(Date.UTC(2026, 11, 10)) },
      ],
    };
    ok((await registrarPlanoDoRelatorio(escopo, plano)) === 2, "grava as 2 ações na tela de Planos");
    ok((await registrarPlanoDoRelatorio(escopo, plano)) === 0, "rodar de novo no mês não duplica");
    const gravadas = await prisma.planoAcao.findMany({ where: { empresaId: empresa.id }, select: { responsavelId: true, responsavelNome: true, descricao: true } });
    ok(gravadas.every((g) => g.responsavelId === null && g.descricao?.includes(`Responsável sugerido: ${g.responsavelNome}`)), "nasce com o papel sugerido, sem pessoa, e a sugestão na descrição");
    // Na tela, alguém escolhe o usuário da ação esquecida; a entregue fica só com o papel.
    await prisma.planoAcao.updateMany({
      where: { empresaId: empresa.id, titulo: "Ação esquecida" },
      data: { responsavelId: `__smoke_user_${sufixo}`, responsavelNome: "Gestor X" },
    });
    await prisma.planoAcao.updateMany({
      where: { empresaId: empresa.id, titulo: "Ação entregue" },
      data: { status: "CONCLUIDO", concluidoEm: new Date(Date.UTC(2026, 11, 9)) },
    });
    await prisma.planoAcao.updateMany({
      where: { empresaId: empresa.id, titulo: "Ação esquecida" },
      data: { motivoAtraso: "Dependia de outra área", motivoAtrasoEm: new Date() },
    });
    // Relatório de dezembro (enviado em janeiro) cobra o plano de novembro.
    const dez = await montarPanorama(escopo, new Date(Date.UTC(2027, 0, 2)));
    const cb = dez?.cobranca;
    ok(cb?.planoDe === "novembro/2026" && cb.total === 2, "relatório seguinte cobra o plano de novembro");
    ok(cb?.entreguesNoPrazo === 1 && cb?.naoEntregues === 1, "1 entregue no prazo, 1 não entregue");
    ok(cb?.porResponsavel[0]?.responsavel === "Gestor X" && cb.porResponsavel[0].atrasadas === 1, "nomeia quem não entregou");
    ok(cb?.porResponsavel[0]?.conversaIndividual === true && cb.porResponsavel[0].temPessoa, "Gestor X (com usuário) vai para conversa individual");
    ok(cb?.reconhecimento.length === 0 && cb.semPessoa === 1, "Diretoria sem pessoa escolhida não entra no reconhecimento e conta como sem pessoa");
    ok(cb?.acoes.find((l) => l.responsavel === "Gestor X")?.motivoAtraso === "Dependia de outra área", "traz o motivo do atraso gravado na tela");
  } finally {
    await prisma.planoAcao.deleteMany({ where: { empresaId: empresa.id } });
    await prisma.empresa.delete({ where: { id: empresa.id } });
    await prisma.marca.delete({ where: { id: marca.id } });
  }
}

async function main() {
  const empresas = await prisma.empresa.findMany({ where: { ativo: true }, select: { id: true }, take: 5 });
  const escopo = empresas.map((e) => e.id);
  console.log(`Relatório gerencial — escopo de ${escopo.length} empresa(s)\n`);

  ok((await montarPanorama([])) === null, "escopo vazio não monta relatório");
  if (escopo.length === 0) {
    console.log("  (banco sem empresa ativa — panorama real pulado)");
    return;
  }
  const p = await montarPanorama(escopo);
  ok(p !== null, "monta o panorama");
  if (!p) return;
  ok(p.saidasDoMes.length === p.mes.desligados, `lista do mês bate com o total (${p.saidasDoMes.length} = ${p.mes.desligados})`);
  ok(p.porCausa.reduce((s, c) => s + c.total, 0) === p.mes.desligados, "causas somam os desligamentos do mês");
  ok(p.pedidosNoMes + p.empresaNoMes <= p.mes.desligados, "pedido + empresa não passa do total");
  ok(p.quadroHoje >= 0 && p.placar.desligamentos >= 0, "números não negativos");
  ok(p.planoDeAcao.every((x) => x.acao && x.responsavel && x.prazo.startsWith("até ")), "plano de ação com responsável e prazo");
  const r = renderizarPanorama(p, null);
  ok(r.html.includes("Relatório gerencial de RH") && r.texto.length > 0, "renderiza HTML e texto");
}

async function tudo() {
  await main();
  await planoGravadoECobrado();
}

tudo()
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
