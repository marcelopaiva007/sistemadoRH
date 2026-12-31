// Texto do convite da avaliação de desempenho (Telegram) — v1.233.0.
//
// Saiu de lib/actions/rh-avaliacao.ts porque arquivo "use server" só exporta
// action assíncrona, e o texto precisa de teste: ele citava "1º semestre" fixo
// e ia errado em todo ciclo do segundo semestre. O período agora vem do ciclo.

/** Primeiro nome, capitalizado — a base veio do elleven em CAIXA ALTA. */
const primeiroNome = (nome: string) =>
  nome.trim().split(/\s+/)[0].toLowerCase().replace(/^./, (c) => c.toUpperCase());

/**
 * O período entra no meio da frase ("avaliação de desempenho do ..."), então o
 * artigo que a pessoa digitar no começo é retirado para não sair "do do".
 */
export function normalizarPeriodoAvaliado(
  valor: FormDataEntryValue | string | null | undefined,
): { ok: true; valor: string } | { ok: false; error: string } {
  const limpo = String(valor ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(do|da|o|a)\s+/i, "")
    .slice(0, 60);
  if (limpo.length < 4) {
    return { ok: false, error: "Informe o período avaliado (ex.: \"2º semestre de 2026\")." };
  }
  return { ok: true, valor: limpo };
}

export function textoConviteAvaliacao(params: {
  nome: string;
  marca: string;
  aFazer: number;
  temEquipe: boolean;
  /** Ex.: "2º semestre de 2026". */
  periodo: string;
  prazo: string;
}): string {
  const { nome, marca, aFazer, temEquipe, periodo, prazo } = params;
  const passos =
    "1. Me mande /portal\n" +
    "2. Abra o link que eu te enviar\n" +
    "3. Toque na aba Avaliação";

  if (temEquipe) {
    return (
      `Oi, ${primeiroNome(nome)}! 👋\n\n` +
      `A avaliação de desempenho do ${periodo} está aberta. Você avalia a sua equipe, ` +
      "além da sua própria autoavaliação.\n\n" +
      `${passos}\n\n` +
      "Confira se a sua equipe está completa: no alto da aba, em \"Quem mais você avalia?\", " +
      "busque pelo nome e toque em Incluir para cada pessoa que faltar — mesmo de outra " +
      "empresa do grupo. Quem você incluir passa a responder também a própria autoavaliação.\n\n" +
      `Hoje são ${aFazer} avaliação(ões) na sua lista. São 6 notas de 1 a 5 e três campos ` +
      "para escrever, cerca de 3 minutos cada. Dá para responder aos poucos.\n\n" +
      `Prazo: ${prazo}.\n\n` +
      "O que você escrever vira a base da conversa de feedback com cada um.\n\n" +
      `RH — ${marca}`
    );
  }

  return (
    `Oi, ${primeiroNome(nome)}! 👋\n\n` +
    `A avaliação de desempenho do ${periodo} está aberta e a sua autoavaliação está esperando ` +
    "você.\n\n" +
    "São 6 notas de 1 a 5 e três campos para escrever. Leva 3 minutos.\n\n" +
    `${passos}\n\n` +
    `Prazo: ${prazo}.\n\n` +
    "Sua resposta vai para o seu gestor e para o RH — não é anônima. É o seu espaço de dizer " +
    "como foi esse período do seu ponto de vista, antes que alguém diga por você.\n\n" +
    `RH — ${marca}`
  );
}
