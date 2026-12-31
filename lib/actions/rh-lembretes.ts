"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth-guard";
import { registrarAuditoria } from "@/lib/audit";
import { ehChaveLembrete, LEMBRETES_CONFIGURAVEIS, type ChaveLembrete } from "@/lib/cron-horario";
import { podeConfigurarSistema } from "@/lib/segredos";
import { usuarioAlcancaEmpresa } from "@/lib/rh-auth-guard";
import { CANAL_DOS_LEMBRETES } from "@/lib/canal-lembretes";
import { CHAVES_CONFIG, TIPOS_AVISO_DECISAO } from "@/lib/configuracao-avisos";
import type { ActionResult } from "@/lib/constants";

/**
 * Horário dos crons de comunicação é configuração global do sistema, não por
 * empresa — mesmo raciocínio e mesmos dois papéis de
 * lib/actions/rh-segredos.ts: ADMIN e DIRETORIA, não RH_MANAGER/GESTOR_SETOR,
 * que são escopados a uma empresa.
 *
 * Desde 25/11/2026: o horário e o liga/desliga valem para os crons de TODOS os
 * grupos, então só ADMIN/DIRETORIA do grupo inteiro (`podeConfigurarSistema`;
 * a direção presa a marcas fica de fora), e a pessoa precisa alcançar o CNPJ
 * da rota — é nele que a trilha de auditoria é gravada. Antes bastava o papel,
 * e o `empresaId` vinha da chamada sem conferência nenhuma.
 */
async function exigirPapel(empresaId: string): Promise<
  { ok: true; user: { id: string; nome?: string | null } } | { ok: false; error: string }
> {
  const user = await requireUser();
  if (!(await podeConfigurarSistema(user))) {
    return {
      ok: false,
      error: "Só a administração ou a diretoria com acesso ao grupo inteiro pode alterar horário de lembrete.",
    };
  }
  if (!(await usuarioAlcancaEmpresa(user, empresaId))) {
    return { ok: false, error: "Sem acesso a esta empresa." };
  }
  return { ok: true, user };
}

const FORMATO_HORARIO = /^([01]?\d|2[0-3]):([0-5]\d)$/;

function normalizarHorario(valor: string): string | null {
  const v = valor.trim();
  if (!FORMATO_HORARIO.test(v)) return null;
  const [h, m] = v.split(":");
  return `${h.padStart(2, "0")}:${m}`;
}

export async function adicionarHorarioLembrete(
  empresaId: string,
  chave: string,
  horario: string,
): Promise<ActionResult> {
  const permissao = await exigirPapel(empresaId);
  if (!permissao.ok) return permissao;
  if (!ehChaveLembrete(chave)) return { ok: false, error: "Lembrete desconhecido." };

  const hhmm = normalizarHorario(horario);
  if (!hhmm) return { ok: false, error: "Horário inválido — use HH:mm, ex.: 09:30." };

  const existente = await prisma.configuracaoLembrete.findUnique({
    where: { chave_horario: { chave, horario: hhmm } },
  });
  if (existente) return { ok: false, error: `Já existe um horário ${hhmm} cadastrado para este lembrete.` };

  await prisma.configuracaoLembrete.create({
    data: { chave, horario: hhmm, atualizadoPor: permissao.user.nome ?? permissao.user.id },
  });

  await registrarAuditoria({
    empresaId,
    acao: "ATUALIZAR",
    entidade: "ConfiguracaoLembrete",
    entidadeId: chave,
    resumo: `Horário ${hhmm} adicionado a "${LEMBRETES_CONFIGURAVEIS[chave as ChaveLembrete].label}".`,
  });

  revalidatePath(`/rh/${empresaId}/lembretes`);
  return { ok: true };
}

export async function removerHorarioLembrete(empresaId: string, id: string): Promise<ActionResult> {
  const permissao = await exigirPapel(empresaId);
  if (!permissao.ok) return permissao;

  const existente = await prisma.configuracaoLembrete.findUnique({ where: { id } });
  if (!existente) return { ok: false, error: "Horário não encontrado." };

  await prisma.configuracaoLembrete.delete({ where: { id } });

  await registrarAuditoria({
    empresaId,
    acao: "ATUALIZAR",
    entidade: "ConfiguracaoLembrete",
    entidadeId: existente.chave,
    resumo: `Horário ${existente.horario} removido de "${
      ehChaveLembrete(existente.chave) ? LEMBRETES_CONFIGURAVEIS[existente.chave].label : existente.chave
    }".`,
  });

  revalidatePath(`/rh/${empresaId}/lembretes`);
  return { ok: true };
}

/**
 * Liga ou desliga o envio automático de um lembrete inteiro — o interruptor da
 * gestão, para quem não quer (nem precisa) pensar em horário.
 *
 * LIGAR: se nunca houve horário, cria o padrão do lembrete; se havia e estava
 * tudo pausado, reativa. DESLIGAR: pausa tudo, sem apagar — religar devolve o
 * horário que a gestão tinha escolhido, em vez de voltar ao padrão de fábrica.
 *
 * Existe separado de `adicionarHorarioLembrete` porque a pergunta é outra.
 * "Adicionar 09:30" é ajuste fino de quem já decidiu que o envio acontece;
 * "ligar" é a decisão em si, e para os lembretes de
 * LEMBRETES_QUE_NASCEM_DESLIGADOS é ela que autoriza o sistema a falar com
 * colaborador. Espremer as duas no mesmo botão faria a decisão parecer
 * configuração.
 */
export async function definirEnvioAutomatico(
  empresaId: string,
  chave: string,
  ligado: boolean,
): Promise<ActionResult> {
  const permissao = await exigirPapel(empresaId);
  if (!permissao.ok) return permissao;
  if (!ehChaveLembrete(chave)) return { ok: false, error: "Lembrete desconhecido." };

  const porQuem = permissao.user.nome ?? permissao.user.id;
  const existentes = await prisma.configuracaoLembrete.findMany({ where: { chave } });

  if (ligado) {
    if (existentes.length === 0) {
      const padrao = LEMBRETES_CONFIGURAVEIS[chave].padroes[0];
      await prisma.configuracaoLembrete.create({
        data: { chave, horario: padrao, ativo: true, atualizadoPor: porQuem },
      });
    } else {
      await prisma.configuracaoLembrete.updateMany({
        where: { chave },
        data: { ativo: true, atualizadoPor: porQuem },
      });
    }
  } else {
    await prisma.configuracaoLembrete.updateMany({
      where: { chave },
      data: { ativo: false, atualizadoPor: porQuem },
    });
  }

  await registrarAuditoria({
    empresaId,
    acao: "ATUALIZAR",
    entidade: "ConfiguracaoLembrete",
    entidadeId: chave,
    resumo: `Envio automático de "${LEMBRETES_CONFIGURAVEIS[chave].label}" ${ligado ? "LIGADO" : "DESLIGADO"}.`,
  });

  revalidatePath(`/rh/${empresaId}/lembretes`);
  return { ok: true };
}

export async function alternarHorarioLembrete(
  empresaId: string,
  id: string,
  ativo: boolean,
): Promise<ActionResult> {
  const permissao = await exigirPapel(empresaId);
  if (!permissao.ok) return permissao;

  const existente = await prisma.configuracaoLembrete.findUnique({ where: { id } });
  if (!existente) return { ok: false, error: "Horário não encontrado." };

  await prisma.configuracaoLembrete.update({
    where: { id },
    data: { ativo, atualizadoPor: permissao.user.nome ?? permissao.user.id },
  });

  await registrarAuditoria({
    empresaId,
    acao: "ATUALIZAR",
    entidade: "ConfiguracaoLembrete",
    entidadeId: existente.chave,
    resumo: `Horário ${existente.horario} de "${
      ehChaveLembrete(existente.chave) ? LEMBRETES_CONFIGURAVEIS[existente.chave].label : existente.chave
    }" ${ativo ? "reativado" : "pausado"}.`,
  });

  revalidatePath(`/rh/${empresaId}/lembretes`);
  return { ok: true };
}

/**
 * Liga/desliga a reserva por e-mail de um lembrete (OS 11/11/2026, item 3).
 * Só para os lembretes em que o e-mail é OPCIONAL (ver CANAL_DOS_LEMBRETES):
 * nos que só existem por e-mail, desligar o e-mail seria desligar o lembrete,
 * e isso é o interruptor de horários — não um segundo caminho escondido.
 */
export async function definirEmailDoLembrete(
  empresaId: string,
  chave: string,
  usarEmail: boolean,
): Promise<ActionResult> {
  const permissao = await exigirPapel(empresaId);
  if (!permissao.ok) return permissao;
  if (!ehChaveLembrete(chave)) return { ok: false, error: "Lembrete desconhecido." };
  if (!CANAL_DOS_LEMBRETES[chave].emailOpcional) {
    return { ok: false, error: "Este lembrete não tem escolha de canal." };
  }

  const quem = permissao.user.nome ?? permissao.user.id;
  await prisma.configuracaoCanalLembrete.upsert({
    where: { chave },
    create: { chave, usarEmail, atualizadoPor: quem },
    update: { usarEmail, atualizadoPor: quem },
  });

  await registrarAuditoria({
    empresaId,
    acao: "ATUALIZAR",
    entidade: "ConfiguracaoCanalLembrete",
    entidadeId: chave,
    resumo: `"${LEMBRETES_CONFIGURAVEIS[chave].label}": envio por e-mail ${usarEmail ? "ligado" : "desligado (só Telegram)"}.`,
  });

  revalidatePath(`/rh/${empresaId}/lembretes`);
  return { ok: true };
}

async function gravarConfiguracao(empresaId: string, chave: string, valor: string, quem: string, resumo: string) {
  await prisma.configuracaoAviso.upsert({
    where: { chave },
    create: { chave, valor, atualizadoPor: quem },
    update: { valor, atualizadoPor: quem },
  });
  await registrarAuditoria({ empresaId, acao: "ATUALIZAR", entidade: "ConfiguracaoAviso", entidadeId: chave, resumo });
  revalidatePath(`/rh/${empresaId}/lembretes`);
}

/** Liga/desliga o aviso ao colaborador de um tipo de decisão (v1.233.0). */
export async function definirAvisoDecisao(empresaId: string, tipo: string, ligado: boolean): Promise<ActionResult> {
  const permissao = await exigirPapel(empresaId);
  if (!permissao.ok) return permissao;
  const t = TIPOS_AVISO_DECISAO.find((x) => x.tipo === tipo);
  if (!t) return { ok: false, error: "Tipo de aviso desconhecido." };
  await gravarConfiguracao(
    empresaId,
    CHAVES_CONFIG.decisao(t.tipo),
    ligado ? "sim" : "nao",
    permissao.user.nome ?? permissao.user.id,
    `Aviso ao colaborador das decisões de ${t.label.toLowerCase()} ${ligado ? "LIGADO" : "DESLIGADO"}.`,
  );
  return { ok: true };
}

/** Dias das faixas de pendência de férias, contados até "Começar até". */
export async function definirFaixasFerias(
  empresaId: string,
  faixas: { planejar: number; programar: number; urgente: number },
): Promise<ActionResult> {
  const permissao = await exigirPapel(empresaId);
  if (!permissao.ok) return permissao;
  const { planejar, programar, urgente } = faixas;
  if (![planejar, programar, urgente].every((n) => Number.isInteger(n) && n >= 1 && n <= 300)) {
    return { ok: false, error: "Use números inteiros de 1 a 300 dias." };
  }
  if (!(planejar > programar && programar > urgente)) {
    return { ok: false, error: "Planejar precisa ser maior que Programar, e Programar maior que Urgente." };
  }
  await gravarConfiguracao(
    empresaId,
    CHAVES_CONFIG.faixas,
    `${planejar}/${programar}/${urgente}`,
    permissao.user.nome ?? permissao.user.id,
    `Faixas de pendência de férias: planejar ${planejar}, programar ${programar}, urgente ${urgente} dias.`,
  );
  return { ok: true };
}

/** Liga/desliga um dos dois avisos de férias ao RH. */
export async function definirAvisoFeriasRH(
  empresaId: string,
  qual: "fechamento" | "resumoMensal",
  ligado: boolean,
): Promise<ActionResult> {
  const permissao = await exigirPapel(empresaId);
  if (!permissao.ok) return permissao;
  if (qual !== "fechamento" && qual !== "resumoMensal") return { ok: false, error: "Aviso desconhecido." };
  await gravarConfiguracao(
    empresaId,
    CHAVES_CONFIG[qual],
    ligado ? "sim" : "nao",
    permissao.user.nome ?? permissao.user.id,
    `${qual === "fechamento" ? "Aviso ao RH do período de férias que fechou" : "Resumo mensal de férias ao RH"} ${ligado ? "LIGADO" : "DESLIGADO"}.`,
  );
  return { ok: true };
}
