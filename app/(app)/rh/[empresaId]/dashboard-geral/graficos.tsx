/**
 * Gráficos do Dashboard — só no navegador (ssr:false no import), como os do
 * Painel executivo: Recharts é pesado no servidor.
 */
import { Bar, BarChart, Cell, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { MesDaComparacao } from "@/lib/desligamentos/analises";
import type { BarraDoSetor, PontoDaFolha } from "@/lib/dashboard-geral";

const COR = {
  quadro: "var(--primary)",
  admissoes: "var(--chart-3)",
  desligamentos: "var(--destructive)",
  folha: "var(--chart-1)",
  folhaIncerta: "var(--muted)",
} as const;

const estiloTooltip = {
  backgroundColor: "var(--card)",
  borderColor: "var(--border)",
  color: "var(--card-foreground)",
  borderRadius: 0,
  boxShadow: "none",
} as const;
const eixoTick = { fontSize: 11, fill: "var(--muted-foreground)" } as const;
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const milhares = (v: number) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v));

export function GraficoQuadro({ serie }: { serie: MesDaComparacao[] }) {
  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={serie} margin={{ left: -16, right: 8 }}>
          <XAxis dataKey="mes" tick={eixoTick} tickLine={false} axisLine={false} />
          <YAxis yAxisId="mov" allowDecimals={false} tick={eixoTick} tickLine={false} axisLine={false} />
          <YAxis
            yAxisId="quadro"
            orientation="right"
            allowDecimals={false}
            tick={eixoTick}
            tickLine={false}
            axisLine={false}
            domain={[(min: number) => Math.max(0, Math.floor(min * 0.9)), (max: number) => Math.ceil(max * 1.05) + 1]}
          />
          <Tooltip contentStyle={estiloTooltip} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <Bar yAxisId="mov" dataKey="admissoes" name="Admissões" fill={COR.admissoes} />
          <Bar yAxisId="mov" dataKey="desligamentos" name="Desligamentos" fill={COR.desligamentos} />
          <Line yAxisId="quadro" type="monotone" dataKey="quadro" name="Funcionários" stroke={COR.quadro} strokeWidth={2} dot={{ r: 2 }} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

export function GraficoFolha({ serie }: { serie: PontoDaFolha[] }) {
  return (
    <div className="h-64">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={serie} margin={{ left: 0, right: 8 }}>
          <XAxis dataKey="rotulo" tick={eixoTick} tickLine={false} axisLine={false} />
          <YAxis tick={eixoTick} tickLine={false} axisLine={false} tickFormatter={milhares} />
          <Tooltip
            contentStyle={estiloTooltip}
            formatter={(v, _n, item) => {
              const p = (item as { payload?: PontoDaFolha }).payload;
              const cob = p ? ` · ${Math.round(p.cobertura * 100)}% com salário` : "";
              return [`${brl(Number(v))}${cob}`, "Folha (salário base)"];
            }}
          />
          <Bar dataKey="folha" name="Folha">
            {serie.map((p) => (
              <Cell key={p.competencia} fill={p.confiavel ? COR.folha : COR.folhaIncerta} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function GraficoPorSetor({ serie, ano }: { serie: BarraDoSetor[]; ano: number }) {
  // Barras deitadas: nome de setor é comprido e a lista cresce para baixo.
  const altura = Math.max(160, serie.length * 34 + 48);
  return (
    <div style={{ height: altura }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={serie} layout="vertical" margin={{ left: 8, right: 16 }} barCategoryGap={6}>
          <XAxis type="number" allowDecimals={false} tick={eixoTick} tickLine={false} axisLine={false} />
          <YAxis type="category" dataKey="setor" width={150} tick={eixoTick} tickLine={false} axisLine={false} interval={0} />
          <Tooltip contentStyle={estiloTooltip} cursor={{ fill: "var(--muted)", opacity: 0.4 }} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <Bar dataKey="ativos" name="Ativos hoje" fill={COR.quadro} />
          <Bar dataKey="desligamentosNoAno" name={`Desligamentos ${ano}`} fill={COR.desligamentos} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
