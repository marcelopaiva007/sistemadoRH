// Régua de cobrança — fase 5 do roadmap de 02/08/2026 (seed: chave
// "regua_cobranca", 11 passos de dia -3 a dia 45, ancorados no lançamento da
// campanha). Só os passos com canal que este sistema sabe entregar e que são
// disparo de mensagem (não reunião/dashboard/ranking):
//
//   dia 3  — LEMBRETE_1 (com placar de quantos já responderam)
//   dia 7  — LEMBRETE_2 (reforça anonimato)
//   dia 13 — ULTIMO_AVISO
//   dia 15 — ENCERRAMENTO
//
// Fora, de propósito: dia -3 (precisa de "data de início agendada", que
// `ativarAgendadas()` documenta não existir ainda), dia 5/20/30 (ranking de
// gestores, link de dashboard, reunião presencial — não são envio de
// mensagem), dia 10 "cobrança de gestor por área abaixo de 60%" — já coberto,
// de forma contínua em vez de só num dia fixo, pelo alerta AL08
// (lib/alertas.ts). Canais mural/whatsapp/reunião não existem neste sistema
// (só Telegram e e-mail).
//
// CLIMA migrou pra cá em 02/08/2026 (aprovado pelo Marcelo): antes tinha
// lembrete/encerramento próprios (lembrete-pesquisa: 3 lembretes a cada 5
// dias; `encerrarVencidas` em lib/pesquisa-ciclo.ts: fechava em 30 dias,
// condicional a resposta recente). Isso muda o timing pra campanhas que
// estejam no ar — dia 15 fecha incondicionalmente, mais cedo que os 30 dias
// de antes. `encerrarVencidas` fica no código mas vira inerte pra CLIMA: uma
// pesquisa nunca mais chega aos 30 dias ainda ACTIVE, porque a régua já
// fechou no dia 15.
import { prisma, type Cliente } from "@/lib/prisma";

export const MODELOS_COM_REGUA_NOVA = ["NR01", "P05-ENPS", "CLIMA"];

// 14/12/2026 (Marcelo): os lembretes de dia fixo (3/7/13) saíram daqui. A
// recobrança agora é uma só para todos os modelos — reenvio a cada 4 dias do
// último contato com a pessoa, no cron lembrete-pesquisa. A régua ficou só
// com o encerramento no dia 15. `lembretesEnviados` segue no resultado (sempre
// 0) para não quebrar quem lê o JSON do cron.
const DIA_ENCERRAMENTO = 15;

function diasDesde(inicio: Date, hoje: Date): number {
  const inicioDia = new Date(inicio);
  inicioDia.setHours(0, 0, 0, 0);
  const hojeDia = new Date(hoje);
  hojeDia.setHours(0, 0, 0, 0);
  return Math.round((hojeDia.getTime() - inicioDia.getTime()) / (24 * 60 * 60 * 1000));
}

export type ResultadoRegua = { avaliadas: number; lembretesEnviados: number; encerradas: number; erros: number };

/**
 * Roda 1×/dia. Para cada pesquisa ACTIVE dos tipos cobertos, calcula dias
 * desde `iniciadaEm` e dispara o passo do dia (se houver) e fecha a pesquisa
 * a partir do dia 15 — fechar é idempotente (checa `status: ACTIVE` de
 * novo), diferente do lembrete, que só faz sentido no dia exato.
 */
/**
 * @param apenas  Restringe a régua a estas pesquisas. Existe para o smoke:
 *   sem isso ele chamava a função sobre a base inteira e MANDAVA LEMBRETE DE
 *   VERDADE para colaborador real — 15 e-mails saíram assim em 04/08/2026,
 *   antes da hora do cron, só porque alguém rodou o teste. Em produção o
 *   parâmetro é omitido e o comportamento é o de sempre.
 */
export async function executarReguaCobranca(
  cliente: Cliente = prisma,
  hoje: Date = new Date(),
  apenas?: string[],
): Promise<ResultadoRegua> {
  const pesquisasAtivas = await cliente.pesquisa.findMany({
    where: {
      status: "ACTIVE",
      modelo: { in: MODELOS_COM_REGUA_NOVA },
      iniciadaEm: { not: null },
      ...(apenas ? { id: { in: apenas } } : {}),
    },
    select: { id: true, titulo: true, iniciadaEm: true },
  });

  const lembretesEnviados = 0;
  let encerradas = 0;
  const erros = 0;

  for (const pesquisa of pesquisasAtivas) {
    const dias = diasDesde(pesquisa.iniciadaEm!, hoje);

    if (dias >= DIA_ENCERRAMENTO) {
      await cliente.pesquisa.update({
        where: { id: pesquisa.id },
        data: { status: "FINISHED", encerradaEm: hoje },
      });
      encerradas++;
    }
  }

  return { avaliadas: pesquisasAtivas.length, lembretesEnviados, encerradas, erros };
}
