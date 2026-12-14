// O registro de cada chamada das rotinas automáticas (v1.226.0) — o lado com
// banco de lib/rotinas.ts.
//
// `comRegistro` embrulha o GET de cada rota de /api/cron: a rota continua
// fazendo exatamente o que fazia, e o embrulho anota quando foi chamada, o
// que respondeu e quanto demorou. Regra de ouro: o registro NUNCA derruba a
// rotina — qualquer falha ao gravar é engolida (com log), e a resposta da
// rota volta intacta para a Vercel.

import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { classificarResposta, mensagemDeErro, resumirCorpo, type ChaveRotina, type SituacaoExecucao } from "@/lib/rotinas";

/** Quanto tempo o histórico de execuções fica. */
export const DIAS_DE_HISTORICO = 90;

type Handler = (req: NextRequest) => Promise<Response>;

export function comRegistro(rotina: ChaveRotina, handler: Handler): Handler {
  return async (req: NextRequest) => {
    const inicio = new Date();
    let resposta: Response;
    try {
      resposta = await handler(req);
    } catch (e) {
      await registrarChamada(rotina, inicio, "ERRO", null, e instanceof Error ? e.message : String(e));
      throw e;
    }
    // Chamada sem o segredo não é execução: não registra (nem dá a quem
    // tenta adivinhar o segredo um jeito de encher a tabela).
    if (resposta.status === 401) return resposta;
    const corpo = await resposta
      .clone()
      .json()
      .catch(() => null);
    const situacao = classificarResposta(resposta.status, corpo);
    await registrarChamada(rotina, inicio, situacao, corpo, situacao === "ERRO" ? mensagemDeErro(corpo) ?? `HTTP ${resposta.status}` : null);
    return resposta;
  };
}

async function registrarChamada(
  rotina: ChaveRotina,
  inicio: Date,
  situacao: SituacaoExecucao,
  corpo: unknown,
  erro: string | null,
): Promise<void> {
  const agora = new Date();
  try {
    if (situacao === "PULADA") {
      // Só a batida: a rota foi chamada e olhou o relógio. Uma linha por
      // rotina, sem histórico (seriam ~50 linhas por dia por rotina à toa).
      await prisma.rotinaEstado.upsert({
        where: { rotina },
        create: { rotina, ultimaChamadaEm: agora },
        update: { ultimaChamadaEm: agora },
      });
      return;
    }
    await prisma.$transaction([
      prisma.rotinaEstado.upsert({
        where: { rotina },
        create: { rotina, ultimaChamadaEm: agora, ultimaExecucaoEm: inicio, ultimaSituacao: situacao },
        update: { ultimaChamadaEm: agora, ultimaExecucaoEm: inicio, ultimaSituacao: situacao },
      }),
      prisma.execucaoRotina.create({
        data: {
          rotina,
          iniciadaEm: inicio,
          duracaoMs: agora.getTime() - inicio.getTime(),
          situacao,
          resumo: situacao === "OK" ? resumirCorpo(corpo) : null,
          erro: erro?.slice(0, 300) ?? null,
        },
      }),
      prisma.execucaoRotina.deleteMany({
        where: { rotina, iniciadaEm: { lt: new Date(agora.getTime() - DIAS_DE_HISTORICO * 24 * 3600 * 1000) } },
      }),
    ]);
  } catch (e) {
    console.error(`rotinas: não consegui registrar ${rotina}:`, e instanceof Error ? e.message : e);
  }
}
