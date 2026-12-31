// Aviso ao colaborador de uma decisão do RH (v1.233.0).
//
// Um lugar só para a pergunta "esta decisão avisa a pessoa?": o tipo precisa
// estar ligado em Configuração → Lembretes E o RH não pode ter marcado "Não
// avisar o colaborador" naquela decisão. Só Telegram — nunca vira e-mail.
import { prisma } from "@/lib/prisma";
import { sendTelegramMessage } from "@/lib/telegram";
import { avisosDeDecisao, type TipoAvisoDecisao } from "@/lib/configuracao-avisos";

const primeiroNome = (nome: string) =>
  (nome.split(" ")[0] ?? "").toLowerCase().replace(/^\p{L}/u, (c) => c.toUpperCase());

/**
 * Devolve se a mensagem saiu. Nunca lança: a decisão já foi gravada, e falha de
 * aviso não pode parecer falha da decisão.
 */
export async function avisarDecisao(p: {
  tipo: TipoAvisoDecisao;
  colaboradorId: string;
  /** A caixa "Não avisar o colaborador" desta decisão. */
  naoAvisar?: boolean;
  texto: string;
}): Promise<boolean> {
  try {
    if (p.naoAvisar) return false;
    if (!(await avisosDeDecisao())[p.tipo]) return false;
    const c = await prisma.colaborador.findUnique({
      where: { id: p.colaboradorId },
      select: {
        nome: true,
        ativo: true,
        telegramChatId: true,
        empresa: { select: { marca: { select: { nome: true } } } },
      },
    });
    if (!c?.ativo || !c.telegramChatId) return false;
    const r = await sendTelegramMessage(
      c.telegramChatId,
      `Olá, ${primeiroNome(c.nome)}! ${p.texto}\n\nRH — ${c.empresa.marca.nome}`,
    );
    return r.ok;
  } catch (e) {
    console.error("[avisos-decisao] falha ao avisar", p.tipo, e);
    return false;
  }
}
