// Link de vínculo do Telegram (O.S. 08/12/2026, item 4).
//
// O Telegram não deixa um bot mandar a primeira mensagem para ninguém, e o
// chat_id não se descobre pelo telefone — por isso a ficha não pode ser
// "vinculada pelo número". O que dá para encurtar é o caminho da pessoa: o RH
// copia na ficha um link individual (t.me/<bot>?start=<código>) e manda por
// WhatsApp; a pessoa toca no link, toca em "Iniciar" e o bot já sabe de QUAL
// ficha se trata — sem compartilhar contato, sem digitar CPF.
//
// O código é assinado (HMAC) e não guarda nada no banco: carrega o id da ficha
// e a validade, e só o servidor consegue gerar um que confira. Quem tem o link
// consegue vincular o PRÓPRIO Telegram àquela ficha — por isso ele vale poucos
// dias e as guardas do webhook continuam valendo (ficha que já tem Telegram
// não troca de dono, chat que já é de outra pessoa não é tomado).
//
// Formato (cabe nos 64 caracteres [A-Za-z0-9_-] do parâmetro start):
//   v_<colaboradorId>_<expiraEm em segundos, base36>_<assinatura>
import { createHmac, timingSafeEqual } from "node:crypto";
import { BOT_DO_RH } from "@/lib/bot-do-rh";

/** Validade do link de vínculo. Dá tempo de a pessoa ver a mensagem no fim de semana. */
export const DIAS_VALIDADE_LINK_VINCULO = 7;

const PREFIXO = "v";
const TAMANHO_ASSINATURA = 16;
const ROTULO = "rh-telegram-vinculo";

function chave(segredoBruto?: string): string {
  const segredo = segredoBruto ?? process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
  // Falha fechada: sem segredo não há como assinar, e um segredo de reserva
  // escrito no código deixaria qualquer leitor do repositório forjar links.
  if (!segredo) throw new Error("AUTH_SECRET ausente — o link de vínculo do Telegram não pode ser assinado.");
  return createHmac("sha256", segredo).update(ROTULO).digest("base64url");
}

function assinar(colaboradorId: string, expira36: string, segredoBruto?: string): string {
  return createHmac("sha256", chave(segredoBruto))
    .update(`${colaboradorId}:${expira36}`)
    .digest("base64url")
    .slice(0, TAMANHO_ASSINATURA);
}

/** O código que vai no `?start=` do link. */
export function gerarCodigoVinculo(colaboradorId: string, agora = new Date(), segredoBruto?: string): string {
  if (!/^[a-z0-9]+$/i.test(colaboradorId)) throw new Error("Id de colaborador fora do formato esperado.");
  const expira = Math.floor(agora.getTime() / 1000) + DIAS_VALIDADE_LINK_VINCULO * 24 * 60 * 60;
  const expira36 = expira.toString(36);
  return `${PREFIXO}_${colaboradorId}_${expira36}_${assinar(colaboradorId, expira36, segredoBruto)}`;
}

/** O endereço completo para o RH copiar e mandar ao colaborador. */
export function urlDeVinculo(codigo: string): string {
  return `https://t.me/${BOT_DO_RH.replace(/^@/, "")}?start=${codigo}`;
}

export type ResultadoCodigoVinculo =
  | { ok: true; colaboradorId: string }
  | { ok: false; motivo: "invalido" | "expirado" };

/** Confere o código recebido no `/start <código>`. Nunca lança. */
export function conferirCodigoVinculo(
  codigo: string,
  agora = new Date(),
  segredoBruto?: string,
): ResultadoCodigoVinculo {
  const partes = (codigo ?? "").trim().split("_");
  if (partes.length < 4 || partes[0] !== PREFIXO) return { ok: false, motivo: "invalido" };
  const [, colaboradorId, expira36, ...resto] = partes;
  // A assinatura em base64url pode conter "_" — o que sobra é ela inteira.
  const assinatura = resto.join("_");
  if (!/^[a-z0-9]+$/i.test(colaboradorId) || !/^[0-9a-z]+$/.test(expira36)) {
    return { ok: false, motivo: "invalido" };
  }

  let esperada: string;
  try {
    esperada = assinar(colaboradorId, expira36, segredoBruto);
  } catch {
    return { ok: false, motivo: "invalido" };
  }
  const a = Buffer.from(assinatura);
  const b = Buffer.from(esperada);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, motivo: "invalido" };

  const expira = parseInt(expira36, 36);
  if (!Number.isFinite(expira) || expira * 1000 < agora.getTime()) return { ok: false, motivo: "expirado" };

  return { ok: true, colaboradorId };
}

export const MSG_CHAT_ID_PARECE_TELEFONE =
  "Isso parece um número de telefone, não um Chat ID do Telegram. O Chat ID não se descobre pelo telefone — " +
  "use o link de vínculo da ficha (Ações › Link de vínculo do Telegram) e mande para o colaborador tocar.";

/**
 * Telefone colado no campo "Chat ID do Telegram" (O.S. 08/12/2026, item 4).
 *
 * O chat_id é um número interno do Telegram; telefone ali nunca funciona — o
 * envio falha em silêncio semanas depois ("chat not found"). Recusa o que tem
 * cara de telefone: formatação (+, espaço, parêntese, traço), ou o desenho de um
 * celular brasileiro (DDD + 9 dígitos, com ou sem o 55 na frente).
 *
 * Devolve a mensagem de erro, ou null quando o valor pode ser um chat_id.
 */
export function erroChatIdDoTelegram(valor: string): string | null {
  const v = (valor ?? "").trim();
  if (!v) return null;
  if (/[+()\s.]/.test(v) || /\d-\d/.test(v)) return MSG_CHAT_ID_PARECE_TELEFONE;
  // Chat privado é positivo; grupo/canal é negativo — ficha de colaborador é sempre chat privado.
  if (!/^\d+$/.test(v)) return "O Chat ID do Telegram tem só números.";
  if (v.length < 5) return "Chat ID curto demais — confira o número.";
  // Celular com DDD (11 dígitos, o 3º é 9) ou qualquer número com o 55 na
  // frente (12–13 dígitos). Fixo com DDD (10 dígitos) NÃO entra no padrão de
  // propósito: tem o mesmo tamanho dos chat_ids de hoje (ex.: 7123456789) e
  // recusaria vínculos verdadeiros — esse caso é pego pela comparação com o
  // telefone da própria ficha (`ehOTelefoneDaFicha`).
  if (/^[1-9][1-9]9\d{8}$/.test(v) || /^55[1-9][1-9]\d{8,9}$/.test(v)) return MSG_CHAT_ID_PARECE_TELEFONE;
  if (v.length > 15) return "Chat ID longo demais — confira o número.";
  return null;
}

/** O valor digitado é o telefone cadastrado na própria ficha (últimos 8 dígitos)? */
export function ehOTelefoneDaFicha(valor: string, telefoneDaFicha: string | null | undefined): boolean {
  const v = (valor ?? "").replace(/\D/g, "");
  const t = (telefoneDaFicha ?? "").replace(/\D/g, "");
  return v.length >= 8 && t.length >= 8 && v.slice(-8) === t.slice(-8);
}
