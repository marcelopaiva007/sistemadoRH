"use server";

// Regularização em lote dos desligamentos antigos (v1.223.0) — prévia e
// confirmação. Só ADMIN e DIRETORIA sem restrição de marca (a mesma régua de
// quem configura a área Desligamentos): é uma correção em massa do histórico.
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { empresasVisiveis, requireEmpresaAccess } from "@/lib/rh-auth-guard";
import { direcaoRestrita } from "@/lib/grupo";
import { registrarAuditoria } from "@/lib/audit";
import { formatarData } from "@/lib/datas";
import { aplicarRegularizacao, carregarPlanoDeRegularizacao } from "@/lib/desligamentos/regularizacao-banco";
import type { PlanoDeRegularizacao } from "@/lib/desligamentos/regularizacao";

export type LinhaDaPrevia = { nome: string; data: string; causa: string | null; setor: string | null; setorSemDeducao: boolean };
export type PreviaDaRegularizacao =
  | { ok: true; total: number; causaPeloMotivo: number; causaSemRegistro: number; setorDeduzido: number; setorSemDeducao: number; linhas: LinhaDaPrevia[] }
  | { ok: false; error: string };

async function escopoDeQuemPode(empresaId: string) {
  const usuario = await requireEmpresaAccess(empresaId);
  if ((usuario.role !== "ADMIN" && usuario.role !== "DIRETORIA") || (await direcaoRestrita(usuario))) return null;
  return { usuario, escopo: await empresasVisiveis(usuario) };
}

function resumo(p: PlanoDeRegularizacao) {
  return {
    total: p.acoes.length,
    causaPeloMotivo: p.causaPeloMotivo,
    causaSemRegistro: p.causaSemRegistro,
    setorDeduzido: p.setorDeduzido,
    setorSemDeducao: p.setorSemDeducao,
  };
}

export async function previaRegularizacao(empresaId: string): Promise<PreviaDaRegularizacao> {
  const acesso = await escopoDeQuemPode(empresaId);
  if (!acesso) return { ok: false, error: "Só a diretoria pode regularizar o histórico." };
  const plano = await carregarPlanoDeRegularizacao(acesso.escopo);
  return {
    ok: true,
    ...resumo(plano),
    linhas: plano.acoes.map((a) => ({
      nome: a.nome,
      data: formatarData(a.dataDesligamento),
      causa: a.causaRotulo,
      setor: a.setorNovo?.nome ?? null,
      setorSemDeducao: a.setorSemDeducao,
    })),
  };
}

export async function confirmarRegularizacao(empresaId: string): Promise<PreviaDaRegularizacao> {
  const acesso = await escopoDeQuemPode(empresaId);
  if (!acesso) return { ok: false, error: "Só a diretoria pode regularizar o histórico." };
  const quem = acesso.usuario.name ?? "Diretoria";
  const plano = await prisma.$transaction((tx) => aplicarRegularizacao(acesso.escopo, quem, tx), { timeout: 60_000 });

  const porEmpresa = new Map<string, number>();
  for (const a of plano.acoes) porEmpresa.set(a.empresaId, (porEmpresa.get(a.empresaId) ?? 0) + 1);
  for (const [id, n] of porEmpresa) {
    await registrarAuditoria({
      empresaId: id,
      acao: "ATUALIZAR",
      entidade: "Colaborador",
      resumo: `Regularização dos desligamentos antigos (antes de 16/08/2026): ${n} ficha(s) completadas por ${quem}.`,
      detalhes: { fichas: plano.acoes.filter((a) => a.empresaId === id).map((a) => ({ id: a.id, descricao: a.descricao })) },
    });
  }
  revalidatePath(`/rh/${empresaId}/desligamentos`, "layout");
  return { ok: true, ...resumo(plano), linhas: [] };
}
