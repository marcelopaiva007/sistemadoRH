// Quanto foi abonado a cada pessoa no mês (v1.233.0) — a parte do espelho que o
// Tratamento de Ponto e as Ausências aprovam. Lido pelo relatório de Horas
// Trabalhadas.
import type { Cliente } from "@/lib/prisma";
import { formatarData, somarDiasUTC } from "@/lib/datas";
import { deslocarCompetencia, primeiroDiaDoMesCalendario } from "@/lib/ponto-relatorios";
import { ehParcial, minutosAbonadosNoDia, rotuloDuracao, type Duracao } from "@/lib/abono-periodo";

export type AbonoDoMes = { minutos: number; dias: number; detalhes: string[] };

export async function abonosDoMes(
  db: Cliente,
  empresaId: string,
  competencia: string,
): Promise<Map<string, AbonoDoMes>> {
  // Data de calendário (meia-noite UTC), não instante: `dataInicio` e
  // `dataFato` são dias — ver lib/datas.ts.
  const de = primeiroDiaDoMesCalendario(competencia);
  const ate = somarDiasUTC(primeiroDiaDoMesCalendario(deslocarCompetencia(competencia, 1)), -1);
  const duracao = { periodo: true, horaInicio: true, horaFim: true } as const;

  const [ausencias, tratamentos] = await Promise.all([
    db.ausencia.findMany({
      where: { empresaId, status: "APROVADA", abonada: true, dataInicio: { lte: ate }, dataFim: { gte: de } },
      select: { colaboradorId: true, dataInicio: true, dataFim: true, ...duracao },
    }),
    db.tratamentoPonto.findMany({
      where: {
        empresaId,
        status: "APROVADO",
        tipo: { in: ["ABONO_ATESTADO", "JUSTIFICATIVA"] },
        // Pedido antigo não dizia quanto do dia cobria: contar como dia inteiro
        // inventaria abono em quem só justificou um atraso.
        periodo: { not: null },
        dataFato: { gte: de, lte: ate },
      },
      select: { colaboradorId: true, dataFato: true, ...duracao },
    }),
  ]);

  // pessoa → dia → durações daquele dia
  const porPessoa = new Map<string, Map<number, Duracao[]>>();
  const juntar = (pessoa: string, dia: Date, d: Duracao) => {
    const dias = porPessoa.get(pessoa) ?? new Map<number, Duracao[]>();
    dias.set(dia.getTime(), [...(dias.get(dia.getTime()) ?? []), d]);
    porPessoa.set(pessoa, dias);
  };
  for (const a of ausencias) {
    const fim = a.dataFim < ate ? a.dataFim : ate;
    for (let dia = a.dataInicio > de ? a.dataInicio : de; dia <= fim; dia = somarDiasUTC(dia, 1)) {
      juntar(a.colaboradorId, dia, a);
    }
  }
  for (const t of tratamentos) juntar(t.colaboradorId, t.dataFato, t);

  const saida = new Map<string, AbonoDoMes>();
  for (const [pessoa, dias] of porPessoa) {
    const r: AbonoDoMes = { minutos: 0, dias: 0, detalhes: [] };
    for (const [dia, duracoes] of [...dias].sort((a, b) => a[0] - b[0])) {
      if (duracoes.some((d) => !ehParcial(d))) {
        r.dias++;
        continue;
      }
      r.minutos += minutosAbonadosNoDia(duracoes);
      r.detalhes.push(`${formatarData(new Date(dia))}: ${[...new Set(duracoes.map((d) => rotuloDuracao(d)))].join(" e ")}`);
    }
    saida.set(pessoa, r);
  }
  return saida;
}
