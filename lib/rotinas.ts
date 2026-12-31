// As rotinas automáticas do sistema num lugar só (v1.226.0, pedido do CEO em
// 13/12/2026: "juntar as rotinas automáticas num agendador só").
//
// Até aqui eram 16 entradas soltas no vercel.json, cada uma numa rota, e
// ninguém sabia se uma delas tinha parado: a Vercel chama, a rota responde, e
// o resultado ia só para o log da plataforma. Esta é a 1ª etapa do agendador
// único: o CATÁLOGO (o que cada rotina faz, quando roda, de quanto em quanto
// tempo tem de ser chamada) e o REGISTRO de cada execução (lib/rotinas-registro.ts),
// com a tela /admin/rotinas. A 2ª etapa — trocar as chamadas soltas por um
// agendador que roda tudo em fila, com prioridade no limite diário de e-mail —
// depende do que este registro medir: a soma das durações tem de caber no
// tempo de uma função, e hoje ninguém sabe quanto cada rotina leva.
//
// Puro: nada de banco aqui (o teste roda sem Postgres).

export type Rotina = {
  rotulo: string;
  /** Uma linha, na língua de quem usa o sistema. */
  oQueFaz: string;
  /** Quando a Vercel chama a rota (o vercel.json, em texto). */
  quando: string;
  /**
   * Maior intervalo normal entre duas chamadas, em horas, com folga. Passou
   * disto sem chamada nenhuma = rotina parada. null = sem agendamento.
   */
  esperaNoMaximoHoras: number | null;
  /** Agendada FORA da Vercel (ex.: GitHub Actions) — a tela não a trata como parada. */
  agendaExterna?: string;
};

// "A cada 15 min, 07h–19h" é o desenho dos crons de comunicação: a rota é
// chamada sempre e só trabalha no horário configurado na tela Lembretes
// (lib/cron-horario.ts). Da última chamada da noite (19h45) à primeira da
// manhã (07h00) são 11h15 — daí as 12h.
const A_CADA_15_MIN = "A cada 15 min, das 07h às 19h45 (trabalha só no horário da tela Lembretes)";

export const ROTINAS = {
  "alertas-rh": {
    rotulo: "Alertas de RH e relatório mensal",
    oQueFaz: "Detecta desligamentos concentrados, planos vencidos e taxa de resposta baixa; no início do mês manda o e-mail gerencial. Também avisa o RH do período de férias que fechou, das análises a revisar e, no 1º dia útil, do resumo do mês.",
    quando: A_CADA_15_MIN,
    esperaNoMaximoHoras: 12,
  },
  "enviar-convites": {
    rotulo: "Convites de pesquisa",
    oQueFaz: "Envia os convites pendentes das pesquisas ativas (a primeira leva sai na ativação), respeitando o limite diário de e-mail.",
    quando: A_CADA_15_MIN,
    esperaNoMaximoHoras: 12,
  },
  "lembrete-pesquisa": {
    rotulo: "Lembrete de pesquisa",
    oQueFaz: "Reenvia o convite a cada 4 dias para quem ainda não respondeu a pesquisa ativa.",
    quando: A_CADA_15_MIN,
    esperaNoMaximoHoras: 12,
  },
  "lembrete-portal": {
    rotulo: "Lembrete do portal do colaborador",
    oQueFaz: "Lembra o colaborador de criar o acesso ao portal.",
    quando: A_CADA_15_MIN,
    esperaNoMaximoHoras: 12,
  },
  "cobranca-rh-pendencias": {
    rotulo: "Cobrança de pendências do RH",
    oQueFaz: "Manda ao RH a fila de pendências do dia.",
    quando: A_CADA_15_MIN,
    esperaNoMaximoHoras: 12,
  },
  "cobranca-cadastro": {
    rotulo: "Cobrança de cadastro do colaborador",
    oQueFaz: "Cobra do colaborador os dados que faltam na ficha (nasce desligada; liga na tela Lembretes).",
    quando: A_CADA_15_MIN,
    esperaNoMaximoHoras: 12,
  },
  "avisos-gestor": {
    rotulo: "Avisos ao gestor",
    oQueFaz: "Avisa o gestor do que vence no time (nasce desligado; liga na tela Lembretes).",
    quando: A_CADA_15_MIN,
    esperaNoMaximoHoras: 12,
  },
  "lembrete-contracheque": {
    rotulo: "Cobrança de contracheques",
    oQueFaz: "Cobra a assinatura dos contracheques pendentes.",
    quando: A_CADA_15_MIN,
    esperaNoMaximoHoras: 12,
  },
  "fila-email-contracheque": {
    rotulo: "Fila de e-mail dos contracheques",
    oQueFaz: "Envia aos poucos os e-mails de contracheque que ficaram na fila pelo limite diário.",
    quando: "A cada 15 min, das 07h às 19h45",
    esperaNoMaximoHoras: 12,
  },
  "gestao-ciclo-pesquisas": {
    rotulo: "Ciclo das pesquisas",
    oQueFaz: "Abre e fecha as pesquisas na data marcada.",
    quando: "Todo dia, 08h45",
    esperaNoMaximoHoras: 26,
  },
  "pendencias-processos": {
    rotulo: "Pendências de processos",
    oQueFaz: "Recalcula as pendências da Central de Processos (contratos, prazos).",
    quando: "Todo dia, 06h20",
    esperaNoMaximoHoras: 26,
  },
  "demandas-cobranca": {
    rotulo: "Cobrança das Delegações",
    oQueFaz: "Cobra pelo Telegram as demandas delegadas que estão vencendo ou vencidas.",
    quando: "De hora em hora",
    esperaNoMaximoHoras: 2,
  },
  "demandas-aceite": {
    rotulo: "Aceite das Delegações",
    oQueFaz: "Lembra quem recebeu uma demanda e ainda não aceitou.",
    quando: "06h, 10h, 14h e 18h",
    esperaNoMaximoHoras: 13,
  },
  "demandas-digest": {
    rotulo: "Resumo das Delegações",
    oQueFaz: "Manda a quem delegou o resumo do que andou e do que parou.",
    quando: "07h e 18h",
    esperaNoMaximoHoras: 14,
  },
  "demandas-relatorio-semanal": {
    rotulo: "Relatório semanal das Delegações",
    oQueFaz: "Relatório da semana de entregas por pessoa.",
    quando: "Segunda-feira, 08h",
    esperaNoMaximoHoras: 8 * 24,
  },
  "foto-mensal": {
    rotulo: "Foto mensal do quadro",
    oQueFaz: "Fotografa o quadro do mês que fechou (base dos indicadores históricos).",
    quando: "Dias 5 a 9 de cada mês, 03h30",
    esperaNoMaximoHoras: 28 * 24,
  },
  "backup-db": {
    rotulo: "Backup do banco",
    oQueFaz: "Gera a cópia do banco e guarda no Backblaze.",
    // A rota chama o programa pg_dump, que não existe nas funções da Vercel —
    // por isso nunca esteve no vercel.json (achado de 13/12/2026). Desde a
    // v1.226.1 o backup roda pelo GitHub Actions (.github/workflows/backup-banco.yml),
    // e o resultado fica no histórico de execuções do GitHub, não aqui.
    quando: "Todo dia, 06h00, pelo GitHub Actions",
    esperaNoMaximoHoras: null,
    agendaExterna: "GitHub Actions — workflow \"Backup diário do banco\"",
  },
} as const satisfies Record<string, Rotina>;

export type ChaveRotina = keyof typeof ROTINAS;

export const CHAVES_ROTINAS = Object.keys(ROTINAS) as ChaveRotina[];

export function ehChaveRotina(v: string): v is ChaveRotina {
  return v in ROTINAS;
}

/** Caminho da rota de cada rotina — o que vai no vercel.json. */
export const caminhoDaRotina = (chave: ChaveRotina) => `/api/cron/${chave}`;

export type SituacaoExecucao = "OK" | "PULADA" | "ERRO";

/**
 * O que a resposta da rota diz da execução. 401 (chamada sem o segredo) nem
 * entra aqui — quem chama decide não registrar. Corpo com `pulado: true` é a
 * rota que olhou o relógio e não era a hora (lib/cron-horario.ts).
 */
export function classificarResposta(status: number, corpo: unknown): SituacaoExecucao {
  if (status >= 400) return "ERRO";
  if (corpo && typeof corpo === "object" && (corpo as { pulado?: unknown }).pulado === true) return "PULADA";
  if (corpo && typeof corpo === "object" && (corpo as { ok?: unknown }).ok === false) return "ERRO";
  return "OK";
}

/** Texto curto do corpo para a tela: o resultado (contagens) ou a mensagem de erro. */
export function resumirCorpo(corpo: unknown, max = 400): string | null {
  if (corpo === null || corpo === undefined) return null;
  let texto: string;
  try {
    texto = typeof corpo === "string" ? corpo : JSON.stringify(corpo);
  } catch {
    return null;
  }
  return texto.length > max ? `${texto.slice(0, max - 1)}…` : texto;
}

export function mensagemDeErro(corpo: unknown): string | null {
  if (!corpo || typeof corpo !== "object") return null;
  const c = corpo as { error?: unknown; erro?: unknown; mensagem?: unknown };
  const m = c.error ?? c.erro ?? c.mensagem;
  return typeof m === "string" ? m.slice(0, 300) : null;
}

export type SaudeDaRotina = "EM_DIA" | "PARADA" | "COM_ERRO" | "SEM_AGENDA" | "EXTERNA" | "SEM_REGISTRO";

/**
 * Como a tela mostra a rotina:
 * - SEM_AGENDA: não está no vercel.json (não roda);
 * - EXTERNA: roda fora da Vercel (GitHub Actions) — acompanhada lá;
 * - SEM_REGISTRO: o registro ainda não viu chamada nenhuma (acabou de entrar);
 * - PARADA: passou do intervalo máximo sem ser chamada;
 * - COM_ERRO: a última execução de verdade terminou em erro;
 * - EM_DIA: o resto.
 */
export function saudeDaRotina(
  rotina: Pick<Rotina, "esperaNoMaximoHoras" | "agendaExterna">,
  estado: { ultimaChamadaEm: Date; ultimaSituacao: string | null } | null,
  agora: Date,
): SaudeDaRotina {
  if (rotina.esperaNoMaximoHoras === null) return rotina.agendaExterna ? "EXTERNA" : "SEM_AGENDA";
  if (!estado) return "SEM_REGISTRO";
  if (agora.getTime() - estado.ultimaChamadaEm.getTime() > rotina.esperaNoMaximoHoras * 3600 * 1000) return "PARADA";
  if (estado.ultimaSituacao === "ERRO") return "COM_ERRO";
  return "EM_DIA";
}
