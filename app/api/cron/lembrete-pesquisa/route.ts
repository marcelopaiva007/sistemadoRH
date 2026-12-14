// Recobrança automática de quem recebeu convite e ainda não respondeu.
//
// Regra (Marcelo, 14/12/2026): o convite é reenviado A CADA 4 DIAS, contados
// do último contato com a pessoa (envio do convite ou lembrete anterior), em
// dias-calendário de Brasília, enquanto a pesquisa estiver ATIVA e a pessoa
// não tiver respondido. Vale para TODOS os modelos — NR01, P05-ENPS e CLIMA
// saíram da régua de dias fixos (3/7/13, ancorada na ativação), que
// cobrava cedo quem tinha recebido o convite dias depois por causa do teto de
// e-mail; o encerramento no dia 15 desses modelos continua na régua.
//
// Antes: 1 lembrete após 5 dias, até 3 — mas a conta olhava só `enviadoEm`,
// então os 3 saíam em dias seguidos. Agora o último lembrete tem data.
//
// Contador e data do último lembrete ficam no campo `erro`, marcador
// [L:n@AAAA-MM-DD] (o antigo [L:n] ainda é lido) — gambiarra de propósito
// até evoluirmos o modelo, mantida para não exigir migration.

import { NextRequest, NextResponse } from "next/server";
import { comRegistro } from "@/lib/rotinas-registro";
import { prisma } from "@/lib/prisma";
import { sendTelegramMessage } from "@/lib/telegram";
import { sendEmail } from "@/lib/email";
import { idsComAfastamentoVigente } from "@/lib/pesquisa-vinculo";
import { CONVITES_NA_PESQUISA, participacaoPct } from "@/lib/pesquisa-numeros";
import { inicioDoDiaSaoPaulo } from "@/lib/email";
import { deveRodarAgora, origemAutorizacao } from "@/lib/cron-horario";
import { emailLiberadoNoLembrete } from "@/lib/canal-lembretes";

export const runtime = "nodejs";
export const maxDuration = 120;

const DIAS_ENTRE_LEMBRETES = 4;
const UM_DIA_MS = 24 * 60 * 60 * 1000;
const MARCADOR = /\[L:(\d+)(?:@(\d{4}-\d{2}-\d{2}))?\]\s*/;

function lerMarcador(erro: string | null): { feitos: number; ultimo: string | null } {
  const match = (erro ?? "").match(MARCADOR);
  return match ? { feitos: Number(match[1]), ultimo: match[2] ?? null } : { feitos: 0, ultimo: null };
}

/** "2026-12-14" — dia-calendário de Brasília. */
function diaSP(d: Date): string {
  return inicioDoDiaSaoPaulo(d).toISOString().slice(0, 10);
}

/** Dias-calendário (Brasília) entre o último contato e hoje. */
function diasDesde(diaIso: string, hojeIso: string): number {
  return Math.round((Date.parse(hojeIso) - Date.parse(diaIso)) / UM_DIA_MS);
}

function mensagem(numero: number, primeiroNome: string, titulo: string, link: string, placar: string): string {
  if (numero === 1) {
    return `Olá, ${primeiroNome}! Sua opinião sobre a pesquisa "${titulo}" ainda não foi registrada. ${placar}Leva poucos minutos: ${link}`;
  }
  if (numero === 2) {
    return `Olá, ${primeiroNome}! A pesquisa "${titulo}" segue aberta. As respostas são analisadas apenas de forma agregada — ninguém vê quem respondeu o quê. Responda aqui: ${link}`;
  }
  return `Olá, ${primeiroNome}! Ainda falta a sua resposta na pesquisa "${titulo}". ${placar}Responda aqui: ${link}`;
}

async function executar(req: NextRequest) {
  const origem = origemAutorizacao(req);
  if (!origem) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // vercel.json chama esta rota a cada 15 min; só roda de fato perto de
  // algum horário configurado em Configuração → Lembretes (padrão 13:00 e
  // 19:00 — os dois disparos por dia que já existiam antes desta tabela).
  // Disparo manual (?secret=) ignora o horário de propósito.
  if (origem === "cron" && !(await deveRodarAgora("lembrete-pesquisa"))) {
    return NextResponse.json({ ok: true, pulado: true, motivo: "fora do horário configurado" });
  }

  // Reserva por e-mail desligada em Configuração › Lembretes (OS 11/11/2026,
  // item 3): quem não tem Telegram fica sem o lembrete nesta rodada.
  const emailLiberado = await emailLiberadoNoLembrete("lembrete-pesquisa");

  const agora = new Date();
  const hoje = diaSP(agora);
  // Pré-filtro barato: convite enviado há pelo menos 4 dias. A regra fina
  // (4 dias desde o ÚLTIMO contato) é checada token a token abaixo.
  const limiteMaisDe = new Date(inicioDoDiaSaoPaulo(agora).getTime() - (DIAS_ENTRE_LEMBRETES - 1) * UM_DIA_MS);

  const tokens = await prisma.surveyToken.findMany({
    where: {
      status: "SENT",
      enviadoEm: { lt: limiteMaisDe },
      respondidoEm: null,
      // RD-001: quem foi desligado depois de receber o convite não recebe
      // mais lembrete — ver lib/pesquisa-vinculo.ts.
      colaborador: { ativo: true },
      pesquisa: { status: "ACTIVE" },
    },
    include: {
      pesquisa: { select: { id: true, titulo: true, anonima: true, encerradaEm: true } },
      colaborador: {
        select: {
          nome: true,
          email: true,
          telegramChatId: true,
          empresaId: true,
          empresa: { select: { marca: { select: { nome: true } } } },
        },
      },
    },
  });

  let enviados = 0;
  let falhas = 0;
  let ignorados = 0;

  // RD-001: INSS/licença-maternidade/suspensão vigente pausa o lembrete,
  // mesmo com cadastro ativo — retoma sozinho quando o afastamento acabar.
  const afastados = await idsComAfastamentoVigente(
    prisma,
    tokens.map((t) => t.colaboradorId),
  );

  // Placar ("x% já responderam") por pesquisa, calculado uma vez.
  const placarPorPesquisa = new Map<string, string>();
  for (const pesquisaId of new Set(tokens.map((t) => t.pesquisaId))) {
    const [convites, respostas] = await Promise.all([
      prisma.surveyToken.count({ where: { pesquisaId, ...CONVITES_NA_PESQUISA } }),
      prisma.resposta.count({ where: { pesquisaId } }),
    ]);
    placarPorPesquisa.set(pesquisaId, `Até agora, ${participacaoPct(respostas, convites)}% já responderam. `);
  }

  for (const token of tokens) {
    if (token.pesquisa.encerradaEm) {
      ignorados++;
      continue;
    }
    if (afastados.has(token.colaboradorId)) {
      ignorados++;
      continue;
    }

    // Último contato: o lembrete anterior, se tiver data; senão o envio do
    // convite. Marcador antigo [L:n] sem data conta a partir de hoje — quem já
    // levou lembrete no formato velho espera 4 dias a partir da troca.
    const { feitos: lembretesFeitos, ultimo } = lerMarcador(token.erro);
    const ultimoContato = ultimo ?? (lembretesFeitos > 0 ? null : token.enviadoEm ? diaSP(token.enviadoEm) : null);
    if (!ultimoContato) {
      if (lembretesFeitos > 0) {
        // Migra o marcador antigo para o novo, sem enviar.
        const erroLimpo = (token.erro ?? "").replace(MARCADOR, "");
        const marcador = `[L:${lembretesFeitos}@${hoje}]`;
        await prisma.surveyToken.update({
          where: { id: token.id },
          data: { erro: erroLimpo ? `${marcador} ${erroLimpo}` : marcador },
        });
      }
      ignorados++;
      continue;
    }
    if (diasDesde(ultimoContato, hoje) < DIAS_ENTRE_LEMBRETES) {
      ignorados++;
      continue;
    }

    const link = `${process.env.NEXT_PUBLIC_APP_URL}/responder/${token.token}`;
    const msg = mensagem(
      lembretesFeitos + 1,
      token.colaborador.nome.split(" ")[0],
      token.pesquisa.titulo,
      link,
      placarPorPesquisa.get(token.pesquisaId) ?? "",
    );

    let ok = false;
    if (token.colaborador.telegramChatId) {
      const r = await sendTelegramMessage(token.colaborador.telegramChatId, msg);
      ok = r.ok;
    } else if (token.colaborador.email && emailLiberado) {
      const marcaNome = token.colaborador.empresa?.marca?.nome;
      const r = await sendEmail({
        to: token.colaborador.email,
        subject: `Lembrete: pesquisa "${token.pesquisa.titulo}"`,
        text: msg,
        html: `<p>${msg}</p>`,
        fromName: marcaNome ? `RH ${marcaNome}` : undefined,
        origem: "LEMBRETE_PESQUISA",
        empresaId: token.colaborador.empresaId,
        marcaNome: marcaNome ?? null,
        // Este cron roda duas vezes por dia. A data no marcador já impede o
        // segundo envio no mesmo dia; a chave (dedupe do dia, lib/email.ts) é
        // a garantia caso a gravação do marcador falhe.
        chave: `lembrete:${token.id}`,
      });
      ok = r.ok;
      // Sem cota, o resto da fila só geraria recusa; volta amanhã.
      if (!r.ok && r.motivo === "COTA") break;
    }

    if (ok) {
      const marcador = `[L:${lembretesFeitos + 1}@${hoje}]`;
      const erroLimpo = (token.erro ?? "").replace(MARCADOR, "");
      await prisma.surveyToken.update({
        where: { id: token.id },
        data: { erro: erroLimpo ? `${marcador} ${erroLimpo}` : marcador },
      });
      enviados++;
    } else {
      falhas++;
    }
  }

  return NextResponse.json({
    ok: true,
    analisados: tokens.length,
    enviados,
    falhas,
    ignorados,
  });
}

// Registro de cada chamada (lib/rotinas-registro.ts, tela /admin/rotinas).
export const GET = comRegistro("lembrete-pesquisa", executar);
