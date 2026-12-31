// Envio de contracheques — o aviso e o link seguro de assinatura ao colaborador.
//
// O contracheque NÃO vai anexado no e-mail inicial nem pelo Telegram:
// 1. O e-mail leva um link único (/assinar/[token]) para a página guiada de assinatura.
// 2. O Telegram notifica que o contracheque chegou no e-mail e traz o botão "Estou ciente".
// 3. Quem não tem Telegram recebe só o e-mail do link.
// 4. O Telegram só sai DEPOIS que o e-mail saiu (O.S. 31/12/2026, v1.233.0): em
//    08/12 ele avisou "foi enviado para o seu e-mail" a gente cujo e-mail tinha
//    ficado na fila do teto. Na fila, os dois saem juntos quando ela libera
//    (fila-email.ts). Sem e-mail cadastrado, não sai nada.
//
// Regra (OS 11/11/2026, item 12, atualizada em 19/11): Telegram que FALHA
// (bot bloqueado, chat inexistente) NUNCA vira e-mail. Não existe "aviso por
// e-mail" de reserva — o único e-mail do envio é o do link, que sai de
// qualquer jeito. A falha só marca o colaborador como "Telegram bloqueado"
// (lib/telegram.ts) para o RH cobrar o novo vínculo. O mesmo vale para as
// cobranças diárias (lib/contracheques/lembretes.ts), que são só Telegram.

import { prisma } from "@/lib/prisma";
import { sendTelegramMessage } from "@/lib/telegram";
import { sendEmail } from "@/lib/email";
import { rotuloDoContracheque, tipoFolhaDaChave } from "./situacao";
import { gerarTokenAssinatura } from "./token-auth";

export const PRAZO_DIAS_CORRIDOS = 5;

type Avisado = {
  id: string;
  tokenAssinatura: string | null;
  competencia: Date;
  tipoFolha: string;
  empresaId?: string | null;
  colaborador: {
    nome: string;
    telegramChatId: string | null;
    email: string | null;
    empresa: { id?: string; marca: { nome: string } };
  };
};

function primeiroNome(nome: string): string {
  return (nome.split(" ")[0] ?? "").toLowerCase().replace(/^\p{L}/u, (c) => c.toUpperCase());
}

/** Mascara o e-mail para exibição segura nas mensagens do bot (ex: j***@gmail.com). */
export function mascararEmail(email: string | null | undefined): string {
  if (!email || !email.includes("@")) return "seu e-mail";
  const [usuario, dominio] = email.split("@");
  if (!usuario || !dominio) return "seu e-mail";
  const inicial = usuario[0] ?? "";
  return `${inicial}***@${dominio}`;
}

function calcularPrazoFormatado(dataBase = new Date()): string {
  const limite = new Date(dataBase.getTime() + PRAZO_DIAS_CORRIDOS * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(limite);
}

/** Monta o template do e-mail inicial com o link de assinatura (sem anexo). */
export function montarCorpoEmailContracheque(
  nome: string,
  ref: string,
  marca: string,
  linkAssinatura: string
): { subject: string; html: string; text: string } {
  const subject = `Seu contracheque de ${ref} — ${marca}`;
  const texto =
    `Oi, ${nome}!\n\n` +
    `Seu contracheque de ${ref} está disponível para assinatura eletrônica.\n\n` +
    `Para abrir, conferir e assinar com autenticação e selfie, acesse o link abaixo (prazo de 5 dias corridos):\n` +
    `${linkAssinatura}\n\n` +
    `A assinatura é simples e rápida: basta confirmar seu CPF, conferir o documento e tirar uma selfie na tela.\n\n` +
    `RH — ${marca}\n`;

  const html = `<!doctype html><html lang="pt-BR"><body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,'Segoe UI',Roboto,sans-serif;">
<table role="presentation" style="max-width:540px;margin:0 auto;background:#fff;border-radius:8px;border:1px solid #e2e5e9;"><tr><td style="padding:32px 36px;">
<h2 style="margin:0 0 16px;font-size:18px;color:#15191e;">Oi, ${nome}!</h2>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#3d454f;">Seu <b>contracheque de ${ref}</b> já está disponível para assinatura eletrônica.</p>
<p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#5a636e;">Por segurança, o documento não vai anexado neste e-mail. Para abrir, ler e assinar com autenticação e selfie, clique no botão abaixo:</p>
<div style="margin:28px 0;text-align:center;">
  <a href="${linkAssinatura}" style="display:inline-block;padding:12px 28px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;font-size:15px;">Abrir e assinar</a>
</div>
<p style="margin:0 0 16px;font-size:12px;line-height:1.5;color:#8a929c;">Prazo para assinatura: <b>5 dias corridos</b> a partir do recebimento deste e-mail. Se o botão não funcionar, copie e cole o link no seu navegador:<br><a href="${linkAssinatura}" style="color:#0284c7;word-break:break-all;">${linkAssinatura}</a></p>
<p style="margin:28px 0 0;padding-top:16px;border-top:1px solid #e9ecef;font-size:12px;color:#8a929c;">RH — ${marca}</p>
</td></tr></table></body></html>`;

  return { subject, html, text: texto };
}

/** Monta o aviso do Telegram com botão inline "Estou ciente". */
export function montarAvisoTelegram(
  nome: string,
  ref: string,
  marca: string,
  emailMascarado: string,
  prazoTexto: string,
  reciboId: string
): { text: string; replyMarkup: unknown } {
  const text =
    `Oi, ${nome}! Seu contracheque de ${ref} foi enviado para o seu e-mail ${emailMascarado}. Abra e assine até ${prazoTexto}. 📄\n\n` +
    `Toque no botão abaixo para confirmar que recebeu este aviso.\n\n` +
    `RH — ${marca}`;

  const replyMarkup = {
    inline_keyboard: [[{ text: "Estou ciente", callback_data: `contracheque:ciente:${reciboId}` }]],
  };

  return { text, replyMarkup };
}

/**
 * Os canais de aviso de contracheque para esta pessoa. Desligado (26/11/2026)
 * recebe SÓ por e-mail: o link /assinar/<token> é validado por CPF e não
 * depende do portal (que recusa quem saiu) nem do vínculo de Telegram — que
 * pode ter migrado para outra ficha na transferência de CNPJ, e que a cobrança
 * automática (lembretes.ts) já não usa para desligados. Sem e-mail, o desligado
 * fica "sem canal" e o RH entrega o contracheque da rescisão por outro meio.
 */
export function paraAvisoDeContracheque<
  C extends { ativo: boolean; telegramChatId: string | null; email: string | null },
>(colaborador: C): C {
  return colaborador.ativo ? colaborador : { ...colaborador, telegramChatId: null };
}

/** O que a tela diz de quem não tem e-mail — e o que o envio grava. */
export const AVISO_SEM_EMAIL = "Sem e-mail — cadastrar antes de enviar";

/**
 * O e-mail com o link já saiu? Só então faz sentido avisar ou cobrar no
 * Telegram, que manda a pessoa abrir o e-mail. `canal` TELEGRAM é de antes da
 * v1.233.0: avisado no bot, e-mail não entregue.
 */
export function emailJaSaiu(r: { canal: string | null; emailNaFilaDesde: Date | null }): boolean {
  return !r.emailNaFilaDesde && (r.canal === "EMAIL" || r.canal === "AMBOS");
}

/** O mesmo que `emailJaSaiu`, para consulta. */
export const WHERE_EMAIL_JA_SAIU = { canal: { in: ["EMAIL", "AMBOS"] }, emailNaFilaDesde: null };

/** Aviso com o botão "Estou ciente". Chamar só depois do e-mail ter saído. */
export async function avisarNoTelegram(r: {
  reciboId: string;
  chatId: string;
  nome: string;
  email: string;
  ref: string;
  marca: string;
}): Promise<{ ok: boolean; erro: string | null }> {
  const tg = montarAvisoTelegram(
    primeiroNome(r.nome),
    r.ref,
    r.marca,
    mascararEmail(r.email),
    calcularPrazoFormatado(),
    r.reciboId,
  );
  const enviado = await sendTelegramMessage(r.chatId, tg.text, tg.replyMarkup);
  return enviado.ok ? { ok: true, erro: null } : { ok: false, erro: `Telegram: ${enviado.error}` };
}

/** Telegram recusado depois de o e-mail ter saído: o que fica na linha. */
export const erroSoTelegram = (erro: string) =>
  `Telegram não entregou — só o e-mail do link foi enviado; cobrar novo vínculo com o bot (${erro})`;

export function obterUrlBase(): string {
  const url = process.env.NEXT_PUBLIC_APP_URL || process.env.VERCEL_URL;
  if (!url) return "https://rh.assinelm.com.br";
  return url.startsWith("http") ? url : `https://${url}`;
}

/**
 * Manda o e-mail com link exclusivo e o aviso no Telegram.
 * Devolve o canal usado ou o motivo da falha.
 */
export async function avisarColaborador(
  r: Avisado,
  tokenAssinatura: string,
  opts?: { ehReenvio?: boolean; empresaId?: string | null; marcaNome?: string | null }
): Promise<{
  canal: "AMBOS" | "EMAIL" | null;
  erro: string | null;
  /**
   * O e-mail foi recusado pelo TETO DIÁRIO (motivo "COTA") e deve entrar na
   * fila — quem chamou grava `emailNaFilaDesde` no recibo, e o cron
   * fila-email-contracheque manda no próximo dia com saldo.
   */
  emailNaFila: boolean;
}> {
  const nome = primeiroNome(r.colaborador.nome);
  const ref = rotuloDoContracheque(r.competencia, r.tipoFolha);
  const marca = opts?.marcaNome ?? r.colaborador.empresa.marca.nome;
  const empresaId = opts?.empresaId ?? r.empresaId ?? r.colaborador.empresa.id ?? null;
  const baseUrl = obterUrlBase();
  const linkAssinatura = `${baseUrl}/assinar/${tokenAssinatura}`;

  if (!r.colaborador.email) return { canal: null, erro: AVISO_SEM_EMAIL, emailNaFila: false };

  // 1. E-mail obrigatório com link único
  const template = montarCorpoEmailContracheque(nome, ref, marca, linkAssinatura);
  const email = await sendEmail({
    to: r.colaborador.email,
    subject: template.subject,
    html: template.html,
    text: template.text,
    fromName: `RH ${marca}`,
    origem: opts?.ehReenvio ? "CONTRACHEQUE_REENVIO" : "CONTRACHEQUE",
    empresaId,
    marcaNome: marca,
  });
  if (!email.ok) {
    // E-mail que não saiu não gera aviso no Telegram: ele diria que saiu.
    return email.motivo === "COTA"
      ? {
          canal: null,
          erro: "E-mail na fila do teto diário — sai sozinho no próximo dia com saldo, e o Telegram junto",
          emailNaFila: true,
        }
      : { canal: null, erro: `E-mail: ${email.error}`, emailNaFila: false };
  }

  // 2. Telegram com botão "Estou ciente" (se vinculado)
  if (!r.colaborador.telegramChatId) return { canal: "EMAIL", erro: null, emailNaFila: false };
  const telegram = await avisarNoTelegram({
    reciboId: r.id,
    chatId: r.colaborador.telegramChatId,
    nome: r.colaborador.nome,
    email: r.colaborador.email,
    ref,
    marca,
  });
  return telegram.ok
    ? { canal: "AMBOS", erro: null, emailNaFila: false }
    : { canal: "EMAIL", erro: erroSoTelegram(telegram.erro ?? ""), emailNaFila: false };
}

/**
 * Cria/atualiza o recibo com token seguro e manda os avisos de e-mail e Telegram.
 */
export async function enviarContracheques(
  documentoIds: string[],
  usuario: { nome: string | null }
): Promise<{
  avisados: number;
  semCanal: number;
  jaConfirmados: number;
  falhas: number;
  /** Quantos ficaram com o e-mail na fila do teto diário. */
  naFila: number;
  /** Já avisados antes — o envio geral não manda de novo (só o "Reenviar" da linha). */
  jaEnviados: number;
  porEmpresa: Record<string, { avisados: number; semCanal: number }>;
}> {
  const docs = await prisma.documentoColaborador.findMany({
    where: { id: { in: documentoIds }, tipo: "CONTRACHEQUE", competencia: { not: null }, arquivoId: { not: null } },
    select: { id: true, empresaId: true, colaboradorId: true, competencia: true, chaveDedupe: true },
  });

  let avisados = 0;
  let semCanal = 0;
  let jaConfirmados = 0;
  let falhas = 0;
  let naFila = 0;
  let jaEnviados = 0;
  const porEmpresa: Record<string, { avisados: number; semCanal: number }> = {};

  for (const d of docs) {
    try {
      let recibo = await prisma.reciboContracheque.findUnique({
        where: { documentoId: d.id },
        select: {
          id: true,
          tokenAssinatura: true,
          competencia: true,
          tipoFolha: true,
          confirmadoEm: true,
          enviadoEm: true,
          canal: true,
          emailNaFilaDesde: true,
          colaborador: {
            select: {
              nome: true,
              ativo: true,
              telegramChatId: true,
              email: true,
              empresa: { select: { marca: { select: { nome: true } } } },
            },
          },
        },
      });

      // Já avisado (ou com o e-mail na fila): o envio GERAL não manda de novo.
      // Clique duplo, dois lotes seguidos ou uma marcação velha viravam um
      // segundo e-mail igual para a mesma pessoa — e gastavam o teto (OS
      // 11/11/2026, item 12). Mandar de novo de propósito é o "Reenviar" da
      // linha, que gera link novo.
      if (recibo && !recibo.confirmadoEm && recibo.enviadoEm && (recibo.canal || recibo.emailNaFilaDesde)) {
        jaEnviados++;
        continue;
      }

      if (!recibo) {
        const tokenNovo = gerarTokenAssinatura();
        recibo = await prisma.reciboContracheque.create({
          data: {
            documentoId: d.id,
            empresaId: d.empresaId,
            colaboradorId: d.colaboradorId,
            competencia: d.competencia!,
            tipoFolha: tipoFolhaDaChave(d.chaveDedupe),
            tokenAssinatura: tokenNovo,
          },
          select: {
            id: true,
            tokenAssinatura: true,
            competencia: true,
            tipoFolha: true,
            confirmadoEm: true,
            enviadoEm: true,
            canal: true,
            emailNaFilaDesde: true,
            colaborador: {
              select: {
                nome: true,
                ativo: true,
                telegramChatId: true,
                email: true,
                empresa: { select: { marca: { select: { nome: true } } } },
              },
            },
          },
        });
      }

      if (recibo.confirmadoEm) {
        jaConfirmados++;
        continue;
      }

      // Sem e-mail não há o que tentar: `enviadoEm` fica vazio de propósito — a
      // linha segue em "não enviados" e entra no próximo envio geral assim que
      // o e-mail for cadastrado.
      if (!recibo.colaborador.email) {
        await prisma.reciboContracheque.update({
          where: { id: recibo.id },
          data: { canal: null, envioErro: AVISO_SEM_EMAIL, enviadoEm: null },
        });
        semCanal++;
        (porEmpresa[d.empresaId] ??= { avisados: 0, semCanal: 0 }).semCanal++;
        continue;
      }

      // Se não tiver token ou estiver reenviando, garante token ativo
      const tokenAssinatura = recibo.tokenAssinatura ?? gerarTokenAssinatura();

      const aviso = await avisarColaborador(
        { ...recibo, colaborador: paraAvisoDeContracheque(recibo.colaborador) },
        tokenAssinatura,
        {
          ehReenvio: false,
          empresaId: d.empresaId,
          marcaNome: recibo.colaborador.empresa.marca.nome,
        },
      );
      await prisma.reciboContracheque.update({
        where: { id: recibo.id },
        data: {
          tokenAssinatura,
          enviadoEm: new Date(),
          enviadoPorNome: usuario.nome,
          canal: aviso.canal,
          envioErro: aviso.erro,
          emailNaFilaDesde: aviso.emailNaFila ? new Date() : null,
          envios: { increment: 1 },
          // Reenvio reseta contadores de erro e desbloqueia
          bloqueadoEm: null,
          tentativasCodigo: 0,
        },
      });

      const conta = (porEmpresa[d.empresaId] ??= { avisados: 0, semCanal: 0 });
      if (aviso.emailNaFila) naFila++;
      if (aviso.canal) {
        avisados++;
        conta.avisados++;
      } else if (!aviso.emailNaFila) {
        semCanal++;
        conta.semCanal++;
      }
    } catch (e) {
      console.error("[contracheques] envio", d.id, e);
      falhas++;
    }
  }

  return { avisados, semCanal, jaConfirmados, falhas, naFila, jaEnviados, porEmpresa };
}
