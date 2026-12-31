"use client";

import { QuadroFerias } from "@/components/quadro-ferias";
import type { LinhaQuadro } from "@/lib/ferias-carteira";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { MesDaComparacao } from "@/lib/desligamentos/analises";
import type { CustoDeHoje, PontoDaFolha, SetorMesAMes } from "@/lib/dashboard-geral";

export type DadosDoDashboard = {
  empresas: number;
  ativos: number;
  admissoesNoMes: number;
  desligamentosNoMes: number;
  desligamentosMesAnterior: number;
  turnover: {
    ano: number;
    realizadoPct: number;
    metaPct: number;
    limitePct: number;
    faixa: "verde" | "amarelo" | "vermelho";
    projecaoPct: number | null;
    desligamentos: number;
  };
  planosAtrasados: number;
  quadroMesAMes: MesDaComparacao[];
  porSetor: SetorMesAMes[];
  /** null = quem abriu a tela não é da direção: o bloco de custo nem saiu do servidor. */
  custo: { hoje: CustoDeHoje; folhaMesAMes: PontoDaFolha[] } | null;
};

const carregando = () => <div className="h-64 animate-pulse bg-muted" />;
const GraficoQuadro = dynamic(() => import("./graficos").then((m) => ({ default: m.GraficoQuadro })), { ssr: false, loading: carregando });
const GraficoFolha = dynamic(() => import("./graficos").then((m) => ({ default: m.GraficoFolha })), { ssr: false, loading: carregando });

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const pct = (v: number) => `${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
const COR_FAIXA = { verde: "text-emerald-700", amarelo: "text-amber-600", vermelho: "text-destructive" } as const;
const ROTULO_FAIXA = { verde: "dentro da meta", amarelo: "acima da meta", vermelho: "acima do limite" } as const;

function Cartao({
  titulo,
  valor,
  detalhe,
  href,
  destaque,
}: {
  titulo: string;
  valor: string;
  detalhe?: string;
  href: string;
  destaque?: string;
}) {
  return (
    <Link href={href} className="block transition-colors hover:bg-card/60">
      <Card className="h-full">
        <CardContent className="py-4">
          <div className="text-xs text-muted-foreground">{titulo}</div>
          <div className={"text-2xl font-semibold tabular-nums" + (destaque ? ` ${destaque}` : "")}>{valor}</div>
          {detalhe && <div className="mt-1 text-xs text-muted-foreground">{detalhe}</div>}
        </CardContent>
      </Card>
    </Link>
  );
}

export function DashboardGeralView({
  empresaId,
  dados,
  quadroFerias,
}: {
  empresaId: string;
  dados: DadosDoDashboard;
  quadroFerias: LinhaQuadro[];
}) {
  // Os links levam o mesmo recorte de marca/CNPJ que está na URL.
  const filtro = useSearchParams().get("empresas");
  const link = (slug: string) => `/rh/${empresaId}/${slug}${filtro ? `?empresas=${filtro}` : ""}`;
  const t = dados.turnover;
  const c = dados.custo;
  const variacao = dados.desligamentosNoMes - dados.desligamentosMesAnterior;
  const folhaMedida = c?.folhaMesAMes ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1>Dashboard</h1>
        <p className="text-sm text-muted-foreground">
          Pessoas, turnover e custo num lugar só — {dados.empresas} {dados.empresas === 1 ? "CNPJ" : "CNPJs"} no recorte. Cada
          número abre a tela que o explica.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-6">
        <Cartao titulo="Ativos hoje" valor={String(dados.ativos)} detalhe={`${dados.admissoesNoMes} admitidos no mês`} href={link("colaboradores")} />
        <Cartao
          titulo="Desligamentos no mês"
          valor={String(dados.desligamentosNoMes)}
          detalhe={`mês anterior: ${dados.desligamentosMesAnterior}${variacao !== 0 ? ` (${variacao > 0 ? "+" : ""}${variacao})` : ""}`}
          href={link("desligamentos")}
        />
        <Cartao
          titulo={`Turnover ${t.ano} (meta ${pct(t.metaPct)})`}
          valor={pct(t.realizadoPct)}
          destaque={COR_FAIXA[t.faixa]}
          detalhe={`${t.desligamentos} desligamentos · ${ROTULO_FAIXA[t.faixa]}${t.projecaoPct !== null ? ` · ritmo: ${pct(t.projecaoPct)} no ano` : ""}`}
          href={link("desligamentos")}
        />
        <Cartao
          titulo="Planos de ação atrasados"
          valor={String(dados.planosAtrasados)}
          destaque={dados.planosAtrasados > 0 ? "text-destructive" : undefined}
          detalhe={dados.planosAtrasados > 0 ? "prazo vencido e ainda abertos" : "nenhum vencido"}
          href={link("planos-acao")}
        />
        {c && (
          <>
            <Cartao
              titulo="Folha + benefícios / mês"
              valor={brl(c.hoje.folha + c.hoje.beneficios)}
              detalhe={`${c.hoje.comSalario} de ${c.hoje.ativos} com salário cadastrado · sem encargos`}
              href={link("painel")}
            />
            <Cartao
              titulo="Custo médio por pessoa"
              valor={c.hoje.custoMedioPorPessoa === null ? "—" : brl(c.hoje.custoMedioPorPessoa)}
              detalhe={c.hoje.custoMedioPorPessoa === null ? "salário cadastrado em menos da metade do quadro" : "salário base + benefícios, sem encargos"}
              href={link("painel")}
            />
          </>
        )}
      </div>

      <QuadroFerias linhas={quadroFerias} onde="dashboard" hrefTudo={link("ferias")} />

      <div className={"grid gap-4" + (c ? " xl:grid-cols-2" : "")}>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Funcionários mês a mês</CardTitle>
            <CardDescription>Quadro no fim de cada mês, com admissões e desligamentos (transferência no grupo não conta), últimos 12 meses.</CardDescription>
          </CardHeader>
          <CardContent>
            <GraficoQuadro serie={dados.quadroMesAMes} />
          </CardContent>
        </Card>

        {c && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Custo da folha mês a mês</CardTitle>
              <CardDescription>
                Soma do salário base cadastrado, medida na foto de todo dia 5. Sem benefícios, encargos, hora extra e rescisão — o
                custo real é maior. Mês sem foto não é reconstruído: o sistema não guarda histórico de salário.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {folhaMedida.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">Nenhum mês medido ainda no recorte.</p>
              ) : (
                <>
                  <GraficoFolha serie={folhaMedida} />
                  <p className="mt-2 text-xs text-muted-foreground">
                    {folhaMedida.length} {folhaMedida.length === 1 ? "mês medido" : "meses medidos"} até agora; a série cresce um
                    mês por vez.
                    {folhaMedida.some((p) => !p.confiavel) && " Barras claras: menos da metade do quadro tinha salário cadastrado naquele mês."}
                  </p>
                </>
              )}
            </CardContent>
          </Card>
        )}
      </div>
      <QuadroPorSetor setores={dados.porSetor} />
    </div>
  );
}

function QuadroPorSetor({ setores }: { setores: SetorMesAMes[] }) {
  const [chave, setChave] = useState(setores[0]?.chave ?? "");
  const atual = setores.find((s) => s.chave === chave) ?? setores[0];
  const desde = atual?.serie[0]?.mes;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Funcionários mês a mês por setor</CardTitle>
        <CardDescription>
          Escolha o setor: o mesmo gráfico de cima, só com as pessoas dele. A seta mostra quanto o quadro do setor mudou desde o fim de{" "}
          {desde ?? "—"}.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!atual ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Nenhum setor com gente no recorte.</p>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Setor">
              {setores.map((s) => {
                const ativo = s.chave === atual.chave;
                const cor = s.variacao > 0 ? "text-success" : s.variacao < 0 ? "text-destructive" : "text-muted-foreground";
                const seta = s.variacao > 0 ? `▲ ${s.variacao}` : s.variacao < 0 ? `▼ ${-s.variacao}` : "=";
                return (
                  <button
                    key={s.chave}
                    type="button"
                    role="tab"
                    aria-selected={ativo}
                    onClick={() => setChave(s.chave)}
                    className={
                      "rounded-md border px-3 py-1.5 text-left text-xs transition-colors " +
                      (ativo ? "border-foreground bg-foreground/5 font-semibold" : "border-border hover:bg-muted")
                    }
                  >
                    {s.setor} <span className="tabular-nums">· {s.ativos}</span>{" "}
                    <span className={"tabular-nums " + cor}>{seta}</span>
                  </button>
                );
              })}
            </div>
            <div className="mb-2 text-sm">
              <span className="font-semibold">{atual.setor}</span>: {atual.serie[0]?.quadro ?? 0} no fim de {desde} → {atual.ativos} hoje{" "}
              <span className={atual.variacao > 0 ? "text-success" : atual.variacao < 0 ? "text-destructive" : "text-muted-foreground"}>
                ({atual.variacao > 0 ? "+" : ""}
                {atual.variacao})
              </span>
            </div>
            <GraficoQuadro serie={atual.serie} />
            <p className="mt-2 text-xs text-muted-foreground">
              Cada pessoa conta no setor em que estava em cada mês: a troca de setor registrada em Movimentações move a linha sem contar
              como admissão nem desligamento. Troca feita direto no cadastro, sem Movimentação, aparece no setor de hoje desde a admissão.
              Transferência entre CNPJs do grupo não conta como admissão nem desligamento.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
