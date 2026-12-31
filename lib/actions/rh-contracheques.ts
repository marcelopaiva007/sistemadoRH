"use server";

// Envio de contracheques — o que o RH faz: mandar o aviso dos contracheques
// de uma competência, reenviar com desbloqueio e cobrar pendentes no Telegram.

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { empresasVisiveis, podeOperarEmpresaRH, requireEmpresaAccess } from "@/lib/rh-auth-guard";
import { registrarAuditoria } from "@/lib/audit";
import {
  AVISO_SEM_EMAIL,
  avisarColaborador,
  emailJaSaiu,
  enviarContracheques,
  paraAvisoDeContracheque,
} from "@/lib/contracheques/envio";
import {
  camposResetAposInvalidacao,
  montarSnapshotInvalidacao,
  podeInvalidarRecibo,
  validarMotivoInvalidacao,
} from "@/lib/contracheques/invalidacao";
import { competenciaDoTexto, rotuloDoContracheque, tipoFolhaDaChave } from "@/lib/contracheques/situacao";
import { gerarTokenAssinatura } from "@/lib/contracheques/token-auth";
import { montarMensagemLembreteTelegram } from "@/lib/contracheques/lembretes";
import { sendTelegramMessage } from "@/lib/telegram";
import { orcamentoRestanteHoje } from "@/lib/email";

/** Teto por clique: cada aviso é uma chamada ao Telegram ou ao SMTP. */
const MAXIMO_POR_ENVIO = 400;

export type ResultadoEnvio =
  | { ok: true; avisados: number; semCanal: number; jaConfirmados: number; falhas: number; naFila: number; jaEnviados: number }
  | { ok: false; error: string };

export type PreviaEnvio = {
  /** Vão sair agora, dentro do saldo de e-mails do dia. */
  saemHoje: number;
  /** Passam do saldo: entram na fila e saem sozinhos, e-mail e Telegram juntos. */
  vaoParaFila: number;
  /** Não saem: falta o e-mail na ficha. */
  semEmail: string[];
  saldo: number;
};

/** Quantos cabem no teto de hoje — o que o RH confirma antes de enviar. */
export async function previaEnvioContrachequesAction(
  empresaId: string,
  documentoIds: string[],
): Promise<{ ok: true; previa: PreviaEnvio } | { ok: false; error: string }> {
  const user = await requireEmpresaAccess(empresaId);
  const visiveis = await empresasVisiveis(user);
  const [docs, saldo] = await Promise.all([
    prisma.documentoColaborador.findMany({
      where: {
        id: { in: [...new Set(documentoIds)].slice(0, MAXIMO_POR_ENVIO) },
        tipo: "CONTRACHEQUE",
        empresaId: { in: visiveis },
      },
      select: { colaborador: { select: { nome: true, email: true } } },
    }),
    orcamentoRestanteHoje(),
  ]);
  const comEmail = docs.filter((d) => d.colaborador.email).length;
  const saemHoje = Math.min(comEmail, saldo);
  return {
    ok: true,
    previa: {
      saemHoje,
      vaoParaFila: comEmail - saemHoje,
      semEmail: docs.filter((d) => !d.colaborador.email).map((d) => d.colaborador.nome).sort(),
      saldo,
    },
  };
}

/**
 * Manda o aviso dos contracheques escolhidos.
 */
export async function enviarContrachequesAction(
  empresaId: string,
  competenciaTexto: string,
  documentoIds: string[]
): Promise<ResultadoEnvio> {
  const user = await requireEmpresaAccess(empresaId);
  const competencia = competenciaDoTexto(competenciaTexto);
  if (!competencia) return { ok: false, error: "Competência inválida." };
  const ids = [...new Set(documentoIds)].slice(0, MAXIMO_POR_ENVIO);
  if (ids.length === 0) return { ok: false, error: "Nenhum contracheque para enviar." };

  const visiveis = await empresasVisiveis(user);
  const docs = await prisma.documentoColaborador.findMany({
    where: {
      id: { in: ids },
      tipo: "CONTRACHEQUE",
      competencia,
      arquivoId: { not: null },
      empresaId: { in: visiveis },
      // Desligado entra desde 26/11/2026: o contracheque do mês da rescisão é
      // direito dele. O aviso vai só por e-mail — ver `paraAvisoDeContracheque`
      // em lib/contracheques/envio.ts.
      colaborador: { empresa: { ativo: true } },
    },
    select: { id: true, empresaId: true },
  });
  const empresas = [...new Set(docs.map((d) => d.empresaId))];
  for (const e of empresas) {
    if (!(await podeOperarEmpresaRH(user, e))) {
      return { ok: false, error: "Sem permissão para enviar contracheques desta empresa." };
    }
  }
  if (docs.length === 0) return { ok: false, error: "Nenhum contracheque desta competência encontrado." };

  const r = await enviarContracheques(
    docs.map((d) => d.id),
    { nome: user.name ?? null }
  );
  for (const e of empresas) {
    const conta = r.porEmpresa[e];
    if (!conta) continue;
    await registrarAuditoria({
      empresaId: e,
      acao: "ENVIAR_CONVITE",
      entidade: "ReciboContracheque",
      entidadeId: null,
      resumo: `Aviso de contracheque de ${rotuloDoContracheque(competencia, "MENSAL")}: ${conta.avisados} avisado(s), ${conta.semCanal} sem e-mail ou com e-mail recusado${r.naFila ? `, ${r.naFila} e-mail(s) na fila do teto diário` : ""}.`,
      detalhes: { competencia: competenciaTexto, documentos: docs.filter((d) => d.empresaId === e).map((d) => d.id) },
    });
  }
  revalidatePath(`/rh/${empresaId}/contracheques`);
  return {
    ok: true,
    avisados: r.avisados,
    semCanal: r.semCanal,
    jaConfirmados: r.jaConfirmados,
    falhas: r.falhas,
    naFila: r.naFila,
    jaEnviados: r.jaEnviados,
  };
}

/**
 * Reenvia o e-mail de um contracheque específico, invalidando o token anterior,
 * gerando novo link seguro e zerando contadores de erro/bloqueio.
 */
export async function reenviarEmailContrachequeAction(
  empresaId: string,
  documentoId: string
): Promise<{ ok: true; naFila: boolean } | { ok: false; error: string }> {
  const user = await requireEmpresaAccess(empresaId);
  const doc = await prisma.documentoColaborador.findUnique({
    where: { id: documentoId },
    select: {
      id: true,
      empresaId: true,
      colaboradorId: true,
      competencia: true,
      chaveDedupe: true,
      colaborador: {
        select: {
          nome: true,
          ativo: true,
          email: true,
          telegramChatId: true,
          empresa: { select: { marca: { select: { nome: true } } } },
        },
      },
      recibo: {
        select: {
          id: true,
          competencia: true,
          tipoFolha: true,
          confirmadoEm: true,
        },
      },
    },
  });

  if (!doc) return { ok: false, error: "Documento não encontrado." };
  if (!(await podeOperarEmpresaRH(user, doc.empresaId))) {
    return { ok: false, error: "Sem permissão para alterar contracheques desta empresa." };
  }

  let recibo = doc.recibo;
  if (!recibo) {
    if (!doc.competencia) {
      return { ok: false, error: "Contracheque sem competência preenchida." };
    }
    const tokenNovo = gerarTokenAssinatura();
    recibo = await prisma.reciboContracheque.create({
      data: {
        documentoId: doc.id,
        empresaId: doc.empresaId,
        colaboradorId: doc.colaboradorId,
        competencia: doc.competencia,
        tipoFolha: tipoFolhaDaChave(doc.chaveDedupe),
        tokenAssinatura: tokenNovo,
      },
      select: {
        id: true,
        competencia: true,
        tipoFolha: true,
        confirmadoEm: true,
      },
    });
  }
  if (recibo.confirmadoEm) return { ok: false, error: "Este contracheque já foi confirmado." };
  if (!doc.colaborador.email) return { ok: false, error: `${AVISO_SEM_EMAIL}.` };

  const novoToken = gerarTokenAssinatura();
  const aviso = await avisarColaborador(
    {
      id: recibo.id,
      tokenAssinatura: novoToken,
      competencia: recibo.competencia,
      tipoFolha: recibo.tipoFolha,
      empresaId: doc.empresaId,
      // Desligado: só e-mail (26/11/2026) — ver paraAvisoDeContracheque.
      colaborador: paraAvisoDeContracheque(doc.colaborador),
    },
    novoToken,
    {
      ehReenvio: true,
      empresaId: doc.empresaId,
      marcaNome: doc.colaborador.empresa.marca.nome,
    }
  );

  await prisma.reciboContracheque.update({
    where: { id: recibo.id },
    data: {
      tokenAssinatura: novoToken,
      bloqueadoEm: null,
      tentativasCodigo: 0,
      enviadoEm: new Date(),
      enviadoPorNome: user.name,
      canal: aviso.canal,
      envioErro: aviso.erro,
      emailNaFilaDesde: aviso.emailNaFila ? new Date() : null,
      envios: { increment: 1 },
    },
  });

  revalidatePath(`/rh/${empresaId}/contracheques`);
  // Recusado pelo provedor: dizer "enviado" faria o RH parar de olhar a linha.
  if (!aviso.canal && !aviso.emailNaFila) return { ok: false, error: aviso.erro ?? "O e-mail não saiu." };
  return { ok: true, naFila: aviso.emailNaFila };
}

/**
 * Dispara cobrança imediata via Telegram para contracheques pendentes.
 */
export async function cobrarPendentesTelegramAction(
  empresaId: string,
  competenciaTexto: string,
  documentoIds?: string[]
): Promise<
  | { ok: true; cobrados: number; falhas: number; semTelegram: number; semEmailAinda: number }
  | { ok: false; error: string }
> {
  const user = await requireEmpresaAccess(empresaId);
  const competencia = competenciaDoTexto(competenciaTexto);
  if (!competencia) return { ok: false, error: "Competência inválida." };

  const visiveis = await empresasVisiveis(user);
  const docs = await prisma.documentoColaborador.findMany({
    where: {
      tipo: "CONTRACHEQUE",
      competencia,
      empresaId: { in: visiveis },
      colaborador: { ativo: true },
      recibo: { confirmadoEm: null },
      ...(documentoIds && documentoIds.length > 0 ? { id: { in: documentoIds } } : {}),
    },
    select: {
      id: true,
      recibo: {
        select: {
          id: true,
          competencia: true,
          tipoFolha: true,
          canal: true,
          emailNaFilaDesde: true,
          colaborador: {
            select: {
              nome: true,
              telegramChatId: true,
              empresa: { select: { marca: { select: { nome: true } } } },
            },
          },
        },
      },
    },
  });

  let cobrados = 0;
  let falhas = 0;
  let semTelegram = 0;
  let semEmailAinda = 0;

  for (const d of docs) {
    const r = d.recibo;
    if (!r) continue;
    // O lembrete manda abrir o e-mail — que precisa ter saído.
    if (!emailJaSaiu(r)) {
      semEmailAinda++;
      continue;
    }
    if (!r.colaborador.telegramChatId) {
      semTelegram++;
      continue;
    }

    const primeiro = (r.colaborador.nome.split(" ")[0] ?? "").toLowerCase().replace(/^\p{L}/u, (c) => c.toUpperCase());
    const ref = rotuloDoContracheque(r.competencia, r.tipoFolha);
    const marca = r.colaborador.empresa.marca?.nome || "RH";
    const texto = montarMensagemLembreteTelegram(primeiro, ref, marca, 0);

    const res = await sendTelegramMessage(r.colaborador.telegramChatId, texto);
    if (res.ok) {
      await prisma.reciboContracheque.update({
        where: { id: r.id },
        data: {
          lembretesEnviados: { increment: 1 },
          ultimoLembreteEm: new Date(),
        },
      });
      cobrados++;
    } else {
      falhas++;
    }
  }

  revalidatePath(`/rh/${empresaId}/contracheques`);
  return { ok: true, cobrados, falhas, semTelegram, semEmailAinda };
}

/**
 * Invalida a assinatura eletrônica de um contracheque já confirmado.
 * Preserva o snapshot forense (evidência, foto e PDF original) em ReciboContrachequeInvalidado,
 * reseta o recibo para pendente gerando novo token, e opcionalmente dispara reenvio imediato.
 */
export async function invalidarAssinaturaContrachequeAction(
  empresaId: string,
  documentoId: string,
  entrada: { motivo: string; reenviarAgora?: boolean }
): Promise<{ ok: true; reenviado: boolean; erroReenvio?: string | null } | { ok: false; error: string }> {
  const user = await requireEmpresaAccess(empresaId);

  const validacao = validarMotivoInvalidacao(entrada.motivo);
  if (!validacao.ok) {
    return { ok: false, error: validacao.error };
  }
  const motivoLimpo = validacao.motivo;

  const doc = await prisma.documentoColaborador.findUnique({
    where: { id: documentoId },
    select: {
      id: true,
      empresaId: true,
      colaborador: {
        select: {
          id: true,
          nome: true,
          ativo: true,
          email: true,
          cpf: true,
          telegramChatId: true,
          empresa: {
            select: {
              id: true,
              nome: true,
              marca: { select: { nome: true } },
            },
          },
        },
      },
      recibo: {
        select: {
          id: true,
          empresaId: true,
          colaboradorId: true,
          documentoId: true,
          competencia: true,
          tipoFolha: true,
          enviadoEm: true,
          canal: true,
          cienciaTelegramEm: true,
          vistoEm: true,
          codigoValidadoEm: true,
          canalCodigo: true,
          confirmadoEm: true,
          confirmadoIp: true,
          confirmadoDispositivo: true,
          confirmadoLocalizacao: true,
          hashDocumento: true,
          textoAceite: true,
          fotoArquivoId: true,
          comprovanteArquivoId: true,
        },
      },
    },
  });

  if (!doc) return { ok: false, error: "Contracheque não encontrado." };
  if (!(await podeOperarEmpresaRH(user, doc.empresaId))) {
    return { ok: false, error: "Sem permissão para alterar contracheques desta empresa." };
  }

  const elegibilidade = podeInvalidarRecibo(doc.recibo);
  if (!elegibilidade.ok) {
    return { ok: false, error: elegibilidade.error };
  }
  const recibo = doc.recibo!;
  if (!recibo.confirmadoEm) {
    return { ok: false, error: "Contracheque não possui assinatura confirmada." };
  }

  const novoToken = gerarTokenAssinatura();

  try {
    await prisma.$transaction(async (tx) => {
      // Bloqueio pessimista para evitar invalidação concorrente simultânea
      const [reciboLock] = await tx.$queryRaw<{ id: string; confirmadoEm: Date | null }[]>`
        SELECT "id", "confirmadoEm"
        FROM rh."ReciboContracheque"
        WHERE "id" = ${recibo.id}
        FOR UPDATE
      `;

      if (!reciboLock || !reciboLock.confirmadoEm) {
        throw new Error("Este contracheque não possui assinatura confirmada para invalidar.");
      }

      // 1. Snapshot forense completo em ReciboContrachequeInvalidado
      const snapshot = montarSnapshotInvalidacao(
        {
          ...recibo,
          confirmadoEm: reciboLock.confirmadoEm,
        },
        motivoLimpo,
        {
          id: user.id,
          nome: user.name ?? "RH",
        }
      );

      await tx.reciboContrachequeInvalidado.create({
        data: snapshot,
      });

      // 2. Zerar carimbos de assinatura e rotacionar token
      await tx.reciboContracheque.update({
        where: { id: recibo.id },
        data: camposResetAposInvalidacao(novoToken),
      });
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Falha ao invalidar assinatura.";
    return { ok: false, error: msg };
  }

  await registrarAuditoria({
    empresaId: doc.empresaId,
    ator: {
      id: user.id,
      nome: user.name ?? "RH",
      papel: user.role ?? "RH",
    },
    acao: "ATUALIZAR",
    entidade: "ReciboContracheque",
    entidadeId: recibo.id,
    resumo: `Invalidou assinatura do contracheque de ${doc.colaborador.nome}: ${motivoLimpo}`,
    detalhes: {
      motivo: motivoLimpo,
      documentoId,
      fotoArquivoId: recibo.fotoArquivoId,
      comprovanteArquivoId: recibo.comprovanteArquivoId,
    },
  });

  let reenviado = false;
  let erroReenvio: string | null = null;

  if (entrada.reenviarAgora) {
    // Desligado: só e-mail (26/11/2026) — ver paraAvisoDeContracheque.
    const canais = paraAvisoDeContracheque(doc.colaborador);
    if (canais.email) {
      try {
        const marcaNome = doc.colaborador.empresa.marca?.nome || "RH";
        const aviso = await avisarColaborador(
          {
            id: recibo.id,
            tokenAssinatura: novoToken,
            competencia: recibo.competencia,
            tipoFolha: recibo.tipoFolha,
            empresaId: doc.empresaId,
            colaborador: {
              nome: doc.colaborador.nome,
              email: canais.email,
              telegramChatId: canais.telegramChatId,
              empresa: {
                marca: {
                  nome: marcaNome,
                },
              },
            },
          },
          novoToken,
          {
            ehReenvio: true,
            empresaId: doc.empresaId,
            marcaNome,
          }
        );

        await prisma.reciboContracheque.update({
          where: { id: recibo.id },
          data: {
            enviadoEm: new Date(),
            enviadoPorNome: user.name ?? "RH",
            canal: aviso.canal,
            envioErro: aviso.erro,
            emailNaFilaDesde: aviso.emailNaFila ? new Date() : null,
            envios: { increment: 1 },
          },
        });

        if (aviso.canal || aviso.emailNaFila) {
          reenviado = true;
        } else {
          erroReenvio = aviso.erro ?? "Colaborador sem canal de contato.";
        }
      } catch (err: unknown) {
        erroReenvio = err instanceof Error ? err.message : "Erro no envio de notificação.";
      }
    } else {
      erroReenvio = `${AVISO_SEM_EMAIL}.`;
    }
  }

  revalidatePath(`/rh/${empresaId}/contracheques`);
  revalidatePath("/portal");

  return { ok: true, reenviado, erroReenvio };
}

