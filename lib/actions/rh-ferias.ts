"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireEmpresaAccess } from "@/lib/rh-auth-guard";
import { registrarAuditoria } from "@/lib/audit";
import { dataDoFormulario, formatarData, hojeUTC, somarDiasUTC } from "@/lib/datas";
import { calcularFerias, diasForaDoPrazo, validarSolicitacaoFerias } from "@/lib/ferias";
import { SELECT_AUSENCIAS_PARA_FERIAS, WHERE_AUSENCIAS_PARA_FERIAS } from "@/lib/ferias-clt";
import { avisarDecisao } from "@/lib/avisos-decisao";
import type { ActionResult } from "@/lib/constants";

async function carregarContexto(empresaId: string, colaboradorId: string) {
  const colaborador = await prisma.colaborador.findFirst({
    where: { id: colaboradorId, empresaId },
    select: { id: true, nome: true, dataAdmissao: true },
  });
  if (!colaborador) return null;

  const [solicitacoes, ausencias] = await Promise.all([
    prisma.solicitacaoFerias.findMany({
      where: { colaboradorId, status: { in: ["APROVADA", "PENDENTE"] } },
      select: { id: true, periodoAquisitivoInicio: true, dias: true, diasAbono: true, status: true },
    }),
    // Faltas injustificadas (art. 130) e afastamentos do INSS (art. 133) mudam
    // o direito do período — 26/11/2026. Mesma busca da tela, para o saldo que
    // o RH vê ser o saldo que a validação usa.
    prisma.ausencia.findMany({
      where: { colaboradorId, ...WHERE_AUSENCIAS_PARA_FERIAS },
      select: SELECT_AUSENCIAS_PARA_FERIAS,
    }),
  ]);
  return { colaborador, solicitacoes, ausencias };
}

export async function solicitarFerias(
  empresaId: string,
  colaboradorId: string,
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);

  const ctx = await carregarContexto(empresaId, colaboradorId);
  if (!ctx) return { ok: false, error: "Colaborador não encontrado nesta empresa." };
  if (!ctx.colaborador.dataAdmissao) {
    return {
      ok: false,
      error: "Preencha a data de admissão na ficha do colaborador antes de programar férias.",
    };
  }

  const periodoAquisitivoInicio = dataDoFormulario(formData.get("periodoAquisitivoInicio"));
  const dataInicio = dataDoFormulario(formData.get("dataInicio"));
  const dataFim = dataDoFormulario(formData.get("dataFim"));
  if (!periodoAquisitivoInicio) return { ok: false, error: "Selecione o período aquisitivo." };
  if (!dataInicio || !dataFim) return { ok: false, error: "Informe o início e o fim das férias." };

  const diasAbono = Number.parseInt(String(formData.get("diasAbono") ?? "0"), 10) || 0;
  const decimoAntecipado = formData.get("decimoAntecipado") === "true";
  const observacoes = String(formData.get("observacoes") ?? "").trim() || null;

  const resumo = calcularFerias(ctx.colaborador.dataAdmissao, ctx.solicitacoes, undefined, ctx.ausencias);
  const validacao = validarSolicitacaoFerias({
    resumo,
    periodoAquisitivoInicio,
    dataInicio,
    dataFim,
    diasAbono,
    fracoesExistentes: ctx.solicitacoes.filter(
      (s) => s.periodoAquisitivoInicio.getTime() === periodoAquisitivoInicio.getTime(),
    ),
  });
  if (!validacao.ok) return { ok: false, error: validacao.error };

  // Duas férias sobrepostas para a mesma pessoa é sempre erro de digitação.
  const conflito = await prisma.solicitacaoFerias.findFirst({
    where: {
      colaboradorId,
      status: { in: ["APROVADA", "PENDENTE"] },
      dataInicio: { lte: dataFim },
      dataFim: { gte: dataInicio },
    },
    select: { dataInicio: true, dataFim: true },
  });
  if (conflito) {
    return {
      ok: false,
      error: `Já existe um período de férias de ${formatarData(conflito.dataInicio)} a ${formatarData(conflito.dataFim)} que se sobrepõe a este.`,
    };
  }

  const solicitacao = await prisma.solicitacaoFerias.create({
    data: {
      empresaId,
      colaboradorId,
      periodoAquisitivoInicio,
      dataInicio,
      dataFim,
      dias: validacao.dias,
      diasAbono,
      decimoAntecipado,
      observacoes,
      solicitadoPorId: usuario?.id ?? null,
      solicitadoPorNome: usuario?.name ?? null,
    },
  });

  await registrarAuditoria({
    empresaId,
    acao: "CRIAR",
    entidade: "SolicitacaoFerias",
    entidadeId: solicitacao.id,
    resumo: `Férias de ${ctx.colaborador.nome} solicitadas: ${formatarData(dataInicio)} a ${formatarData(dataFim)} (${validacao.dias} dias).`,
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/aprovacoes`);
  revalidatePath(`/rh/${empresaId}/vencimentos`);
  return { ok: true };
}

export async function decidirFerias(
  empresaId: string,
  id: string,
  decisao: "APROVADA" | "REPROVADA" | "CANCELADA",
  motivo?: string,
  /** "Não avisar o colaborador" desta decisão. */
  naoAvisar?: boolean,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);

  const solicitacao = await prisma.solicitacaoFerias.findFirst({
    where: { id, empresaId },
    select: {
      id: true,
      status: true,
      colaboradorId: true,
      dataInicio: true,
      dataFim: true,
      dias: true,
      diasAbono: true,
      periodoAquisitivoInicio: true,
      colaborador: { select: { nome: true, dataAdmissao: true } },
    },
  });
  if (!solicitacao) return { ok: false, error: "Solicitação não encontrada nesta empresa." };
  // Aprovar/reprovar só vale para pendente; cancelar também vale para férias já
  // aprovadas que não vão mais acontecer (o registro fica, com o motivo).
  const permitido =
    solicitacao.status === "PENDENTE" ||
    (decisao === "CANCELADA" && solicitacao.status === "APROVADA");
  if (!permitido) {
    return { ok: false, error: `Não é possível ${decisao.toLowerCase()} uma solicitação ${solicitacao.status.toLowerCase()}.` };
  }

  // Entre o pedido e a aprovação outras férias podem ter consumido o saldo —
  // revalida contra o estado atual antes de aprovar. Desde 26/11/2026 com as
  // MESMAS regras do pedido (direito pelo art. 130/133, fracionamento e dia de
  // início do art. 134): um pedido anterior a elas, ou uma falta lançada
  // depois do pedido, não passa na aprovação sem o RH ver o motivo.
  if (decisao === "APROVADA" && solicitacao.colaborador.dataAdmissao) {
    const [outras, ausencias] = await Promise.all([
      prisma.solicitacaoFerias.findMany({
        where: {
          colaboradorId: solicitacao.colaboradorId,
          status: { in: ["APROVADA", "PENDENTE"] },
          id: { not: id },
        },
        select: { periodoAquisitivoInicio: true, dias: true, diasAbono: true, status: true },
      }),
      prisma.ausencia.findMany({
        where: { colaboradorId: solicitacao.colaboradorId, ...WHERE_AUSENCIAS_PARA_FERIAS },
        select: SELECT_AUSENCIAS_PARA_FERIAS,
      }),
    ]);
    const resumo = calcularFerias(solicitacao.colaborador.dataAdmissao, outras, undefined, ausencias);
    const periodo = resumo.periodos.find(
      (p) => p.inicio.getTime() === solicitacao.periodoAquisitivoInicio.getTime(),
    );
    if (!periodo || periodo.saldo < solicitacao.dias + solicitacao.diasAbono) {
      return {
        ok: false,
        error: `Não há mais saldo neste período aquisitivo (restam ${periodo?.saldo ?? 0} dia(s)). Reprove ou peça um novo período.`,
      };
    }
    const validacao = validarSolicitacaoFerias({
      resumo,
      periodoAquisitivoInicio: solicitacao.periodoAquisitivoInicio,
      dataInicio: solicitacao.dataInicio,
      dataFim: solicitacao.dataFim,
      diasAbono: solicitacao.diasAbono,
      fracoesExistentes: outras.filter(
        (o) => o.periodoAquisitivoInicio.getTime() === solicitacao.periodoAquisitivoInicio.getTime(),
      ),
    });
    if (!validacao.ok) return { ok: false, error: `Não dá para aprovar: ${validacao.error}` };
  }

  await prisma.solicitacaoFerias.update({
    where: { id },
    data: {
      status: decisao,
      decididoPorId: usuario?.id ?? null,
      decididoPorNome: usuario?.name ?? null,
      decididoEm: new Date(),
      motivoDecisao: motivo?.trim() || null,
    },
  });

  const acao = decisao === "APROVADA" ? "APROVAR" : decisao === "REPROVADA" ? "REPROVAR" : "CANCELAR";
  await registrarAuditoria({
    empresaId,
    acao,
    entidade: "SolicitacaoFerias",
    entidadeId: id,
    resumo: `Férias de ${solicitacao.colaborador.nome} (${formatarData(solicitacao.dataInicio)} a ${formatarData(solicitacao.dataFim)}) — ${decisao.toLowerCase()}.`,
    detalhes: motivo ? { motivo } : undefined,
  });

  const intervalo = `${formatarData(solicitacao.dataInicio)} a ${formatarData(solicitacao.dataFim)}`;
  await avisarDecisao({
    tipo: "ferias",
    colaboradorId: solicitacao.colaboradorId,
    naoAvisar,
    texto:
      (decisao === "APROVADA"
        ? `Suas férias de ${intervalo} (${solicitacao.dias} dias) foram aprovadas. Volta ao trabalho em ${formatarData(somarDiasUTC(solicitacao.dataFim, 1))}.`
        : decisao === "REPROVADA"
          ? `O pedido de férias de ${intervalo} não foi aprovado.`
          : `As férias de ${intervalo} foram canceladas.`) +
      (decisao !== "APROVADA" && motivo?.trim() ? `\n\nMotivo: ${motivo.trim()}` : ""),
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${solicitacao.colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/aprovacoes`);
  revalidatePath(`/rh/${empresaId}/vencimentos`);
  return { ok: true };
}

/**
 * Lança férias que JÁ foram gozadas, direto como APROVADA.
 *
 * Existe porque a base nasceu sem histórico de gozo: a planilha do DP só trazia
 * o marco do período aquisitivo em aberto, não os períodos já tirados. Sem isso
 * o motor assume que ninguém nunca saiu de férias e acusa como vencido todo
 * mundo com mais de dois anos de casa.
 *
 * Não passa pelo fluxo de aprovação de propósito — é registro retroativo do RH,
 * não pedido. As demais regras (saldo, fracionamento, sobreposição) continuam
 * valendo, senão o lançamento de correção viraria porta para estourar o saldo.
 */
export async function registrarFeriasGozadas(
  empresaId: string,
  colaboradorId: string,
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);

  const ctx = await carregarContexto(empresaId, colaboradorId);
  if (!ctx) return { ok: false, error: "Colaborador não encontrado nesta empresa." };
  if (!ctx.colaborador.dataAdmissao) {
    return {
      ok: false,
      error: "Preencha a data de admissão na ficha antes de lançar férias já gozadas.",
    };
  }

  const periodoAquisitivoInicio = dataDoFormulario(formData.get("periodoAquisitivoInicio"));
  const dataInicio = dataDoFormulario(formData.get("dataInicio"));
  const dataFim = dataDoFormulario(formData.get("dataFim"));
  if (!periodoAquisitivoInicio) return { ok: false, error: "Selecione o período aquisitivo." };
  if (!dataInicio || !dataFim) return { ok: false, error: "Informe o início e o fim das férias." };

  const diasAbono = Number.parseInt(String(formData.get("diasAbono") ?? "0"), 10) || 0;
  const observacoes = String(formData.get("observacoes") ?? "").trim() || null;

  const resumo = calcularFerias(ctx.colaborador.dataAdmissao, ctx.solicitacoes, undefined, ctx.ausencias);
  const validacao = validarSolicitacaoFerias({
    resumo,
    periodoAquisitivoInicio,
    dataInicio,
    dataFim,
    diasAbono,
    fracoesExistentes: ctx.solicitacoes.filter(
      (s) => s.periodoAquisitivoInicio.getTime() === periodoAquisitivoInicio.getTime(),
    ),
    // Férias que JÁ aconteceram: o dia de início (art. 134 §3º) não é
    // conferido — o registro tem de refletir o que houve.
    retroativo: true,
  });
  if (!validacao.ok) return { ok: false, error: validacao.error };

  const conflito = await prisma.solicitacaoFerias.findFirst({
    where: {
      colaboradorId,
      status: { in: ["APROVADA", "PENDENTE"] },
      dataInicio: { lte: dataFim },
      dataFim: { gte: dataInicio },
    },
    select: { dataInicio: true, dataFim: true },
  });
  if (conflito) {
    return {
      ok: false,
      error: `Já existe um período de ${formatarData(conflito.dataInicio)} a ${formatarData(conflito.dataFim)} que se sobrepõe a este.`,
    };
  }

  const agora = new Date();
  const solicitacao = await prisma.solicitacaoFerias.create({
    data: {
      empresaId,
      colaboradorId,
      periodoAquisitivoInicio,
      dataInicio,
      dataFim,
      dias: validacao.dias,
      diasAbono,
      decimoAntecipado: false,
      observacoes,
      status: "APROVADA",
      solicitadoPorId: usuario?.id ?? null,
      solicitadoPorNome: usuario?.name ?? null,
      decididoPorId: usuario?.id ?? null,
      decididoPorNome: usuario?.name ?? null,
      decididoEm: agora,
      motivoDecisao: "Registro retroativo de férias já gozadas.",
    },
  });

  await registrarAuditoria({
    empresaId,
    acao: "CRIAR",
    entidade: "SolicitacaoFerias",
    entidadeId: solicitacao.id,
    resumo: `Férias já gozadas de ${ctx.colaborador.nome} registradas pelo RH: ${formatarData(dataInicio)} a ${formatarData(dataFim)} (${validacao.dias} dias).`,
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/ferias`);
  return { ok: true };
}

/**
 * Concilia o saldo de férias de quem veio da importação sem histórico de gozo:
 * em vez do RH lançar período por período com data exata (que ele não tem),
 * informa só o saldo atual em dias e o sistema faz a conta reversa.
 *
 * Consome os períodos aquisitivos do MAIS ANTIGO para o MAIS NOVO até bater o
 * saldo informado — decisão de negócio (não é a única leitura possível: o
 * inverso, mais novo primeiro, é mais conservador para o passivo em dobro do
 * art. 137, mas o RH optou por esta por ser mais fiel ao padrão real de uso
 * aqui). Cada período consumido vira uma SolicitacaoFerias APROVADA, com
 * `dataInicio`/`dataFim` sintéticas (dentro do próprio período, só para o
 * intervalo bater com `dias`) — a observação deixa claro que a data de gozo
 * real é desconhecida, só o saldo resultante é fato.
 *
 * Só aceita colaborador SEM nenhuma solicitação ainda: é exatamente o estado
 * de quem caiu em `semHistoricoDeFerias`. Com histórico já lançado, o RH usa
 * "Lançar férias já gozadas" período a período — misturar os dois métodos no
 * mesmo colaborador é caminho para contar dia duas vezes.
 */
export async function conciliarSaldoFerias(
  empresaId: string,
  colaboradorId: string,
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);

  const ctx = await carregarContexto(empresaId, colaboradorId);
  if (!ctx) return { ok: false, error: "Colaborador não encontrado nesta empresa." };
  if (!ctx.colaborador.dataAdmissao) {
    return {
      ok: false,
      error: "Preencha a data de admissão na ficha antes de conciliar o saldo de férias.",
    };
  }
  if (ctx.solicitacoes.length > 0) {
    return {
      ok: false,
      error:
        "Este colaborador já tem férias lançadas. Para ajustar um período específico, use \"Lançar férias já gozadas\" — conciliar saldo é só para quem ainda não tem nenhum registro.",
    };
  }

  const diasAtuais = Number.parseInt(String(formData.get("diasAtuais") ?? ""), 10);
  if (!Number.isFinite(diasAtuais) || diasAtuais < 0) {
    return { ok: false, error: "Informe o saldo atual em dias (número inteiro, 0 ou mais)." };
  }

  // Direito de cada período já considerando faltas (art. 130) e afastamento
  // (art. 133) — 26/11/2026. Período sem direito não acumula nem é consumido.
  const resumo = calcularFerias(ctx.colaborador.dataAdmissao, [], undefined, ctx.ausencias);
  const adquiridos = resumo.periodos.filter((p) => p.status !== "EM_CURSO" && p.direito > 0);
  const totalAcumulado = adquiridos.reduce((total, p) => total + p.direito, 0);

  if (adquiridos.length === 0) {
    return {
      ok: false,
      error: "Esta pessoa ainda não completou 12 meses de casa — não há período aquisitivo fechado para conciliar.",
    };
  }
  if (diasAtuais > totalAcumulado) {
    return {
      ok: false,
      error: `O saldo informado (${diasAtuais} dias) é maior que o total acumulado desde a admissão: ${totalAcumulado} dias em ${adquiridos.length} período(s) completo(s).`,
    };
  }

  let aUsar = totalAcumulado - diasAtuais;
  // aUsar === 0 quando o saldo informado bate com o total acumulado: o loop
  // abaixo não cria nenhuma férias (é exatamente o que o sistema já assumia).
  // Desde a v1.233.0 o "histórico conferido" fica gravado na ficha de qualquer
  // jeito — antes, com saldo cheio, nada mudava e a pessoa continuava em "Sem
  // histórico" para sempre.
  const observacoes = String(formData.get("observacoes") ?? "").trim();
  const agora = new Date();
  const registros: { periodoAquisitivoInicio: Date; dataInicio: Date; dataFim: Date; dias: number }[] = [];

  for (const periodo of adquiridos) {
    if (aUsar <= 0) break;
    const consumido = Math.min(periodo.direito, aUsar);
    registros.push({
      periodoAquisitivoInicio: periodo.inicio,
      dataInicio: periodo.inicio,
      dataFim: somarDiasUTC(periodo.inicio, consumido - 1),
      dias: consumido,
    });
    aUsar -= consumido;
  }

  const notaBase =
    `Conciliação de saldo: RH informou ${diasAtuais} dia(s) de saldo atual em ${formatarData(agora)}, ` +
    `de um total de ${totalAcumulado} dia(s) acumulados desde a admissão. Data de gozo é estimada — ` +
    "não há registro de quando a pessoa efetivamente saiu de férias, só o saldo resultante." +
    (observacoes ? ` Nota do RH: ${observacoes}` : "");

  await prisma.$transaction([
    prisma.colaborador.update({
      where: { id: colaboradorId },
      data: {
        feriasConferidasEm: agora,
        feriasConferidasPorNome: usuario?.name ?? null,
        feriasSaldoConferido: diasAtuais,
      },
    }),
    ...registros.map((r) =>
      prisma.solicitacaoFerias.create({
        data: {
          empresaId,
          colaboradorId,
          periodoAquisitivoInicio: r.periodoAquisitivoInicio,
          dataInicio: r.dataInicio,
          dataFim: r.dataFim,
          dias: r.dias,
          diasAbono: 0,
          decimoAntecipado: false,
          status: "APROVADA",
          observacoes: notaBase,
          solicitadoPorId: usuario?.id ?? null,
          solicitadoPorNome: usuario?.name ?? null,
          decididoPorId: usuario?.id ?? null,
          decididoPorNome: usuario?.name ?? null,
          decididoEm: agora,
          motivoDecisao: "Conciliação de saldo informado pelo RH (dados legados sem histórico de gozo).",
        },
      }),
    ),
  ]);

  await registrarAuditoria({
    empresaId,
    acao: "CRIAR",
    entidade: "Colaborador",
    entidadeId: colaboradorId,
    resumo:
      `Saldo de férias de ${ctx.colaborador.nome} conciliado pelo RH: informado ${diasAtuais} de ${totalAcumulado} ` +
      `dias acumulados — ${totalAcumulado - diasAtuais} dia(s) marcados como já gozados em ${registros.length} período(s), do mais antigo para o mais novo.`,
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/ferias`);
  return { ok: true };
}

export async function excluirSolicitacaoFerias(empresaId: string, id: string): Promise<ActionResult> {
  await requireEmpresaAccess(empresaId);

  const solicitacao = await prisma.solicitacaoFerias.findFirst({
    where: { id, empresaId },
    select: {
      id: true,
      status: true,
      colaboradorId: true,
      dataInicio: true,
      dataFim: true,
      colaborador: { select: { nome: true } },
    },
  });
  if (!solicitacao) return { ok: false, error: "Solicitação não encontrada nesta empresa." };
  if (solicitacao.status === "APROVADA") {
    return {
      ok: false,
      error: "Férias já aprovadas não são excluídas — cancele para manter o histórico.",
    };
  }

  await prisma.solicitacaoFerias.delete({ where: { id } });
  await registrarAuditoria({
    empresaId,
    acao: "EXCLUIR",
    entidade: "SolicitacaoFerias",
    entidadeId: id,
    resumo: `Solicitação de férias de ${solicitacao.colaborador.nome} (${formatarData(solicitacao.dataInicio)} a ${formatarData(solicitacao.dataFim)}) excluída.`,
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${solicitacao.colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/aprovacoes`);
  return { ok: true };
}

/**
 * Registra (ou desfaz) que a dobra de um gozo fora do prazo já foi paga
 * (v1.232.0). Gozo que começa depois do fim do concessivo é pago em dobro (CLT
 * art. 137) e, sem esta marcação, o colaborador ficava para sempre em "Risco de
 * dobra" e em "Férias vencidas" — gozo passado não muda de data. Com ela o gozo
 * volta a cobrir o período; o atraso continua visível na ficha.
 *
 * Só vale para férias APROVADAS que de fato caem fora do prazo do período a que
 * estão ligadas: marcar "dobra paga" em gozo dentro do prazo não tem sentido e
 * esconderia um vínculo de período errado.
 */
export async function registrarDobraPaga(
  empresaId: string,
  id: string,
  paga: boolean,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);

  const solicitacao = await prisma.solicitacaoFerias.findFirst({
    where: { id, empresaId },
    select: {
      id: true,
      status: true,
      colaboradorId: true,
      periodoAquisitivoInicio: true,
      dataInicio: true,
      dataFim: true,
      dias: true,
      diasAbono: true,
      dobraPagaEm: true,
      colaborador: { select: { nome: true, dataAdmissao: true } },
    },
  });
  if (!solicitacao) return { ok: false, error: "Solicitação não encontrada nesta empresa." };
  if (solicitacao.status !== "APROVADA") {
    return { ok: false, error: "Só férias aprovadas podem ter a dobra registrada." };
  }

  if (paga) {
    if (solicitacao.dobraPagaEm) return { ok: true };
    if (!solicitacao.colaborador.dataAdmissao) {
      return { ok: false, error: "Preencha a data de admissão na ficha do colaborador." };
    }
    // Com as ausências: um afastamento do art. 133 desloca os períodos, e o
    // limite tem de ser o mesmo que a tela mostra.
    const ausencias = await prisma.ausencia.findMany({
      where: { colaboradorId: solicitacao.colaboradorId, ...WHERE_AUSENCIAS_PARA_FERIAS },
      select: SELECT_AUSENCIAS_PARA_FERIAS,
    });
    const { periodos } = calcularFerias(solicitacao.colaborador.dataAdmissao, [], undefined, ausencias);
    const periodo = periodos.find(
      (p) => p.inicio.getTime() === solicitacao.periodoAquisitivoInicio.getTime(),
    );
    if (!periodo || diasForaDoPrazo(solicitacao, periodo.limiteConcessivo) === 0) {
      return {
        ok: false,
        error:
          "Estas férias estão dentro do prazo do período a que estão ligadas — não há dobra a registrar. Se o alerta continua, confira se o período aquisitivo escolhido é o certo.",
      };
    }
  } else if (!solicitacao.dobraPagaEm) {
    return { ok: true };
  }

  await prisma.solicitacaoFerias.update({
    where: { id },
    data: paga
      ? { dobraPagaEm: new Date(), dobraPagaPorNome: usuario?.name ?? null }
      : { dobraPagaEm: null, dobraPagaPorNome: null },
  });

  await registrarAuditoria({
    empresaId,
    acao: "ATUALIZAR",
    entidade: "SolicitacaoFerias",
    entidadeId: id,
    resumo: `Férias de ${solicitacao.colaborador.nome} (${formatarData(solicitacao.dataInicio)} a ${formatarData(solicitacao.dataFim)}) — ${paga ? "dobra registrada como paga" : "registro de dobra paga desfeito"}.`,
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${solicitacao.colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/ferias`);
  revalidatePath(`/rh/${empresaId}`);
  return { ok: true };
}

/** O período aquisitivo FECHADO que começa em `inicioTexto` (AAAA-MM-DD). */
async function periodoFechado(empresaId: string, colaboradorId: string, inicioTexto: string) {
  const inicio = dataDoFormulario(inicioTexto);
  const ctx = await carregarContexto(empresaId, colaboradorId);
  if (!inicio || !ctx?.colaborador.dataAdmissao) return null;
  const { periodos } = calcularFerias(ctx.colaborador.dataAdmissao, ctx.solicitacoes, undefined, ctx.ausencias);
  const periodo = periodos.find((p) => p.inicio.getTime() === inicio.getTime());
  return periodo ? { nome: ctx.colaborador.nome, periodo } : null;
}

function revalidarFerias(empresaId: string, colaboradorId: string) {
  revalidatePath(`/rh/${empresaId}/colaboradores/${colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/ferias`);
  revalidatePath(`/rh/${empresaId}/dashboard-geral`);
  revalidatePath(`/rh/${empresaId}`);
}

/**
 * "Ciente" do Quadro de avisos (v1.233.0): tira o período do cartão do
 * Dashboard. Não é baixa de pendência — quando o período entra numa faixa, ele
 * volta sozinho (`noDashboard`, lib/ferias-faixas.ts), marcado ou não.
 */
export async function marcarCienteFerias(
  empresaId: string,
  colaboradorId: string,
  periodoInicio: string,
  ciente: boolean,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);
  const alvo = await periodoFechado(empresaId, colaboradorId, periodoInicio);
  if (!alvo) return { ok: false, error: "Período aquisitivo não encontrado para este colaborador." };

  const chave = {
    colaboradorId_periodoAquisitivoInicio: { colaboradorId, periodoAquisitivoInicio: alvo.periodo.inicio },
  };
  if (ciente) {
    await prisma.cienciaFerias.upsert({
      where: chave,
      create: {
        empresaId,
        colaboradorId,
        periodoAquisitivoInicio: alvo.periodo.inicio,
        marcadaPorNome: usuario?.name ?? null,
      },
      update: { marcadaPorNome: usuario?.name ?? null, marcadaEm: new Date() },
    });
  } else {
    await prisma.cienciaFerias.deleteMany({
      where: { colaboradorId, periodoAquisitivoInicio: alvo.periodo.inicio },
    });
  }

  await registrarAuditoria({
    empresaId,
    acao: "ATUALIZAR",
    entidade: "CienciaFerias",
    entidadeId: colaboradorId,
    resumo: `Quadro de avisos de férias: ${alvo.nome}, período ${formatarData(alvo.periodo.inicio)} a ${formatarData(alvo.periodo.fim)} — ${ciente ? "RH ciente" : "ciente desfeito"}.`,
  });
  revalidarFerias(empresaId, colaboradorId);
  return { ok: true };
}

/**
 * Coloca um período "Em análise" — ou marca nova data, se já estiver (v1.233.0).
 *
 * Para o período que depende de definição de fora (jurídico, contabilidade). Sai
 * das pendências até a data de revisão; saldo, prazos e férias lançadas não
 * mudam. Ninguém é avisado: o motivo é do RH.
 */
export async function colocarFeriasEmAnalise(
  empresaId: string,
  colaboradorId: string,
  periodoInicio: string,
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);

  const motivo = String(formData.get("motivo") ?? "").trim().slice(0, 1000);
  if (motivo.length < 5) return { ok: false, error: "Escreva o motivo da análise (mínimo 5 caracteres)." };
  const revisarEm = dataDoFormulario(formData.get("revisarEm"));
  if (!revisarEm) return { ok: false, error: "Informe a data de revisão." };
  if (revisarEm <= hojeUTC()) return { ok: false, error: "A data de revisão precisa ser depois de hoje." };

  const alvo = await periodoFechado(empresaId, colaboradorId, periodoInicio);
  if (!alvo) return { ok: false, error: "Período aquisitivo não encontrado para este colaborador." };
  if (alvo.periodo.status === "EM_CURSO" || alvo.periodo.saldo === 0) {
    return { ok: false, error: "Só um período completo e com saldo pode ficar em análise." };
  }

  const aberta = await prisma.analiseFerias.findFirst({
    where: { colaboradorId, periodoAquisitivoInicio: alvo.periodo.inicio, encerradaEm: null },
    select: { id: true, revisarEm: true, motivo: true },
  });
  if (aberta) {
    await prisma.analiseFerias.update({ where: { id: aberta.id }, data: { motivo, revisarEm } });
  } else {
    await prisma.analiseFerias.create({
      data: {
        empresaId,
        colaboradorId,
        periodoAquisitivoInicio: alvo.periodo.inicio,
        motivo,
        revisarEm,
        criadaPorId: usuario?.id ?? null,
        criadaPorNome: usuario?.name ?? null,
      },
    });
  }

  const periodo = `período ${formatarData(alvo.periodo.inicio)} a ${formatarData(alvo.periodo.fim)}`;
  await registrarAuditoria({
    empresaId,
    acao: aberta ? "ATUALIZAR" : "CRIAR",
    entidade: "AnaliseFerias",
    entidadeId: colaboradorId,
    resumo: aberta
      ? `Análise das férias de ${alvo.nome} (${periodo}) prorrogada de ${formatarData(aberta.revisarEm)} para ${formatarData(revisarEm)}.`
      : `Férias de ${alvo.nome} (${periodo}) colocadas em análise até ${formatarData(revisarEm)}.`,
    detalhes: { motivo, ...(aberta && aberta.motivo !== motivo ? { motivoAnterior: aberta.motivo } : {}) },
  });
  revalidarFerias(empresaId, colaboradorId);
  return { ok: true };
}

/** Encerra a análise: o período volta à situação normal na mesma hora. */
export async function encerrarAnaliseFerias(empresaId: string, analiseId: string): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);
  const analise = await prisma.analiseFerias.findFirst({
    where: { id: analiseId, empresaId, encerradaEm: null },
    select: {
      id: true,
      colaboradorId: true,
      periodoAquisitivoInicio: true,
      motivo: true,
      colaborador: { select: { nome: true } },
    },
  });
  if (!analise) return { ok: false, error: "Esta análise não existe ou já foi encerrada." };

  await prisma.analiseFerias.update({
    where: { id: analise.id },
    data: { encerradaEm: new Date(), encerradaPorNome: usuario?.name ?? null },
  });
  await registrarAuditoria({
    empresaId,
    acao: "ATUALIZAR",
    entidade: "AnaliseFerias",
    entidadeId: analise.colaboradorId,
    resumo: `Análise das férias de ${analise.colaborador.nome} (período iniciado em ${formatarData(analise.periodoAquisitivoInicio)}) encerrada.`,
    detalhes: { motivo: analise.motivo },
  });
  revalidarFerias(empresaId, analise.colaboradorId);
  return { ok: true };
}
