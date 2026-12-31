// Avisos de férias ao RH (O.S. 31/12/2026, v1.233.0). Três motivos, uma
// mensagem por pessoa e por dia:
//
//   1. período aquisitivo que FECHOU — uma vez por período, com "Começar até";
//   2. análise cuja data de REVISÃO chegou — a pendência já voltou sozinha;
//   3. RESUMO do mês, no 1º dia útil — quem completou no mês anterior e quem
//      completa neste.
//
// O 1 e o 3 desligam em Configuração → Lembretes; o 2 não, porque foi o próprio
// RH que marcou a data. Roda dentro do cron alertas-rh (1×/dia, no horário
// configurado).
//
// Canal: Telegram de quem tem o login ligado à própria ficha; senão, e-mail (que
// disputa o teto diário — por isso só um por dia). A chave em AvisoFeriasEnviado
// impede repetir; a janela de 7 dias cobre um dia em que o cron não rodou.
import { prisma, type Cliente } from "@/lib/prisma";
import { diferencaEmDiasUTC, formatarData, hojeBrasilia, somarDiasUTC, somarMesesUTC } from "@/lib/datas";
import { sendEmail } from "@/lib/email";
import { sendTelegramMessage } from "@/lib/telegram";
import { empresasVisiveis } from "@/lib/rh-auth-guard";
import { proximoDiaUtil } from "@/lib/prazos-legais";
import { avisosFeriasRH, faixasDeFerias } from "@/lib/configuracao-avisos";
import { SELECT_FERIAS_CARTEIRA, situacaoNaCarteira } from "@/lib/ferias-carteira";
import { comecarAte } from "@/lib/ferias-faixas";

const JANELA_DIAS = 7;
const MAXIMO_POR_SECAO = 40;

type Item = { chave: string; empresaId: string; texto: string };
export type SecaoFerias = { titulo: string; itens: Item[] };

/**
 * Primeiro dia útil do mês. Só fim de semana e 1º de janeiro: o sistema não tem
 * calendário de feriados (ver o cabeçalho de lib/prazos-legais.ts).
 */
export function primeiroDiaUtil(hoje: Date): Date {
  const primeiro = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), 1));
  return proximoDiaUtil(somarDiasUTC(primeiro, primeiro.getUTCMonth() === 0 ? 0 : -1));
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const mesDe = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;

/** O que há para avisar hoje, ainda não enviado. Não envia nada. */
export async function secoesDeHoje(hoje: Date, db: Cliente = prisma): Promise<{ secoes: SecaoFerias[]; chaves: string[] }> {
  const [ligado, faixas] = await Promise.all([avisosFeriasRH(), faixasDeFerias()]);
  const pessoas = await db.colaborador.findMany({
    where: { ativo: true, dataAdmissao: { not: null }, empresa: { ativo: true } },
    orderBy: { nome: "asc" },
    select: {
      id: true,
      nome: true,
      empresaId: true,
      dataAdmissao: true,
      empresa: { select: { nome: true } },
      ...SELECT_FERIAS_CARTEIRA,
    },
  });

  const fechou: Item[] = [];
  const revisar: Item[] = [];
  const mesPassado: Item[] = [];
  const esteMes: Item[] = [];
  const inicioMes = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), 1));
  const inicioAnterior = somarMesesUTC(inicioMes, -1);
  const inicioSeguinte = somarMesesUTC(inicioMes, 1);
  const diaUtil = primeiroDiaUtil(hoje);
  const horaDoResumo =
    ligado.resumoMensal && hoje >= diaUtil && diferencaEmDiasUTC(hoje, diaUtil) < JANELA_DIAS;

  for (const p of pessoas) {
    const quem = `${p.nome} (${p.empresa.nome})`;
    for (const s of situacaoNaCarteira(p, faixas, hoje)) {
      const { inicio, fim, direito, limiteConcessivo } = s.periodo;
      if (direito === 0) continue;
      const comecar = s.comecarAte ?? comecarAte(limiteConcessivo, direito);
      const item = (chave: string, texto: string): Item => ({ chave, empresaId: p.empresaId, texto });

      const fechouHa = diferencaEmDiasUTC(hoje, fim);
      if (ligado.fechamento && fechouHa >= 1 && fechouHa <= JANELA_DIAS && s.aProgramar > 0) {
        fechou.push(
          item(
            `fechou:${p.id}:${iso(inicio)}`,
            `${quem} completou o período em ${formatarData(fim)}. Prazo para começar as férias: ${formatarData(comecar)}.`,
          ),
        );
      }
      if (horaDoResumo) {
        const linha = `${quem}: ${formatarData(fim)}, começar até ${formatarData(comecar)}`;
        if (fim >= inicioAnterior && fim < inicioMes) mesPassado.push(item("", linha));
        if (fim >= inicioMes && fim < inicioSeguinte) esteMes.push(item("", linha));
      }
      const analise = p.analisesFerias.find((a) => a.periodoAquisitivoInicio.getTime() === inicio.getTime());
      if (analise && analise.revisarEm <= hoje) {
        revisar.push(
          item(
            `revisao:${analise.id}:${iso(analise.revisarEm)}`,
            `${quem}, período ${formatarData(inicio)} a ${formatarData(fim)}: a análise era até ${formatarData(analise.revisarEm)} e a pendência voltou. Encerre a análise ou marque nova data na ficha.`,
          ),
        );
      }
    }
  }

  const candidatas = [...fechou, ...revisar].map((i) => i.chave);
  const chaveMes = `resumo:${iso(inicioMes).slice(0, 7)}`;
  const jaForam = new Set(
    (
      await db.avisoFeriasEnviado.findMany({ where: { chave: { in: [...candidatas, chaveMes] } }, select: { chave: true } })
    ).map((a) => a.chave),
  );
  const novos = (l: Item[]) => l.filter((i) => !jaForam.has(i.chave));

  const secoes: SecaoFerias[] = [
    { titulo: "Completaram o período aquisitivo", itens: novos(fechou) },
    { titulo: "Análises para revisar", itens: novos(revisar) },
  ];
  const chaves = secoes.flatMap((s) => s.itens.map((i) => i.chave));
  if (horaDoResumo && !jaForam.has(chaveMes)) {
    secoes.push(
      { titulo: `Resumo: completaram em ${mesDe(inicioAnterior)}`, itens: mesPassado },
      { titulo: `Resumo: completam em ${mesDe(inicioMes)}`, itens: esteMes },
    );
    chaves.push(chaveMes);
  }
  return { secoes: secoes.filter((s) => s.itens.length > 0), chaves };
}

/** As seções que cabem no recorte de CNPJs de quem recebe; null = nada para ele. */
export function mensagemPara(secoes: SecaoFerias[], escopo: ReadonlySet<string>): string | null {
  const partes = secoes.flatMap((s) => {
    const itens = s.itens.filter((i) => escopo.has(i.empresaId));
    if (itens.length === 0) return [];
    const linhas = itens.slice(0, MAXIMO_POR_SECAO).map((i) => `• ${i.texto}`);
    if (itens.length > MAXIMO_POR_SECAO) linhas.push(`… e mais ${itens.length - MAXIMO_POR_SECAO} na tela de Férias.`);
    return [`${s.titulo} (${itens.length}):\n${linhas.join("\n")}`];
  });
  return partes.length > 0 ? partes.join("\n\n") : null;
}

/** O Telegram recusa acima de 4096 caracteres: corta em mensagens inteiras. */
export function emPartes(texto: string, limite = 3900): string[] {
  const partes: string[] = [];
  let atual = "";
  for (const linha of texto.split("\n")) {
    if (atual && atual.length + linha.length + 1 > limite) {
      partes.push(atual);
      atual = "";
    }
    atual = atual ? `${atual}\n${linha}` : linha;
  }
  return atual ? [...partes, atual] : partes;
}

export async function enviarAvisosDeFeriasAoRH(
  hoje: Date = hojeBrasilia(),
): Promise<{ itens: number; avisados: number; falhas: number }> {
  const { secoes, chaves } = await secoesDeHoje(hoje);
  if (secoes.length === 0) {
    // Mês sem ninguém: marca o resumo assim mesmo, para não refazer a conta.
    await prisma.avisoFeriasEnviado.createMany({ data: chaves.map((chave) => ({ chave })), skipDuplicates: true });
    return { itens: 0, avisados: 0, falhas: 0 };
  }

  // Quem trabalha no RH: o papel na conta ou o vínculo de RH em algum CNPJ — os
  // mesmos que a cobrança diária de pendências alcança.
  const usuarios = await prisma.user.findMany({
    where: {
      ativo: true,
      grupoId: { not: null },
      OR: [{ role: "RH_MANAGER" }, { empresas: { some: { role: "RH_MANAGER", ativo: true } } }],
    },
    select: {
      id: true,
      nome: true,
      role: true,
      email: true,
      empresas: { select: { empresaId: true, ativo: true } },
      colaborador: { select: { telegramChatId: true, telegramInvalidoEm: true, ativo: true } },
    },
  });

  let avisados = 0;
  let falhas = 0;
  for (const u of usuarios) {
    const corpo = mensagemPara(secoes, new Set(await empresasVisiveis(u)));
    if (!corpo) continue;
    const texto = `Olá, ${u.nome.split(" ")[0]}! Avisos de férias:\n\n${corpo}`;

    const chat = u.colaborador?.ativo && !u.colaborador.telegramInvalidoEm ? u.colaborador.telegramChatId : null;
    let ok = false;
    if (chat) {
      ok = true;
      for (const parte of emPartes(texto)) ok = (await sendTelegramMessage(chat, parte)).ok && ok;
    }
    if (!ok && u.email) {
      const seguro = texto.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      const r = await sendEmail({
        to: u.email,
        subject: "[RH] Avisos de férias",
        text: texto,
        html: `<p style="white-space:pre-line">${seguro}</p>`,
        origem: "COBRANCA_RH",
        chave: `avisos-ferias:${u.id}:${iso(hoje)}`,
      });
      ok = r.ok;
    }
    if (ok) avisados++;
    else falhas++;
  }

  // Marca só se alguém recebeu: sem destinatário (ou com o teto estourado),
  // amanhã tenta de novo, dentro da janela.
  if (avisados > 0) {
    await prisma.avisoFeriasEnviado.createMany({ data: chaves.map((chave) => ({ chave })), skipDuplicates: true });
  }
  return { itens: secoes.reduce((t, s) => t + s.itens.length, 0), avisados, falhas };
}
