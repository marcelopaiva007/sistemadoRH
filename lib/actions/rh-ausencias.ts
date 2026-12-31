"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireEmpresaAccess } from "@/lib/rh-auth-guard";
import { registrarAuditoria } from "@/lib/audit";
import { dataDoFormulario, formatarData } from "@/lib/datas";
import { lerAnexo } from "@/lib/anexos";
import { contarDiasCorridos } from "@/lib/ferias";
import { TIPOS_AUSENCIA, tipoAusenciaLabel } from "@/lib/constants-dp";
import { duracoesSeChocam, lerDuracao, rotuloDuracao } from "@/lib/abono-periodo";
import { avisarDecisao } from "@/lib/avisos-decisao";
import type { ActionResult } from "@/lib/constants";

const TIPOS_VALIDOS = new Set<string>(TIPOS_AUSENCIA.map((t) => t.value));

/** Outra ausência que cobre o mesmo pedaço de dia. Manhã e tarde convivem. */
async function ausenciaQueSeChoca(p: {
  colaboradorId: string;
  dataInicio: Date;
  dataFim: Date;
  duracao: Parameters<typeof duracoesSeChocam>[0];
  menos?: string;
}) {
  const noPeriodo = await prisma.ausencia.findMany({
    where: {
      colaboradorId: p.colaboradorId,
      status: { in: ["PENDENTE", "APROVADA"] },
      dataInicio: { lte: p.dataFim },
      dataFim: { gte: p.dataInicio },
      ...(p.menos ? { id: { not: p.menos } } : {}),
    },
    select: { dataInicio: true, dataFim: true, periodo: true, horaInicio: true, horaFim: true },
  });
  const outra = noPeriodo.find((a) => duracoesSeChocam(a, p.duracao));
  return outra
    ? `Já há uma ausência registrada de ${formatarData(outra.dataInicio)} a ${formatarData(outra.dataFim)} que se sobrepõe a esta.`
    : null;
}

export async function registrarAusencia(
  empresaId: string,
  colaboradorId: string,
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);

  const colaborador = await prisma.colaborador.findFirst({
    where: { id: colaboradorId, empresaId },
    select: { id: true, nome: true },
  });
  if (!colaborador) return { ok: false, error: "Colaborador não encontrado nesta empresa." };

  const tipo = String(formData.get("tipo") ?? "").trim();
  if (!TIPOS_VALIDOS.has(tipo)) return { ok: false, error: "Selecione o tipo da ausência." };

  const dataInicio = dataDoFormulario(formData.get("dataInicio"));
  const dataFim = dataDoFormulario(formData.get("dataFim"));
  if (!dataInicio || !dataFim) return { ok: false, error: "Informe o período da ausência." };
  if (dataFim < dataInicio) {
    return { ok: false, error: "A data de término não pode ser anterior à de início." };
  }

  const corridos = contarDiasCorridos(dataInicio, dataFim);
  const lida = lerDuracao(
    { periodo: formData.get("periodo"), horaInicio: formData.get("horaInicio"), horaFim: formData.get("horaFim") },
    corridos === 1,
  );
  if (!lida.ok) return lida;
  // Parcial grava 0 dia: não é falta de dia para folha, férias nem absenteísmo.
  const dias = lida.duracao.periodo ? 0 : corridos;
  if (dias > 365) return { ok: false, error: "Período muito longo — confira as datas." };

  const anexoLido = await lerAnexo(formData);
  if (!anexoLido.ok) return { ok: false, error: anexoLido.error };
  const anexo = anexoLido.anexo;

  const choque = await ausenciaQueSeChoca({ colaboradorId, dataInicio, dataFim, duracao: lida.duracao });
  if (choque) return { ok: false, error: choque };

  // O atestado vai numa linha própria antes da ausência (numa transação, para
  // não sobrar arquivo órfão se a segunda inserção falhar).
  const ausencia = await prisma.$transaction(async (tx) => {
    const arquivo = anexo
      ? await tx.arquivo.create({
          data: {
            empresaId,
            nome: anexo.nome,
            mimeType: anexo.mimeType,
            tamanhoBytes: anexo.bytes.byteLength,
            conteudo: anexo.bytes,
            criadoPorId: usuario?.id ?? null,
            criadoPorNome: usuario?.name ?? null,
          },
          select: { id: true },
        })
      : null;

    return tx.ausencia.create({
      data: {
        empresaId,
        colaboradorId,
        tipo,
        dataInicio,
        dataFim,
        dias,
        ...lida.duracao,
        abonada: formData.get("abonada") === "true",
        cid: String(formData.get("cid") ?? "").trim() || null,
        profissional: String(formData.get("profissional") ?? "").trim() || null,
        registroProfissional: String(formData.get("registroProfissional") ?? "").trim() || null,
        observacoes: String(formData.get("observacoes") ?? "").trim() || null,
        arquivoId: arquivo?.id ?? null,
        registradoPorId: usuario?.id ?? null,
        registradoPorNome: usuario?.name ?? null,
      },
    });
  });

  await registrarAuditoria({
    empresaId,
    acao: "CRIAR",
    entidade: "Ausencia",
    entidadeId: ausencia.id,
    resumo: `${tipoAusenciaLabel(tipo)} de ${colaborador.nome}: ${formatarData(dataInicio)} a ${formatarData(dataFim)} (${rotuloDuracao(lida.duracao, dias)}).`,
    // CID é dado de saúde: a trilha registra que houve anexo/atestado, nunca o
    // diagnóstico em si.
    detalhes: { tipo, dias, anexo: anexo?.nome ?? null },
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/aprovacoes`);
  return { ok: true };
}

export async function decidirAusencia(
  empresaId: string,
  id: string,
  decisao: "APROVADA" | "REPROVADA",
  motivo?: string,
  /** "Não avisar o colaborador" desta decisão. */
  naoAvisar?: boolean,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);

  const ausencia = await prisma.ausencia.findFirst({
    where: { id, empresaId },
    select: {
      id: true,
      status: true,
      tipo: true,
      colaboradorId: true,
      dataInicio: true,
      dataFim: true,
      dias: true,
      periodo: true,
      horaInicio: true,
      horaFim: true,
      colaborador: { select: { nome: true } },
    },
  });
  if (!ausencia) return { ok: false, error: "Ausência não encontrada nesta empresa." };
  if (ausencia.status !== "PENDENTE") return { ok: false, error: "Esta ausência já foi decidida." };

  await prisma.ausencia.update({
    where: { id },
    data: {
      status: decisao,
      decididoPorId: usuario?.id ?? null,
      decididoPorNome: usuario?.name ?? null,
      decididoEm: new Date(),
      motivoDecisao: motivo?.trim() || null,
    },
  });

  await registrarAuditoria({
    empresaId,
    acao: decisao === "APROVADA" ? "APROVAR" : "REPROVAR",
    entidade: "Ausencia",
    entidadeId: id,
    resumo: `${tipoAusenciaLabel(ausencia.tipo)} de ${ausencia.colaborador.nome} (${formatarData(ausencia.dataInicio)} a ${formatarData(ausencia.dataFim)}, ${rotuloDuracao(ausencia, ausencia.dias)}) — ${decisao.toLowerCase()}.`,
    detalhes: motivo ? { motivo } : undefined,
  });

  const quando =
    ausencia.dataInicio.getTime() === ausencia.dataFim.getTime()
      ? `de ${formatarData(ausencia.dataInicio)}${ausencia.periodo ? `, ${rotuloDuracao(ausencia)}` : ""}`
      : `de ${formatarData(ausencia.dataInicio)} a ${formatarData(ausencia.dataFim)}`;
  await avisarDecisao({
    tipo: "ausencias",
    colaboradorId: ausencia.colaboradorId,
    naoAvisar,
    texto:
      `O RH ${decisao === "APROVADA" ? "aceitou" : "não aceitou"} a sua ausência ${quando} (${tipoAusenciaLabel(ausencia.tipo)}).` +
      (decisao === "REPROVADA" && motivo?.trim() ? `\n\nMotivo: ${motivo.trim()}` : ""),
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${ausencia.colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/aprovacoes`);
  return { ok: true };
}

/**
 * Corrige datas e duração de uma ausência ainda PENDENTE — a que veio da Caixa
 * de documentos chega como dia inteiro mesmo quando o atestado é de algumas
 * horas. Depois de decidida não muda: aí é reprovar ou excluir e lançar outra.
 */
export async function ajustarDuracaoAusencia(
  empresaId: string,
  id: string,
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  await requireEmpresaAccess(empresaId);

  const ausencia = await prisma.ausencia.findFirst({
    where: { id, empresaId },
    include: { colaborador: { select: { nome: true } } },
  });
  if (!ausencia) return { ok: false, error: "Ausência não encontrada nesta empresa." };
  if (ausencia.status !== "PENDENTE") return { ok: false, error: "Esta ausência já foi decidida." };

  const dataInicio = dataDoFormulario(formData.get("dataInicio"));
  const dataFim = dataDoFormulario(formData.get("dataFim"));
  if (!dataInicio || !dataFim) return { ok: false, error: "Informe o período da ausência." };
  if (dataFim < dataInicio) return { ok: false, error: "A data de término não pode ser anterior à de início." };
  const corridos = contarDiasCorridos(dataInicio, dataFim);
  if (corridos > 365) return { ok: false, error: "Período muito longo — confira as datas." };
  const lida = lerDuracao(
    { periodo: formData.get("periodo"), horaInicio: formData.get("horaInicio"), horaFim: formData.get("horaFim") },
    corridos === 1,
  );
  if (!lida.ok) return lida;

  const choque = await ausenciaQueSeChoca({
    colaboradorId: ausencia.colaboradorId,
    dataInicio,
    dataFim,
    duracao: lida.duracao,
    menos: id,
  });
  if (choque) return { ok: false, error: choque };

  const dias = lida.duracao.periodo ? 0 : corridos;
  // `status` no WHERE: se alguém decidiu enquanto a janela estava aberta, a
  // decisão vale e a edição não passa por cima.
  const { count } = await prisma.ausencia.updateMany({
    where: { id, empresaId, status: "PENDENTE" },
    data: { dataInicio, dataFim, dias, ...lida.duracao },
  });
  if (count === 0) return { ok: false, error: "Alguém decidiu esta ausência antes de você. Recarregue a tela." };

  const descrever = (de: Date, ate: Date, texto: string) => `${formatarData(de)} a ${formatarData(ate)}, ${texto}`;
  const antes = descrever(ausencia.dataInicio, ausencia.dataFim, rotuloDuracao(ausencia, ausencia.dias));
  const depois = descrever(dataInicio, dataFim, rotuloDuracao(lida.duracao, dias));
  await registrarAuditoria({
    empresaId,
    acao: "ATUALIZAR",
    entidade: "Ausencia",
    entidadeId: id,
    resumo: `${tipoAusenciaLabel(ausencia.tipo)} de ${ausencia.colaborador.nome} ajustada antes da decisão: era ${antes}; passou a ${depois}.`,
    detalhes: { antes, depois },
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${ausencia.colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/aprovacoes`);
  return { ok: true };
}

export async function excluirAusencia(empresaId: string, id: string): Promise<ActionResult> {
  await requireEmpresaAccess(empresaId);

  const ausencia = await prisma.ausencia.findFirst({
    where: { id, empresaId },
    select: {
      id: true,
      tipo: true,
      arquivoId: true,
      colaboradorId: true,
      dataInicio: true,
      colaborador: { select: { nome: true } },
    },
  });
  if (!ausencia) return { ok: false, error: "Ausência não encontrada nesta empresa." };

  // Mesmo cuidado do dossiê: o FK é SET NULL, então o atestado precisa ser
  // apagado junto para não ficar órfão no banco.
  await prisma.$transaction(async (tx) => {
    await tx.ausencia.delete({ where: { id } });
    if (ausencia.arquivoId) await tx.arquivo.delete({ where: { id: ausencia.arquivoId } });
  });

  await registrarAuditoria({
    empresaId,
    acao: "EXCLUIR",
    entidade: "Ausencia",
    entidadeId: id,
    resumo: `${tipoAusenciaLabel(ausencia.tipo)} de ${ausencia.colaborador.nome} em ${formatarData(ausencia.dataInicio)} excluída.`,
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${ausencia.colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/aprovacoes`);
  return { ok: true };
}
