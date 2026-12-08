// Autenticação do portal do colaborador — sem senha.
//
// Quem autentica é o bot do Telegram: a pessoa já provou quem é quando vinculou
// o chat_id, então pede /portal e recebe, só naquele chat, um link de vida curta
// e uso único. Abrir o link queima o token e troca por uma sessão em cookie.
//
// Nenhum token é guardado em claro — só o SHA-256. Um vazamento do banco não
// pode virar acesso ao portal.
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";

export const COOKIE_SESSAO = "portal_sessao";

/** Vida do link mandado pelo bot. Curto de propósito: é o que trafega no chat. */
export const MINUTOS_VALIDADE_LINK = 15;
/** Vida da sessão depois de aberta — um turno de trabalho. */
export const HORAS_VALIDADE_SESSAO = 12;
/** Errou o CPF esse tanto de vezes, a sessão morre e é preciso pedir outro link. */
export const MAXIMO_TENTATIVAS_CPF = 5;
/** Janela em que pedir /portal de novo devolve o mesmo link, em vez de gerar outro. */
const SEGUNDOS_REAPROVEITA_LINK = 60;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const novoToken = () => randomBytes(32).toString("base64url");

export type ResultadoLink =
  | { ok: true; url: string; expiraEm: Date }
  | { ok: false; motivo: "sem_url_publica" | "link_recente" };

/**
 * Gera o link de entrada de um colaborador. Devolve o token em claro uma única
 * vez — é o que vai na mensagem do bot e nunca mais existe em lugar nenhum.
 */
export async function criarLinkDeAcesso(
  colaboradorId: string,
  canal: "TELEGRAM" | "RH" = "TELEGRAM",
): Promise<ResultadoLink> {
  const base = process.env.NEXT_PUBLIC_APP_URL;
  if (!base) return { ok: false, motivo: "sem_url_publica" };

  const agora = new Date();

  // Toque repetido no /portal (ou update duplicado do Telegram) não pode virar
  // uma fila de links válidos. Como só o hash foi guardado, o link anterior não
  // é recuperável: dentro da janela, o certo é não gerar outro e o chamador
  // avisar que o link já foi enviado.
  const recente = await prisma.portalAcesso.findFirst({
    where: {
      colaboradorId,
      usadoEm: null,
      expiraEm: { gt: agora },
      createdAt: { gt: new Date(agora.getTime() - SEGUNDOS_REAPROVEITA_LINK * 1000) },
    },
    select: { id: true },
  });
  if (recente) return { ok: false, motivo: "link_recente" };

  const token = novoToken();
  const expiraEm = new Date(agora.getTime() + MINUTOS_VALIDADE_LINK * 60 * 1000);

  await prisma.$transaction([
    // Pedir um link novo invalida os anteriores: no máximo um link vivo por vez.
    prisma.portalAcesso.updateMany({
      where: { colaboradorId, usadoEm: null },
      data: { usadoEm: agora },
    }),
    prisma.portalAcesso.create({
      data: { colaboradorId, tokenHash: hash(token), expiraEm, canal },
    }),
  ]);

  return { ok: true, url: `${base}/portal/entrar/${token}`, expiraEm };
}

export type ResultadoEntrada =
  | { ok: true; sessaoToken: string; expiraEm: Date; colaboradorId: string; reabertura?: boolean }
  | { ok: false; motivo: "invalido" | "expirado" | "usado" };

/**
 * Tolerância para o MESMO link aberto de novo logo depois do primeiro uso
 * (O.S. 08/12/2026, item 5). O navegador do Telegram às vezes carrega o
 * endereço duas vezes: a primeira abertura, invisível, gastava o token e
 * criava a sessão; a segunda — a que a pessoa vê — dava "esse link já foi
 * usado". Caso do João Marcelo em 07/12/2026: três links novos, cada um com
 * "Entrou no portal" na auditoria, e ele sem conseguir entrar.
 *
 * Dentro da janela, a reabertura ganha uma sessão nova. A exposição quase não
 * muda: antes do primeiro uso o link já vale 15 minutos para quem o tiver.
 */
const SEGUNDOS_TOLERANCIA_REABERTURA = 120;

/**
 * Este uso do link foi uma ENTRADA de verdade (abriu sessão na hora)? Pedir
 * /portal de novo também marca os links anteriores como usados — esses não
 * podem ser reabertos pela tolerância. A sessão nasce no mesmo instante do
 * consumo; o link só invalidado não tem sessão nenhuma colada no `usadoEm`.
 */
async function foiEntradaRecente(
  acesso: { colaboradorId: string; usadoEm: Date | null },
  agora: Date,
): Promise<boolean> {
  if (!acesso.usadoEm) return false;
  if (agora.getTime() - acesso.usadoEm.getTime() > SEGUNDOS_TOLERANCIA_REABERTURA * 1000) return false;
  const sessao = await prisma.portalSessao.findFirst({
    where: {
      colaboradorId: acesso.colaboradorId,
      createdAt: { gte: acesso.usadoEm, lte: new Date(acesso.usadoEm.getTime() + 10_000) },
    },
    select: { id: true },
  });
  return !!sessao;
}

async function abrirSessao(colaboradorId: string): Promise<{ sessaoToken: string; expiraEm: Date }> {
  const sessaoToken = novoToken();
  const expiraEm = new Date(Date.now() + HORAS_VALIDADE_SESSAO * 60 * 60 * 1000);
  await prisma.portalSessao.create({
    data: { colaboradorId, tokenHash: hash(sessaoToken), expiraEm },
  });
  return { sessaoToken, expiraEm };
}

/**
 * Queima o token de entrada e abre uma sessão. O `updateMany` com
 * `usadoEm: null` é o que garante uso único mesmo se o link for aberto duas
 * vezes ao mesmo tempo (pré-visualização do Telegram, duplo toque). A única
 * exceção é a reabertura logo após a entrada (SEGUNDOS_TOLERANCIA_REABERTURA).
 */
export async function consumirLinkDeAcesso(token: string): Promise<ResultadoEntrada> {
  const agora = new Date();
  const acesso = await prisma.portalAcesso.findUnique({
    where: { tokenHash: hash(token) },
    select: { id: true, colaboradorId: true, expiraEm: true, usadoEm: true },
  });
  if (!acesso) return { ok: false, motivo: "invalido" };

  const reabertura = async (): Promise<ResultadoEntrada> => {
    // Relê: duas aberturas simultâneas chegam aqui com o `usadoEm` da outra.
    const atual = await prisma.portalAcesso.findUnique({
      where: { id: acesso.id },
      select: { colaboradorId: true, usadoEm: true },
    });
    if (atual && (await foiEntradaRecente(atual, agora))) {
      const sessao = await abrirSessao(atual.colaboradorId);
      return { ok: true, ...sessao, colaboradorId: atual.colaboradorId, reabertura: true };
    }
    return { ok: false, motivo: "usado" };
  };

  if (acesso.usadoEm) return reabertura();
  if (acesso.expiraEm < agora) return { ok: false, motivo: "expirado" };

  const { count } = await prisma.portalAcesso.updateMany({
    where: { id: acesso.id, usadoEm: null },
    data: { usadoEm: agora },
  });
  if (count === 0) return reabertura();

  const sessao = await abrirSessao(acesso.colaboradorId);
  return { ok: true, ...sessao, colaboradorId: acesso.colaboradorId };
}

export type SessaoPortal = {
  id: string;
  colaboradorId: string;
  tentativasCpf: number;
  verificado: boolean;
};

/**
 * Recusa de quem abriu o link do bot mas ainda não confirmou o CPF. É o mesmo
 * texto das rotas de arquivo do portal (/api/portal/...).
 *
 * 25/11/2026: a auditoria achou actions do portal que gravavam (cadastro,
 * documento, ciência, recebimento, mensagem, demanda) conferindo só se havia
 * sessão — quem barrava o CPF era a página. Link de uso único vazado (print do
 * chat, celular emprestado) bastava para gravar em nome da pessoa. Toda action
 * que grava confere `sessao.verificado` e devolve esta mensagem.
 */
export const ERRO_CPF_NAO_CONFIRMADO = "Confirme seu CPF no portal.";

/** Lê a sessão do cookie. `null` quando não há, expirou ou foi encerrada. */
export async function lerSessaoPortal(): Promise<SessaoPortal | null> {
  const cookie = (await cookies()).get(COOKIE_SESSAO)?.value;
  if (!cookie) return null;

  const sessao = await prisma.portalSessao.findUnique({
    where: { tokenHash: hash(cookie) },
    select: {
      id: true,
      colaboradorId: true,
      expiraEm: true,
      encerradaEm: true,
      tentativasCpf: true,
      colaborador: { select: { ativo: true, portalVerificadoEm: true } },
    },
  });
  if (!sessao || sessao.encerradaEm || sessao.expiraEm < new Date()) return null;
  // Desligou ou foi desativado: o acesso cai junto.
  if (!sessao.colaborador.ativo) return null;

  return {
    id: sessao.id,
    colaboradorId: sessao.colaboradorId,
    tentativasCpf: sessao.tentativasCpf,
    verificado: sessao.colaborador.portalVerificadoEm !== null,
  };
}

export async function encerrarSessaoPortal(sessaoId?: string): Promise<void> {
  const jar = await cookies();
  const cookie = jar.get(COOKIE_SESSAO)?.value;
  if (sessaoId) {
    await prisma.portalSessao.updateMany({
      where: { id: sessaoId, encerradaEm: null },
      data: { encerradaEm: new Date() },
    });
  } else if (cookie) {
    await prisma.portalSessao.updateMany({
      where: { tokenHash: hash(cookie), encerradaEm: null },
      data: { encerradaEm: new Date() },
    });
  }
  jar.delete(COOKIE_SESSAO);
}

export async function definirCookieDeSessao(token: string, expiraEm: Date): Promise<void> {
  (await cookies()).set(COOKIE_SESSAO, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    expires: expiraEm,
    path: "/",
  });
}

/**
 * Compara CPF em tempo constante. Exagero? Não custa nada, e aqui o que se
 * compara é o segredo que libera salário e documentos.
 */
export function cpfConfere(informado: string, cadastrado: string | null): boolean {
  const a = Buffer.from((informado || "").replace(/\D/g, ""));
  const b = Buffer.from(cadastrado ?? "");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
