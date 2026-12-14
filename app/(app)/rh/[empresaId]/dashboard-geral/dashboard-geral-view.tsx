"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { MesDaComparacao } from "@/lib/desligamentos/analises";
import type { BarraDoSetor, CustoDeHoje, PontoDaFolha } from "@/lib/dashboard-geral";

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
  porSetor: BarraDoSetor[];
  /** null = quem abriu a tela não é da direção: o bloco de custo nem saiu do servidor. */
  custo: { hoje: CustoDeHoje; folhaMesAMes: PontoDaFolha[] } | null;
};

const carregando = () => <div className="h-64 animate-pulse bg-muted" />;
const GraficoQuadro = dynamic(() => import("./graficos").then((m) => ({ default: m.GraficoQuadro })), { ssr: false, loading: carregando });
const GraficoPorSetor = dynamic(() => import("./graficos").then((m) => ({ default: m.GraficoPorSetor })), { ssr: false, loading: carregando });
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

export function DashboardGeralView({ empresaId, dados }: { empresaId: string; dados: DadosDoDashboard }) {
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
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Por setor</CardTitle>
          <CardDescription>
            Ativos hoje e desligamentos de {dados.turnover.ano} em cada setor (o mesmo setor em vários CNPJs soma junto; quem saiu conta no
            setor em que estava; transferência no grupo não conta).{" "}
            <Link href={link("painel-setor")} className="underline underline-offset-2">Abrir o Painel do setor</Link>
          </CardDescription>
        </CardHeader>
        <CardContent>
          {dados.porSetor.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">Nenhum setor com gente no recorte.</p>
          ) : (
            <GraficoPorSetor serie={dados.porSetor} ano={dados.turnover.ano} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
