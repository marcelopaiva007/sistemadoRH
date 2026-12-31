// Duração de um abono ou ausência: dia inteiro, meio período ou horário
// (v1.233.0). Declaração de comparecimento e atestado de meio expediente cobrem
// horas, não o dia. Funções puras — usadas pela tela, pelas actions e pelo
// relatório de horas do ponto.

export const PERIODOS_ABONO = [
  { value: "INTEIRO", label: "Dia(s) inteiro(s)" },
  { value: "MANHA", label: "Manhã" },
  { value: "TARDE", label: "Tarde" },
  { value: "HORARIO", label: "Horário específico" },
] as const;

/**
 * Na ausência, `periodo` nulo = dia(s) inteiro(s): é o que todo registro antigo
 * diz. No Tratamento de Ponto o nulo é registro ANTERIOR à v1.233.0, quando não
 * se informava quanto do dia o abono cobria — os novos gravam "INTEIRO".
 */
export type Duracao = { periodo: string | null; horaInicio: string | null; horaFim: string | null };

export const DIA_INTEIRO: Duracao = { periodo: null, horaInicio: null, horaFim: null };

/**
 * Meio período sem horário digitado. O sistema não liga a pessoa a uma jornada,
 * então vale o expediente de referência do painel do ponto (8h às 18h, com 2 h
 * de almoço): 4 horas de cada lado. Quem precisa de outra conta usa o horário.
 */
const MEIO_PERIODO: Record<string, [number, number]> = {
  MANHA: [8 * 60, 12 * 60],
  TARDE: [14 * 60, 18 * 60],
};

const HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;
const emMinutos = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Valida o que veio do formulário. Parcial só existe dentro de UM dia. */
export function lerDuracao(
  entrada: { periodo?: unknown; horaInicio?: unknown; horaFim?: unknown },
  umDiaSo: boolean,
): { ok: true; duracao: Duracao } | { ok: false; error: string } {
  const periodo = String(entrada.periodo ?? "").trim() || "INTEIRO";
  if (periodo === "INTEIRO") return { ok: true, duracao: DIA_INTEIRO };
  if (!PERIODOS_ABONO.some((p) => p.value === periodo)) return { ok: false, error: "Período inválido." };
  if (!umDiaSo) {
    return { ok: false, error: "Meio período e horário valem para um dia só — deixe início e fim na mesma data." };
  }
  if (periodo !== "HORARIO") return { ok: true, duracao: { periodo, horaInicio: null, horaFim: null } };

  const horaInicio = String(entrada.horaInicio ?? "").trim();
  const horaFim = String(entrada.horaFim ?? "").trim();
  if (!HORA.test(horaInicio) || !HORA.test(horaFim)) {
    return { ok: false, error: "Informe o horário de início e de fim (HH:mm)." };
  }
  if (emMinutos(horaFim) <= emMinutos(horaInicio)) {
    return { ok: false, error: "O horário de fim precisa ser depois do de início." };
  }
  return { ok: true, duracao: { periodo, horaInicio, horaFim } };
}

export const ehParcial = (d: Pick<Duracao, "periodo">): boolean => !!d.periodo && d.periodo !== "INTEIRO";

/** Início e fim em minutos do dia; null = dia inteiro. */
export function intervaloDaDuracao(d: Duracao): [number, number] | null {
  if (!ehParcial(d)) return null;
  if (d.periodo === "HORARIO") {
    return d.horaInicio && d.horaFim ? [emMinutos(d.horaInicio), emMinutos(d.horaFim)] : null;
  }
  return MEIO_PERIODO[d.periodo ?? ""] ?? null;
}

const horas = (min: number) => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, "0")}`;
};

/** "14:00 às 17:00 (3h)", "manhã (4h)" ou "2 dia(s)" — o que toda tela mostra. */
export function rotuloDuracao(d: Duracao, dias?: number): string {
  const i = intervaloDaDuracao(d);
  if (!i) return dias === undefined ? "dia inteiro" : `${dias} dia(s)`;
  const total = horas(i[1] - i[0]);
  return d.periodo === "HORARIO"
    ? `${d.horaInicio} às ${d.horaFim} (${total})`
    : `${d.periodo === "MANHA" ? "manhã" : "tarde"} (${total})`;
}

/**
 * Duas durações no MESMO dia se chocam? Dia inteiro choca com tudo; a manhã não
 * impede a tarde. A manhã vai até as 13h e a tarde começa nela — aqui a pergunta
 * é "é o mesmo pedaço do dia?", não quantas horas abona.
 */
export function duracoesSeChocam(a: Duracao, b: Duracao): boolean {
  const faixa = (d: Duracao): [number, number] =>
    d.periodo === "MANHA" ? [0, 13 * 60] : d.periodo === "TARDE" ? [13 * 60, 24 * 60] : (intervaloDaDuracao(d) ?? [0, 24 * 60]);
  const [ai, af] = faixa(a);
  const [bi, bf] = faixa(b);
  return ai < bf && bi < af;
}

/** Minutos cobertos num dia, sem contar duas vezes o que se sobrepõe. */
export function minutosAbonadosNoDia(duracoes: readonly Duracao[]): number {
  const faixas = duracoes
    .map(intervaloDaDuracao)
    .filter((f): f is [number, number] => f !== null)
    .sort((a, b) => a[0] - b[0]);
  let total = 0;
  let ate = 0;
  for (const [ini, fim] of faixas) {
    if (fim <= ate) continue;
    total += fim - Math.max(ini, ate);
    ate = fim;
  }
  return total;
}
