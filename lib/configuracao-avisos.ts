// Preferências de aviso de Configuração → Lembretes que não são horário
// (v1.233.0). Uma linha por chave em ConfiguracaoAviso; sem linha, vale o
// padrão daqui.
import { prisma } from "@/lib/prisma";
import { FAIXAS_FERIAS_PADRAO, type FaixasFerias } from "@/lib/ferias-faixas";

/** Decisões do RH que podem avisar o colaborador pelo Telegram. */
export const TIPOS_AVISO_DECISAO = [
  {
    tipo: "ferias",
    label: "Férias",
    descricao: "Aprovada, reprovada ou cancelada.",
    // O RH comunica férias pessoalmente (O.S. 31/12/2026).
    padrao: false,
  },
  {
    tipo: "documentos",
    label: "Documentos",
    descricao: "Documento devolvido, com o motivo e o pedido de reenvio.",
    // O único que já avisava antes desta tela.
    padrao: true,
  },
  {
    tipo: "ausencias",
    label: "Ausências",
    descricao: "Atestado ou ausência aceita ou recusada.",
    // Ponto e ausência não avisavam: ligar é decisão do RH, não efeito do deploy.
    padrao: false,
  },
  {
    tipo: "ponto",
    label: "Ponto",
    descricao: "Ajuste de ponto aprovado ou rejeitado.",
    padrao: false,
  },
] as const;

export type TipoAvisoDecisao = (typeof TIPOS_AVISO_DECISAO)[number]["tipo"];
export type AvisosDeDecisao = Record<TipoAvisoDecisao, boolean>;

export type AvisosFeriasRH = { fechamento: boolean; resumoMensal: boolean };

const chaveDecisao = (tipo: TipoAvisoDecisao) => `decisao:${tipo}`;
export const CHAVES_CONFIG = {
  decisao: chaveDecisao,
  faixas: "ferias:faixas",
  fechamento: "ferias:aviso-fechamento",
  resumoMensal: "ferias:resumo-mensal",
} as const;

async function ler(chaves: string[]): Promise<Map<string, string>> {
  const linhas = await prisma.configuracaoAviso.findMany({ where: { chave: { in: chaves } } });
  return new Map(linhas.map((l) => [l.chave, l.valor]));
}

export async function avisosDeDecisao(): Promise<AvisosDeDecisao> {
  const linhas = await ler(TIPOS_AVISO_DECISAO.map((t) => chaveDecisao(t.tipo)));
  return Object.fromEntries(
    TIPOS_AVISO_DECISAO.map((t) => {
      const v = linhas.get(chaveDecisao(t.tipo));
      return [t.tipo, v === undefined ? t.padrao : v === "sim"];
    }),
  ) as AvisosDeDecisao;
}

export async function faixasDeFerias(): Promise<FaixasFerias> {
  const v = (await ler([CHAVES_CONFIG.faixas])).get(CHAVES_CONFIG.faixas);
  const n = (v ?? "").split("/").map(Number);
  return n.length === 3 && n.every((x) => Number.isInteger(x) && x > 0)
    ? { planejar: n[0], programar: n[1], urgente: n[2] }
    : FAIXAS_FERIAS_PADRAO;
}

export async function avisosFeriasRH(): Promise<AvisosFeriasRH> {
  const l = await ler([CHAVES_CONFIG.fechamento, CHAVES_CONFIG.resumoMensal]);
  return {
    fechamento: l.get(CHAVES_CONFIG.fechamento) !== "nao",
    resumoMensal: l.get(CHAVES_CONFIG.resumoMensal) !== "nao",
  };
}
