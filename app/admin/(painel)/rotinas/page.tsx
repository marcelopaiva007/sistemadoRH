import { requireAreaAdmin } from "@/lib/grupo-guard";
import { prisma } from "@/lib/prisma";
import { formatarDataHoraBrasilia } from "@/lib/email";
import { CHAVES_ROTINAS, ROTINAS, saudeDaRotina, type ChaveRotina, type SaudeDaRotina } from "@/lib/rotinas";
import { AlertTriangle, CheckCircle2, Clock, ExternalLink, PauseCircle, Timer, XCircle } from "lucide-react";

// Rotinas automáticas (v1.226.0) — 1ª etapa do agendador único (lib/rotinas.ts).
// Mostra, para cada rotina do vercel.json, quando foi chamada, como terminou
// a última execução de verdade e quanto tempo leva. Fica no admin, e não no
// sistema do RH, porque as rotinas rodam para TODOS os clientes de uma vez:
// o resumo de uma execução soma números de grupos diferentes.

export const dynamic = "force-dynamic";

const DIA = 24 * 3600 * 1000;
/** Tempo de uma função na Vercel — o teto que o agendador único (2ª etapa) teria de respeitar. */
const TETO_DA_FUNCAO_S = 300;

const SAUDE: Record<SaudeDaRotina, { rotulo: string; classe: string; Icone: typeof CheckCircle2 }> = {
  EM_DIA: { rotulo: "Em dia", classe: "border-emerald-200 bg-emerald-50 text-emerald-800", Icone: CheckCircle2 },
  COM_ERRO: { rotulo: "Última com erro", classe: "border-red-200 bg-red-50 text-red-800", Icone: XCircle },
  PARADA: { rotulo: "Parada", classe: "border-red-200 bg-red-50 text-red-800", Icone: AlertTriangle },
  SEM_AGENDA: { rotulo: "Sem agendamento", classe: "border-amber-200 bg-amber-50 text-amber-800", Icone: PauseCircle },
  EXTERNA: { rotulo: "Fora da Vercel", classe: "border-slate-200 bg-slate-50 text-slate-700", Icone: ExternalLink },
  SEM_REGISTRO: { rotulo: "Aguardando 1ª chamada", classe: "border-slate-200 bg-slate-50 text-slate-700", Icone: Clock },
};

function segundos(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s`;
}

export default async function RotinasPage() {
  await requireAreaAdmin();
  const agora = new Date();
  const desde = new Date(agora.getTime() - 30 * DIA);

  const [estados, porRotina, falhas] = await Promise.all([
    prisma.rotinaEstado.findMany(),
    prisma.execucaoRotina.groupBy({
      by: ["rotina", "situacao"],
      where: { iniciadaEm: { gte: desde } },
      _count: { _all: true },
      _avg: { duracaoMs: true },
      _max: { duracaoMs: true },
    }),
    prisma.execucaoRotina.findMany({
      where: { situacao: "ERRO", iniciadaEm: { gte: desde } },
      orderBy: { iniciadaEm: "desc" },
      take: 20,
      select: { id: true, rotina: true, iniciadaEm: true, duracaoMs: true, erro: true },
    }),
  ]);
  const estadoDe = new Map(estados.map((e) => [e.rotina, e]));
  const stats = (chave: ChaveRotina) => {
    const linhas = porRotina.filter((l) => l.rotina === chave);
    const ok = linhas.find((l) => l.situacao === "OK");
    const erro = linhas.find((l) => l.situacao === "ERRO");
    const execucoes = (ok?._count._all ?? 0) + (erro?._count._all ?? 0);
    const maxMs = Math.max(ok?._max.duracaoMs ?? 0, erro?._max.duracaoMs ?? 0);
    return { execucoes, erros: erro?._count._all ?? 0, mediaMs: ok?._avg.duracaoMs ?? null, maxMs: execucoes ? maxMs : null };
  };

  const linhas = CHAVES_ROTINAS.map((chave) => {
    const rotina = ROTINAS[chave];
    const estado = estadoDe.get(chave) ?? null;
    return { chave, rotina, estado, saude: saudeDaRotina(rotina, estado, agora), ...stats(chave) };
  });
  const problemas = linhas.filter((l) => l.saude === "PARADA" || l.saude === "COM_ERRO" || l.saude === "SEM_AGENDA");
  // Quanto as rotinas de 15 em 15 minutos levariam se rodassem uma depois da
  // outra numa função só, no pior caso medido: é a conta que decide a 2ª etapa.
  const de15 = linhas.filter((l) => l.rotina.esperaNoMaximoHoras === 12);
  const somaPiorCasoS = de15.reduce((t, l) => t + (l.maxMs ?? 0), 0) / 1000;
  const medidas = de15.filter((l) => l.maxMs !== null).length;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Rotinas automáticas</h1>
        <p className="text-sm text-slate-500">
          Tudo o que o sistema faz sozinho, num lugar só: quando cada rotina foi chamada, como terminou e quanto
          tempo levou. Rotina parada ou com erro aparece no topo.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Precisam de atenção</div>
          <div className={`mt-2 text-3xl font-extrabold ${problemas.length ? "text-red-600" : "text-slate-900"}`}>{problemas.length}</div>
          <p className="mt-2 text-xs text-slate-500">Paradas, com erro na última execução ou sem agendamento</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Falhas em 30 dias</div>
          <div className={`mt-2 text-3xl font-extrabold ${falhas.length ? "text-red-600" : "text-slate-900"}`}>
            {linhas.reduce((t, l) => t + l.erros, 0)}
          </div>
          <p className="mt-2 text-xs text-slate-500">Execuções que terminaram em erro</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500">
            Cabe num agendador só?
            <Timer className="size-4 text-blue-600" />
          </div>
          <div className="mt-2 text-3xl font-extrabold text-slate-900">
            {medidas ? `${somaPiorCasoS.toLocaleString("pt-BR", { maximumFractionDigits: 0 })} s` : "—"}
            <span className="text-sm font-medium text-slate-500"> / {TETO_DA_FUNCAO_S} s</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Soma do pior tempo das {de15.length} rotinas de 15 em 15 minutos ({medidas} já medidas). Precisa ficar
            bem abaixo do teto para juntar tudo numa chamada.
          </p>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-4 py-3">Rotina</th>
              <th className="px-4 py-3">Quando roda</th>
              <th className="px-4 py-3">Situação</th>
              <th className="px-4 py-3">Última chamada</th>
              <th className="px-4 py-3">Última execução</th>
              <th className="px-4 py-3">30 dias</th>
              <th className="px-4 py-3">Tempo (médio · pior)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {[...problemas, ...linhas.filter((l) => !problemas.includes(l))].map((l) => {
              const s = SAUDE[l.saude];
              return (
                <tr key={l.chave} className="align-top">
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{l.rotina.rotulo}</div>
                    <div className="max-w-80 text-xs text-slate-500">{l.rotina.oQueFaz}</div>
                    {"agendaExterna" in l.rotina && (
                      <div className="max-w-80 text-xs text-slate-400">Acompanhe em: {l.rotina.agendaExterna}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">{l.rotina.quando}</td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold ${s.classe}`}>
                      <s.Icone className="size-3" />
                      {s.rotulo}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                    {l.estado ? formatarDataHoraBrasilia(l.estado.ultimaChamadaEm) : "—"}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                    {l.estado?.ultimaExecucaoEm ? formatarDataHoraBrasilia(l.estado.ultimaExecucaoEm) : "—"}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                    {l.execucoes} {l.execucoes === 1 ? "execução" : "execuções"}
                    {l.erros > 0 && <span className="font-semibold text-red-600"> · {l.erros} com erro</span>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                    {segundos(l.mediaMs)} · {segundos(l.maxMs)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="space-y-2">
        <h2 className="text-lg font-semibold text-slate-900">Últimas falhas</h2>
        {falhas.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhuma falha registrada nos últimos 30 dias.</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">Quando</th>
                  <th className="px-4 py-3">Rotina</th>
                  <th className="px-4 py-3">Erro</th>
                  <th className="px-4 py-3">Tempo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {falhas.map((f) => (
                  <tr key={f.id}>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">{formatarDataHoraBrasilia(f.iniciadaEm)}</td>
                    <td className="px-4 py-3 text-xs">{f.rotina in ROTINAS ? ROTINAS[f.rotina as ChaveRotina].rotulo : f.rotina}</td>
                    <td className="px-4 py-3 text-xs text-red-700">{f.erro ?? "—"}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">{segundos(f.duracaoMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <p className="text-xs text-slate-400">
        O histórico guarda as execuções de verdade por 90 dias. As chamadas em que a rotina só olhou o relógio (fora
        do horário da tela Lembretes) contam como &quot;última chamada&quot;, mas não entram no histórico.
      </p>
    </div>
  );
}
