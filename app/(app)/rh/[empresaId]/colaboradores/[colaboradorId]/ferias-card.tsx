"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Plus, Check, X, History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  solicitarFerias,
  decidirFerias,
  excluirSolicitacaoFerias,
  registrarFeriasGozadas,
  conciliarSaldoFerias,
  registrarDobraPaga,
} from "@/lib/actions/rh-ferias";
import { Badge } from "@/components/ui/badge";
import { BotaoDecisao } from "@/components/padroes/botao-decisao";
import {
  STATUS_PERIODO_BADGE,
  DIAS_FERIAS_POR_PERIODO,
  diasForaDoPrazo,
  periodoQueCobreAData,
  type ResumoFerias,
} from "@/lib/ferias";
import {
  alertaDeAvisoPrevio,
  AVISO_FERIADOS_NAO_CONFERIDOS,
  dataLimitePagamento,
  erroDeInicioAntesDoDsr,
} from "@/lib/ferias-clt";
import { textoDaFaixa, type SituacaoDoPeriodo } from "@/lib/ferias-faixas";
import { AcoesAnalise, type AnaliseAberta } from "./analise-ferias";
import { STATUS_SOLICITACAO_BADGE } from "@/lib/constants-dp";
import { dataDoFormulario, formatarData, formatarDataHoraBrasilia, hojeUTC, paraInputDate } from "@/lib/datas";
import { Campo, CampoData, CampoTexto, CampoCheckbox, FormularioAction } from "./campos";
import { BotaoExcluir } from "./dependentes-card";

type Solicitacao = {
  id: string;
  periodoAquisitivoInicio: Date;
  dataInicio: Date;
  dataFim: Date;
  dias: number;
  diasAbono: number;
  decimoAntecipado: boolean;
  observacoes: string | null;
  status: string;
  solicitadoPorNome: string | null;
  decididoPorNome: string | null;
  motivoDecisao: string | null;
  dobraPagaEm: Date | null;
  dobraPagaPorNome: string | null;
};

export function FeriasCard({
  empresaId,
  colaboradorId,
  solicitacoes,
  resumo,
  podeAvisar,
  situacoes,
  analises,
  conferido,
}: {
  empresaId: string;
  colaboradorId: string;
  solicitacoes: Solicitacao[];
  resumo: ResumoFerias | null;
  /** Aviso de decisão de férias ligado em Configuração → Lembretes. */
  podeAvisar: boolean;
  /** "Começar até", faixa e análise de cada período (lib/ferias-faixas.ts). */
  situacoes: SituacaoDoPeriodo[];
  analises: AnaliseAberta[];
  /** Última conferência do histórico pelo RH ("Conciliar saldo atual"). */
  conferido: { em: Date; por: string | null; saldo: number | null } | null;
}) {
  const [novoAberto, setNovoAberto] = useState(false);
  const [gozadaAberto, setGozadaAberto] = useState(false);
  const [conciliarAberto, setConciliarAberto] = useState(false);
  // Início escolhido no formulário de programação — só para os avisos ao vivo
  // (art. 134 §3º e 135). Quem decide é o servidor (validarSolicitacaoFerias).
  const [inicioProgramado, setInicioProgramado] = useState("");
  // Lançamento retroativo (v1.232.0): período escolhido e início do gozo, só
  // para o aviso de "fora do prazo" e a sugestão do período certo.
  const [periodoGozada, setPeriodoGozada] = useState("");
  const [inicioGozada, setInicioGozada] = useState("");

  if (!resumo) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Férias</CardTitle>
        </CardHeader>
        <CardContent>
          <Alert>
            <AlertDescription>
              Preencha a <strong>data de admissão</strong> na aba Ficha para o sistema calcular os
              períodos aquisitivos e liberar a programação de férias.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>
    );
  }

  const periodosSelecionaveis = resumo.periodos.filter((p) => p.status !== "EM_CURSO" && p.saldo > 0);
  // Acumulado pelo DIREITO de cada período (art. 130/133), não 30 × períodos.
  const acumuladoConciliavel = periodosSelecionaveis.reduce((total, p) => total + p.direito, 0);

  // Aviso do lançamento retroativo: o gozo informado cai depois do prazo do
  // período escolhido? Se sim, diz qual período cobre a data — ligar ao
  // período errado é o que gera "risco de dobra" sem atraso de verdade.
  const periodoEscolhidoGozada =
    periodosSelecionaveis.find((p) => paraInputDate(p.inicio) === periodoGozada) ??
    periodosSelecionaveis[0] ??
    null;
  const dataInicioGozada = dataDoFormulario(inicioGozada);
  const avisoGozadaForaDoPrazo =
    periodoEscolhidoGozada && dataInicioGozada && dataInicioGozada > periodoEscolhidoGozada.limiteConcessivo
      ? {
          limite: periodoEscolhidoGozada.limiteConcessivo,
          sugerido: periodoQueCobreAData(periodosSelecionaveis, dataInicioGozada),
        }
      : null;

  const dataInicioProgramada = dataDoFormulario(inicioProgramado);
  const avisosProgramacao = dataInicioProgramada
    ? {
        dsr: erroDeInicioAntesDoDsr(dataInicioProgramada),
        aviso: alertaDeAvisoPrevio(dataInicioProgramada, hojeUTC()),
        pagarAte: dataLimitePagamento(dataInicioProgramada),
      }
    : null;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Períodos aquisitivos</CardTitle>
          <CardDescription>
            Calculados a partir da data de admissão. As férias precisam ser gozadas dentro dos 12
            meses seguintes ao fim do período — depois disso o pagamento é em dobro (CLT art. 137).
            O direito do período cai com faltas injustificadas (art. 130: até 5 faltas, 30 dias; 6 a
            14, 24; 15 a 23, 18; 24 a 32, 12; acima, nenhum) e se perde com mais de 6 meses de
            afastamento pelo INSS (art. 133).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {situacoes.some((x) => x.faixa === "EM_DOBRA") && (
            <Alert variant="destructive">
              <AlertDescription>
                Há período <strong>em dobra</strong>: passou do &quot;Gozar até&quot; com saldo. Programe o
                gozo o quanto antes.
              </AlertDescription>
            </Alert>
          )}
          <div className="rounded-md border">
            <Table compacta>
              <TableHeader>
                <TableRow>
                  <TableHead>Período aquisitivo</TableHead>
                  <TableHead>Gozar até</TableHead>
                  <TableHead>Começar até</TableHead>
                  <TableHead className="text-right">Direito</TableHead>
                  <TableHead className="text-right">Usados</TableHead>
                  <TableHead className="text-right">Pendentes</TableHead>
                  <TableHead className="text-right">Saldo</TableHead>
                  <TableHead>Situação</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {resumo.periodos.map((p) => {
                  const doPeriodo = (d: Date) => new Date(d).getTime() === new Date(p.inicio).getTime();
                  const situacao = situacoes.find((x) => doPeriodo(x.periodo.inicio));
                  const analise = analises.find((x) => doPeriodo(x.periodoAquisitivoInicio)) ?? null;
                  return (
                  <TableRow key={p.inicio.toISOString()}>
                    <TableCell className="tabular-nums">
                      {formatarData(p.inicio)} — {formatarData(p.fim)}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {p.status === "EM_CURSO" && p.progresso ? (
                        <div className="flex items-center gap-2">
                          <div className="h-2 w-16 shrink-0 overflow-hidden rounded-full bg-secondary">
                            <div
                              className="h-full rounded-full bg-primary transition-[width]"
                              style={{ width: `${p.progresso.percentual}%` }}
                            />
                          </div>
                          <span className="text-xs whitespace-nowrap text-muted-foreground">
                            {p.progresso.meses}/12 meses ({p.progresso.diasCorridos} d)
                          </span>
                        </div>
                      ) : (
                        formatarData(p.limiteConcessivo)
                      )}
                    </TableCell>
                    <TableCell
                      className="tabular-nums"
                      title="Última data para começar e gozar todo o saldo sem passar do Gozar até"
                    >
                      {formatarData(situacao?.comecarAte)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <span
                        title={
                          p.faltasInjustificadas > 0
                            ? `${p.faltasInjustificadas} falta(s) injustificada(s) no período (CLT art. 130)`
                            : undefined
                        }
                        className={p.direito < DIAS_FERIAS_POR_PERIODO ? "font-medium text-destructive" : undefined}
                      >
                        {p.direito}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{p.diasUsados}</TableCell>
                    <TableCell className="text-right tabular-nums">{p.diasReservados}</TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{p.saldo}</TableCell>
                    <TableCell>
                      {p.perdaDireito ? (
                        <Badge
                          variant="outline"
                          title={
                            p.perdaDireito === "AFASTAMENTO_ART_133"
                              ? "Mais de 6 meses de afastamento pelo INSS no período (CLT art. 133, IV). O novo período começa na volta ao trabalho."
                              : `${p.faltasInjustificadas} faltas injustificadas no período — acima de 32 o direito se perde (CLT art. 130).`
                          }
                        >
                          Sem direito ({p.perdaDireito === "AFASTAMENTO_ART_133" ? "art. 133" : "art. 130"})
                        </Badge>
                      ) : (
                        <StatusBadge status={p.status} map={STATUS_PERIODO_BADGE} />
                      )}
                      {/* A faixa diz o que fazer; em dobra já é a própria situação. */}
                      {situacao?.faixa && (
                        <span className="mt-1 block text-xs text-destructive">{situacao.faixa === "EM_DOBRA"
                            ? `${situacao.aProgramar} dia(s) a pagar em dobro`
                            : textoDaFaixa(situacao)}</span>
                      )}
                      {analise && (
                        <span className="mt-1 block text-xs text-muted-foreground">
                          <Badge variant="outline">
                            {situacao?.emAnaliseAte
                              ? `Em análise até ${formatarData(analise.revisarEm)}`
                              : `Análise para revisar desde ${formatarData(analise.revisarEm)}`}
                          </Badge>
                          <span className="mt-1 block max-w-64 whitespace-normal">
                            {analise.motivo}
                            {analise.criadaPorNome && ` — ${analise.criadaPorNome}`}
                          </span>
                        </span>
                      )}
                      {((p.status !== "EM_CURSO" && p.saldo > 0) || analise) && (
                        <AcoesAnalise
                          empresaId={empresaId}
                          colaboradorId={colaboradorId}
                          periodo={p}
                          analise={analise}
                        />
                      )}
                    </TableCell>
                    <TableCell className="text-center">
                      {p.status === "VENCIDO" && p.saldo > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            // Pré-seleciona o período e abre o modal
                            setGozadaAberto(true);
                          }}
                          className="inline-block rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                          title="Marcar como gozada"
                        >
                          <History className="size-4" />
                        </button>
                      )}
                    </TableCell>
                  </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <p className="text-sm text-muted-foreground">
            Saldo total disponível: <strong className="text-foreground tabular-nums">{resumo.saldoDisponivel}</strong> dias.
          </p>
          {conferido && (
            <p className="text-sm text-muted-foreground">
              Histórico conferido em {formatarDataHoraBrasilia(conferido.em)}
              {conferido.por && ` por ${conferido.por}`}
              {conferido.saldo !== null && `, com saldo de ${conferido.saldo} dia(s)`}.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Programação</CardTitle>
          <CardDescription>Pedidos de férias e o histórico de decisões.</CardDescription>
          <CardAction className="flex gap-2">
            {/* Só para quem ainda não tem NENHUM lançamento — é o estado de
                quem veio da importação sem histórico de gozo. Uma vez usado
                (ou uma vez lançada a 1ª férias por qualquer outro caminho),
                este botão some e "Lançar férias já gozadas" assume, período a
                período — misturar os dois no mesmo colaborador contaria dia
                duas vezes. */}
            {solicitacoes.length === 0 && periodosSelecionaveis.length > 0 && (
              <Dialog open={conciliarAberto} onOpenChange={setConciliarAberto}>
                <DialogTrigger render={<Button size="sm" variant="outline" />}>
                  <History className="size-4" />
                  Conciliar saldo atual
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Conciliar saldo atual de férias</DialogTitle>
                  </DialogHeader>
                  <Alert className="mb-4">
                    <AlertDescription>
                      Para quem veio da importação sem data exata de cada férias gozada: informe
                      quantos <strong>dias</strong> de saldo a pessoa tem HOJE, e o sistema calcula
                      de trás para frente — marca os períodos aquisitivos mais{" "}
                      <strong>antigos</strong> como já gozados até bater esse saldo. A data de gozo
                      fica estimada; o que importa é o saldo resultante bater com a realidade.
                      <br />
                      <br />
                      Acumulado desde a admissão:{" "}
                      <strong>{acumuladoConciliavel} dias</strong>{" "}
                      em {periodosSelecionaveis.length} período(s) completo(s). Pensando em meses:
                      multiplique por 30 (ex.: 2 meses ≈ 60 dias).
                    </AlertDescription>
                  </Alert>
                  <FormularioAction
                    action={conciliarSaldoFerias.bind(null, empresaId, colaboradorId)}
                    textoBotao="Conciliar"
                    mensagemSucesso="Saldo de férias conciliado."
                    onSuccess={() => setConciliarAberto(false)}
                  >
                    <CampoTexto
                      name="diasAtuais"
                      label="Saldo atual (dias)"
                      type="number"
                      min={0}
                      max={acumuladoConciliavel}
                      required
                    />
                    <Campo label="Observações">
                      <Textarea
                        name="observacoes"
                        rows={2}
                        placeholder="Ex.: conferido com o RH anterior / planilha do sistema antigo"
                      />
                    </Campo>
                  </FormularioAction>
                </DialogContent>
              </Dialog>
            )}

            {/* Lançamento retroativo: a base foi importada sem histórico de gozo,
                então o RH precisa poder registrar o que já aconteceu. Sem isso o
                saldo fica inflado e todo mundo com 2+ anos aparece como vencido. */}
            <Dialog
              open={gozadaAberto}
              onOpenChange={(aberto) => {
                setGozadaAberto(aberto);
                if (!aberto) {
                  setPeriodoGozada("");
                  setInicioGozada("");
                }
              }}
            >
              <DialogTrigger
                render={<Button size="sm" variant="outline" disabled={periodosSelecionaveis.length === 0} />}
              >
                <History className="size-4" />
                Lançar férias já gozadas
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Lançar férias já gozadas</DialogTitle>
                </DialogHeader>
                <Alert className="mb-4">
                  <AlertDescription>
                    Use para registrar férias que <strong>já aconteceram</strong> e não estão no
                    sistema. Entra direto como aprovada, sem passar por aprovação, e fica registrado
                    na auditoria em seu nome.
                  </AlertDescription>
                </Alert>
                <FormularioAction
                  action={registrarFeriasGozadas.bind(null, empresaId, colaboradorId)}
                  textoBotao="Registrar"
                  mensagemSucesso="Férias registradas no histórico."
                  onSuccess={() => {
                    setGozadaAberto(false);
                    setPeriodoGozada("");
                    setInicioGozada("");
                  }}
                >
                  <Campo label="Período aquisitivo">
                    <select
                      name="periodoAquisitivoInicio"
                      required
                      onChange={(e) => setPeriodoGozada(e.target.value)}
                      className="h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      {periodosSelecionaveis.map((p) => (
                        <option key={p.inicio.toISOString()} value={paraInputDate(p.inicio)}>
                          {formatarData(p.inicio)} a {formatarData(p.fim)} — {p.saldo} dia(s) de saldo · gozar até{" "}
                          {formatarData(p.limiteConcessivo)}
                        </option>
                      ))}
                    </select>
                  </Campo>
                  <div
                    className="grid gap-4 sm:grid-cols-2"
                    onChange={(e) => {
                      const alvo = e.target as HTMLInputElement;
                      if (alvo.name === "dataInicio") setInicioGozada(alvo.value);
                    }}
                  >
                    <CampoData name="dataInicio" label="Início do gozo" />
                    <CampoData name="dataFim" label="Fim do gozo" />
                  </div>
                  {avisoGozadaForaDoPrazo && (
                    <Alert variant="destructive">
                      <AlertDescription>
                        Este gozo começa depois do prazo do período escolhido (gozar até{" "}
                        <strong className="tabular-nums">{formatarData(avisoGozadaForaDoPrazo.limite)}</strong>)
                        — férias fora do prazo são pagas em dobro (CLT art. 137) e o colaborador vai
                        para &quot;Em dobra&quot;.{" "}
                        {avisoGozadaForaDoPrazo.sugerido ? (
                          <>
                            Pela data, o período certo é{" "}
                            <strong className="tabular-nums">
                              {formatarData(avisoGozadaForaDoPrazo.sugerido.inicio)} a{" "}
                              {formatarData(avisoGozadaForaDoPrazo.sugerido.fim)}
                            </strong>
                            .
                          </>
                        ) : (
                          <>Se a dobra já foi paga, registre depois em &quot;Dobra paga&quot; na linha das férias.</>
                        )}
                      </AlertDescription>
                    </Alert>
                  )}
                  <CampoTexto
                    name="diasAbono"
                    label="Dias vendidos na época (abono), se houve"
                    type="number"
                    min={0}
                    max={10}
                    defaultValue="0"
                  />
                  <Campo label="Observações">
                    <Textarea name="observacoes" rows={2} placeholder="Ex.: conferido na ficha física" />
                  </Campo>
                </FormularioAction>
              </DialogContent>
            </Dialog>

            <Dialog
              open={novoAberto}
              onOpenChange={(aberto) => {
                setNovoAberto(aberto);
                if (!aberto) setInicioProgramado("");
              }}
            >
              <DialogTrigger render={<Button size="sm" disabled={periodosSelecionaveis.length === 0} />}>
                <Plus className="size-4" />
                Programar férias
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Programar férias</DialogTitle>
                </DialogHeader>
                <FormularioAction
                  action={solicitarFerias.bind(null, empresaId, colaboradorId)}
                  textoBotao="Solicitar"
                  mensagemSucesso="Férias solicitadas — aguardando aprovação."
                  onSuccess={() => setNovoAberto(false)}
                >
                  <Campo label="Período aquisitivo">
                    <select
                      name="periodoAquisitivoInicio"
                      required
                      className="h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      {periodosSelecionaveis.map((p) => (
                        <option key={p.inicio.toISOString()} value={paraInputDate(p.inicio)}>
                          {formatarData(p.inicio)} a {formatarData(p.fim)} — {p.saldo} dia(s) de saldo
                        </option>
                      ))}
                    </select>
                  </Campo>
                  {/* onChange no contêiner (o evento sobe do input): CampoData
                      não expõe onChange, e o valor só serve aos avisos abaixo. */}
                  <div
                    className="grid gap-4 sm:grid-cols-2"
                    onChange={(e) => {
                      const alvo = e.target as HTMLInputElement;
                      if (alvo.name === "dataInicio") setInicioProgramado(alvo.value);
                    }}
                  >
                    <CampoData name="dataInicio" label="Início do gozo" />
                    <CampoData name="dataFim" label="Fim do gozo" />
                  </div>
                  {avisosProgramacao?.dsr && (
                    <Alert variant="destructive">
                      <AlertDescription>{avisosProgramacao.dsr}</AlertDescription>
                    </Alert>
                  )}
                  {avisosProgramacao?.aviso && (
                    <Alert>
                      <AlertDescription>{avisosProgramacao.aviso}</AlertDescription>
                    </Alert>
                  )}
                  {avisosProgramacao && (
                    <p className="text-xs text-muted-foreground">
                      Pagamento das férias até{" "}
                      <strong className="tabular-nums">{formatarData(avisosProgramacao.pagarAte)}</strong>{" "}
                      (2 dias antes do início — CLT art. 145).
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">{AVISO_FERIADOS_NAO_CONFERIDOS}</p>
                  <CampoTexto
                    name="diasAbono"
                    label="Abono pecuniário (dias vendidos, até 10)"
                    type="number"
                    min={0}
                    max={10}
                    defaultValue="0"
                  />
                  <CampoCheckbox name="decimoAntecipado" label="Adiantar a 1ª parcela do 13º" />
                  <Campo label="Observações">
                    <Textarea name="observacoes" rows={2} />
                  </Campo>
                </FormularioAction>
              </DialogContent>
            </Dialog>
          </CardAction>
        </CardHeader>
        <CardContent>
          {solicitacoes.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Nenhuma férias programada.
            </p>
          ) : (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Gozo</TableHead>
                    <TableHead className="text-right">Dias</TableHead>
                    <TableHead className="text-right">Abono</TableHead>
                    <TableHead>Pagar até</TableHead>
                    <TableHead>Situação</TableHead>
                    <TableHead>Decisão</TableHead>
                    <TableHead className="w-40 text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {solicitacoes.map((s) => {
                    // v1.232.0: a qual período a férias está ligada e se cai
                    // depois do prazo dele — antes isso não aparecia em lugar
                    // nenhum, e o "Risco de dobra" parecia sem motivo.
                    const periodo = resumo.periodos.find(
                      (p) => p.inicio.getTime() === new Date(s.periodoAquisitivoInicio).getTime(),
                    );
                    const viva = s.status === "APROVADA" || s.status === "PENDENTE";
                    const foraDoPrazo = periodo && viva ? diasForaDoPrazo(s, periodo.limiteConcessivo) : 0;
                    return (
                      <TableRow key={s.id}>
                        <TableCell className="tabular-nums">
                          {formatarData(s.dataInicio)} — {formatarData(s.dataFim)}
                          {periodo && (
                            <span className="block text-xs text-muted-foreground">
                              Período {formatarData(periodo.inicio)} — {formatarData(periodo.fim)}
                            </span>
                          )}
                          {foraDoPrazo > 0 &&
                            (s.dobraPagaEm ? (
                              <Badge
                                variant="outline"
                                className="mt-1"
                                title={`Registrada por ${s.dobraPagaPorNome ?? "—"} em ${formatarData(s.dobraPagaEm)}`}
                              >
                                Fora do prazo · dobra paga
                              </Badge>
                            ) : (
                              <Badge
                                variant="destructive"
                                className="mt-1"
                                title={`Começa depois do prazo do período (gozar até ${formatarData(periodo!.limiteConcessivo)}): ${foraDoPrazo} dia(s) em dobro — CLT art. 137`}
                              >
                                Fora do prazo · {foraDoPrazo} d em dobro
                              </Badge>
                            ))}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{s.dias}</TableCell>
                        <TableCell className="text-right tabular-nums">{s.diasAbono || "—"}</TableCell>
                        <TableCell
                          className="tabular-nums"
                          title="CLT art. 145: férias e abono pagos até 2 dias antes do início"
                        >
                          {s.status === "PENDENTE" || s.status === "APROVADA"
                            ? formatarData(dataLimitePagamento(s.dataInicio))
                            : "—"}
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={s.status} map={STATUS_SOLICITACAO_BADGE} />
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {s.decididoPorNome ?? "—"}
                          {s.motivoDecisao && <span className="block text-xs">{s.motivoDecisao}</span>}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1">
                            {s.status === "PENDENTE" && (
                              <>
                                <BotaoDecisao
                                  titulo="Aprovar férias"
                                  podeAvisar={podeAvisar}
                                  sucesso="Férias aprovadas."
                                  onConfirmar={(motivo, naoAvisar) =>
                                    decidirFerias(empresaId, s.id, "APROVADA", motivo, naoAvisar)
                                  }
                                >
                                  <Check className="size-4" />
                                  Aprovar
                                </BotaoDecisao>
                                <BotaoDecisao
                                  titulo="Reprovar férias"
                                  motivo="obrigatorio"
                                  podeAvisar={podeAvisar}
                                  sucesso="Férias reprovadas."
                                  onConfirmar={(motivo, naoAvisar) =>
                                    decidirFerias(empresaId, s.id, "REPROVADA", motivo, naoAvisar)
                                  }
                                >
                                  <X className="size-4" />
                                </BotaoDecisao>
                              </>
                            )}
                            {s.status === "APROVADA" && (
                              <BotaoDecisao
                                titulo="Cancelar férias"
                                motivo="opcional"
                                podeAvisar={podeAvisar}
                                sucesso="Férias canceladas."
                                onConfirmar={(motivo, naoAvisar) =>
                                  decidirFerias(empresaId, s.id, "CANCELADA", motivo, naoAvisar)
                                }
                              >
                                Cancelar
                              </BotaoDecisao>
                            )}
                            {s.status === "APROVADA" && foraDoPrazo > 0 && (
                              <Button
                                variant="ghost"
                                size="sm"
                                title={
                                  s.dobraPagaEm
                                    ? "Desfazer o registro de dobra paga"
                                    : "Registrar que a dobra destas férias já foi paga — tira o colaborador de Em dobra"
                                }
                                onClick={async () => {
                                  const paga = !s.dobraPagaEm;
                                  const r = await registrarDobraPaga(empresaId, s.id, paga);
                                  if (r.ok) toast.success(paga ? "Dobra registrada como paga." : "Registro de dobra paga desfeito.");
                                  else toast.error(r.error);
                                }}
                              >
                                {s.dobraPagaEm ? "Desfazer dobra" : "Dobra paga"}
                              </Button>
                            )}
                            {s.status !== "APROVADA" && (
                              <BotaoExcluir
                                onConfirm={async () => {
                                  const r = await excluirSolicitacaoFerias(empresaId, s.id);
                                  if (r.ok) toast.success("Solicitação excluída.");
                                  else toast.error(r.error);
                                }}
                              />
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
