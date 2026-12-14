"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { empresasVisiveis, requireEmpresaAccess } from "@/lib/rh-auth-guard";
import { registrarAuditoria } from "@/lib/audit";
import { dataDoFormulario, formatarData } from "@/lib/datas";
import { STATUS_PLANO_ACAO } from "@/lib/constants-rh";
import { whereUsuariosDoGrupoDaEmpresa } from "@/lib/grupo";
import { PAPEL_PORTAL } from "@/lib/delegacoes/acesso-colaborador";
import type { ActionResult } from "@/lib/constants";

const VALORES_STATUS = STATUS_PLANO_ACAO.map((s) => s.value);

const planoSchema = z.object({
  titulo: z.string().trim().min(3, "Descreva a ação"),
  descricao: z.string().trim().optional(),
  responsavelId: z.string().trim().optional(),
  setorId: z.string().trim().optional(),
  pesquisaId: z.string().trim().optional(),
  dimensaoCodigo: z.string().trim().optional(),
});

export async function criarPlanoAcao(empresaId: string, _prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);
  const raw = {
    titulo: formData.get("titulo"),
    descricao: formData.get("descricao") || undefined,
    responsavelId: formData.get("responsavelId") || undefined,
    setorId: formData.get("setorId") || undefined,
    pesquisaId: formData.get("pesquisaId") || undefined,
    dimensaoCodigo: formData.get("dimensaoCodigo") || undefined,
  };
  const parsed = planoSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };

  const prazo = dataDoFormulario(formData.get("prazo"));
  if (!prazo) return { ok: false, error: "Informe um prazo válido." };

  if (parsed.data.setorId) {
    const setor = await prisma.setor.findFirst({ where: { id: parsed.data.setorId, empresaId } });
    if (!setor) return { ok: false, error: "Setor não encontrado nesta empresa." };
  }
  if (parsed.data.pesquisaId) {
    const pesquisa = await prisma.pesquisa.findFirst({ where: { id: parsed.data.pesquisaId, empresaId } });
    if (!pesquisa) return { ok: false, error: "Pesquisa não encontrada nesta empresa." };
  }
  const responsavel = parsed.data.responsavelId ? await usuarioResponsavel(empresaId, parsed.data.responsavelId) : null;
  if (parsed.data.responsavelId && !responsavel) return { ok: false, error: "Responsável não encontrado entre os usuários ativos." };

  const plano = await prisma.planoAcao.create({
    data: {
      empresaId,
      titulo: parsed.data.titulo,
      descricao: parsed.data.descricao || null,
      responsavelId: responsavel?.id ?? null,
      responsavelNome: responsavel?.nome ?? null,
      setorId: parsed.data.setorId || null,
      pesquisaId: parsed.data.pesquisaId || null,
      dimensaoCodigo: parsed.data.dimensaoCodigo || null,
      prazo,
      criadoPorId: usuario?.id ?? null,
      criadoPorNome: usuario?.name ?? null,
    },
  });

  await registrarAuditoria({
    empresaId,
    acao: "CRIAR",
    entidade: "PlanoAcao",
    entidadeId: plano.id,
    resumo: `Plano de ação "${plano.titulo}" criado, prazo ${formatarData(prazo)}.`,
  });

  revalidatePath(`/rh/${empresaId}/planos-acao`);
  return { ok: true };
}

export async function atualizarStatusPlanoAcao(
  empresaId: string,
  id: string,
  status: string,
  motivo?: string,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);
  if (!VALORES_STATUS.includes(status as (typeof VALORES_STATUS)[number])) {
    return { ok: false, error: "Status inválido." };
  }

  // A tela lista os planos de TODO o escopo do usuário (não só do CNPJ da
  // rota) — os do relatório gerencial, por exemplo, ficam num CNPJ só do
  // grupo. Por isso o plano vale se for de qualquer CNPJ que o usuário
  // enxerga; fora disso, "não encontrado".
  const plano = await planoVisivel(usuario, id);
  if (!plano) return { ok: false, error: "Plano de ação não encontrado." };

  await prisma.planoAcao.update({
    where: { id },
    data: {
      status,
      concluidoEm: status === "CONCLUIDO" ? new Date() : null,
      motivoDecisao: status === "CANCELADO" ? motivo?.trim().slice(0, 200) || null : null,
    },
  });

  await registrarAuditoria({
    empresaId: plano.empresaId,
    acao: "ATUALIZAR",
    entidade: "PlanoAcao",
    entidadeId: id,
    resumo: `Plano de ação "${plano.titulo}" marcado como ${status}.`,
  });

  revalidatePath(`/rh/${empresaId}/planos-acao`);
  return { ok: true };
}

async function planoVisivel(usuario: Awaited<ReturnType<typeof requireEmpresaAccess>>, id: string) {
  const visiveis = await empresasVisiveis(usuario);
  return prisma.planoAcao.findFirst({
    where: { id, empresaId: { in: visiveis } },
    select: { titulo: true, empresaId: true, status: true, responsavelId: true, responsavelNome: true },
  });
}

/**
 * Responsável é USUÁRIO do sistema (v1.224.0, pedido do CEO em 13/12/2026:
 * "relaciona aos usuários que tem no sistema"). Até aqui era texto livre, e o
 * placar do relatório mensal contava "Diretoria" e "RH" como se fossem gente.
 * Mesma lista do dono na Central de Sinais: ativo, do GRUPO dono do CNPJ do
 * plano, sem conta de portal do colaborador.
 */
async function usuarioResponsavel(empresaId: string, userId: string) {
  return prisma.user.findFirst({
    where: { id: userId, ativo: true, role: { not: PAPEL_PORTAL }, ...whereUsuariosDoGrupoDaEmpresa(empresaId) },
    select: { id: true, nome: true },
  });
}

/**
 * Troca (ou tira) a pessoa responsável. Ação encerrada não muda de dono: o
 * placar do relatório já contou a entrega para quem estava lá.
 */
export async function definirResponsavelPlanoAcao(empresaId: string, id: string, userId: string | null): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);
  const plano = await planoVisivel(usuario, id);
  if (!plano) return { ok: false, error: "Plano de ação não encontrado." };
  if (plano.status === "CONCLUIDO" || plano.status === "CANCELADO") {
    return { ok: false, error: "A ação já foi encerrada — o responsável não muda mais." };
  }
  if ((userId ?? null) === (plano.responsavelId ?? null)) return { ok: true };

  const responsavel = userId ? await usuarioResponsavel(plano.empresaId, userId) : null;
  if (userId && !responsavel) return { ok: false, error: "Responsável não encontrado entre os usuários ativos." };

  await prisma.planoAcao.update({
    where: { id },
    data: { responsavelId: responsavel?.id ?? null, responsavelNome: responsavel?.nome ?? null },
  });
  await registrarAuditoria({
    empresaId: plano.empresaId,
    acao: "ATUALIZAR",
    entidade: "PlanoAcao",
    entidadeId: id,
    resumo: `Plano de ação "${plano.titulo}": responsável ${plano.responsavelNome ?? "nenhum"} → ${responsavel?.nome ?? "sem pessoa definida"}.`,
  });
  revalidatePath(`/rh/${empresaId}/planos-acao`);
  return { ok: true };
}

/**
 * Motivo do atraso (v1.222.0): o responsável explica por que a ação passou do
 * prazo — o relatório gerencial mostra o motivo ao lado do atraso na cobrança
 * do mês seguinte. Só para ação aberta; concluir ou cancelar não apaga o que
 * foi escrito.
 */
export async function informarMotivoAtraso(empresaId: string, id: string, motivo: string): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);
  const texto = motivo.trim().slice(0, 500);
  if (texto.length < 5) return { ok: false, error: "Escreva o motivo do atraso." };

  const plano = await planoVisivel(usuario, id);
  if (!plano) return { ok: false, error: "Plano de ação não encontrado." };
  if (plano.status === "CONCLUIDO" || plano.status === "CANCELADO") {
    return { ok: false, error: "A ação já foi encerrada." };
  }

  await prisma.planoAcao.update({
    where: { id },
    data: { motivoAtraso: texto, motivoAtrasoEm: new Date(), motivoAtrasoPor: usuario.name ?? null },
  });
  await registrarAuditoria({
    empresaId: plano.empresaId,
    acao: "ATUALIZAR",
    entidade: "PlanoAcao",
    entidadeId: id,
    resumo: `Motivo do atraso informado no plano "${plano.titulo}".`,
  });
  revalidatePath(`/rh/${empresaId}/planos-acao`);
  return { ok: true };
}
