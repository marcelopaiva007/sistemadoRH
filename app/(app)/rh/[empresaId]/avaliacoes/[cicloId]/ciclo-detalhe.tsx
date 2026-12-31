"use client";

import { Fragment, useActionState, useState } from "react";
import { toast } from "sonner";
import { Pencil, Plus, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  editarCiclo,
  encerrarCiclo,
  gerarAvaliacoes,
  adicionarAvaliadorExtra,
  enviarConvitesDoCiclo,
  previaConvitesDoCiclo,
  salvarNotasAvaliacao,
  excluirAvaliacao,
  type PreviaConvites,
} from "@/lib/actions/rh-avaliacao";
import {
  NIVEIS_POTENCIAL,
  faixaDesempenho,
  potencialLabel,
  tipoAvaliadorLabel,
  tipoCicloLabel,
} from "@/lib/constants-avaliacao";
import { formatarData, paraInputDate } from "@/lib/datas";
import type { OpcaoCatalogo } from "@/lib/catalogos";
import type { ActionResult } from "@/lib/constants";
import { Trilha } from "@/components/trilha";

const initialState: ActionResult = { ok: true };
const classeSelect =
  "h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

type Avaliacao = {
  id: string;
  colaboradorId: string;
  tipoAvaliador: string;
  avaliadorId: string;
  avaliadorNome: string | null;
  notaFinal: number | null;
  potencial: string | null;
  pontosFortes: string | null;
  pontosDesenvolvimento: string | null;
  comentarios: string | null;
  status: string;
  concluidaEm: Date | null;
  colaborador: { nome: string; setor: { nome: string } };
  notas: { competencia: string; nota: number }[];
};

type Ciclo = {
  id: string;
  empresaId: string;
  nome: string;
  tipo: string;
  periodoAvaliado: string | null;
  dataInicio: Date;
  dataFim: Date;
  encerrado: boolean;
};

export function CicloDetalhe({
  empresaId,
  ciclo,
  avaliacoes,
  colaboradores,
  competenciasDisponiveis,
}: {
  empresaId: string;
  ciclo: Ciclo;
  avaliacoes: Avaliacao[];
  colaboradores: { id: string; nome: string }[];
  competenciasDisponiveis: OpcaoCatalogo[];
}) {
  const [gerando, setGerando] = useState(false);
  const [encerrando, setEncerrando] = useState(false);
  const [convidando, setConvidando] = useState(false);
  const [previa, setPrevia] = useState<PreviaConvites | null>(null);
  const [editarAberto, setEditarAberto] = useState(false);
  const [preencher, setPreencher] = useState<Avaliacao | null>(null);
  const [adicionarAberto, setAdicionarAberto] = useState(false);

  const nineBox = montarNineBox(avaliacoes);

  return (
    <div className="space-y-6">
      <Trilha empresaId={empresaId} atual={ciclo.nome} />

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1>{ciclo.nome}</h1>
            <Badge variant={ciclo.encerrado ? "secondary" : "default"}>
              {ciclo.encerrado ? "Encerrado" : "Aberto"}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {tipoCicloLabel(ciclo.tipo)} · {formatarData(ciclo.dataInicio)} a {formatarData(ciclo.dataFim)}
          </p>
          <p className="text-sm text-muted-foreground">
            Período avaliado: {ciclo.periodoAvaliado ?? "não informado — preencha em Editar ciclo"}
          </p>
        </div>
        {!ciclo.encerrado && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={gerando}
              onClick={async () => {
                setGerando(true);
                const r = await gerarAvaliacoes(empresaId, ciclo.id);
                setGerando(false);
                if (r.ok) toast.success("Avaliações geradas.");
                else toast.error(r.error);
              }}
            >
              {gerando ? "Gerando..." : "Gerar avaliações"}
            </Button>
            <Dialog open={editarAberto} onOpenChange={setEditarAberto}>
              <DialogTrigger render={<Button variant="outline" />}>
                <Pencil className="size-4" />
                Editar ciclo
              </DialogTrigger>
              <DialogContent>
                <EditarCicloForm
                  empresaId={empresaId}
                  ciclo={ciclo}
                  onSuccess={() => setEditarAberto(false)}
                />
              </DialogContent>
            </Dialog>
            <Button
              variant="outline"
              disabled={convidando}
              onClick={async () => {
                setConvidando(true);
                const r = await previaConvitesDoCiclo(empresaId, ciclo.id);
                setConvidando(false);
                if (r.ok && r.previa) setPrevia(r.previa);
                else if (!r.ok) toast.error(r.error);
              }}
            >
              <Send className="size-4" />
              {convidando ? "Aguarde..." : "Convidar por Telegram"}
            </Button>
            {ciclo.tipo === "360" && (
              <Dialog open={adicionarAberto} onOpenChange={setAdicionarAberto}>
                <DialogTrigger render={<Button variant="outline" />}>
                  <Plus className="size-4" />
                  Avaliador extra
                </DialogTrigger>
                <DialogContent>
                  <AdicionarAvaliadorForm
                    empresaId={empresaId}
                    cicloId={ciclo.id}
                    colaboradores={colaboradores}
                    onSuccess={() => setAdicionarAberto(false)}
                  />
                </DialogContent>
              </Dialog>
            )}
            <Button
              variant="destructive"
              disabled={encerrando}
              onClick={async () => {
                setEncerrando(true);
                const r = await encerrarCiclo(empresaId, ciclo.id);
                setEncerrando(false);
                if (r.ok) toast.success("Ciclo encerrado.");
                else toast.error(r.error);
              }}
            >
              {encerrando ? "Encerrando..." : "Encerrar ciclo"}
            </Button>
          </div>
        )}
      </div>

      {nineBox.algumaCelulaPreenchida && (
        <Card>
          <CardHeader>
            <CardTitle>Nine-box</CardTitle>
            <CardDescription>
              Desempenho (média das competências na avaliação do gestor) × potencial, informado pelo
              gestor.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <NineBoxGrid nineBox={nineBox} />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Avaliações</CardTitle>
          <CardDescription>Uma linha por avaliador de cada colaborador.</CardDescription>
        </CardHeader>
        <CardContent>
          {avaliacoes.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Nenhuma avaliação gerada ainda. Use &quot;Gerar avaliações&quot; acima.
            </p>
          ) : (
            <div className="rounded-md border">
              <Table compacta>
                <TableHeader>
                  <TableRow>
                    <TableHead>Colaborador</TableHead>
                    <TableHead>Setor</TableHead>
                    <TableHead>Avaliador</TableHead>
                    <TableHead>Nota</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="w-32 text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {avaliacoes.map((a) => (
                    <TableRow key={a.id}>
                      <TableCell className="font-medium">{a.colaborador.nome}</TableCell>
                      <TableCell className="text-muted-foreground">{a.colaborador.setor.nome}</TableCell>
                      <TableCell>
                        {tipoAvaliadorLabel(a.tipoAvaliador)}
                        {a.avaliadorNome && <span className="ml-1.5 text-muted-foreground">({a.avaliadorNome})</span>}
                      </TableCell>
                      <TableCell className="tabular-nums">{a.notaFinal ? a.notaFinal.toFixed(1) : "—"}</TableCell>
                      <TableCell>
                        <Badge variant={a.status === "CONCLUIDA" ? "default" : "outline"}>
                          {a.status === "CONCLUIDA" ? "Concluída" : "Pendente"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="sm" onClick={() => setPreencher(a)}>
                            {a.status === "CONCLUIDA" ? "Ver / editar" : "Preencher"}
                          </Button>
                          <BotaoExcluirAvaliacao
                            onConfirm={async () => {
                              const r = await excluirAvaliacao(empresaId, a.id);
                              if (r.ok) toast.success("Avaliação excluída.");
                              else toast.error(r.error);
                            }}
                          />
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Disparo em massa não pode ser um clique só: a mensagem vai para o
          Telegram pessoal de dezenas de pessoas e não tem como voltar atrás. */}
      <Dialog open={!!previa} onOpenChange={(aberto) => !aberto && setPrevia(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Convidar por Telegram</DialogTitle>
          </DialogHeader>
          {previa && (
            <div className="space-y-3 text-sm">
              <p>
                <strong>{previa.comTelegram} pessoa(s)</strong> vão receber agora — uma mensagem por
                pessoa, não uma por avaliação. Quem já respondeu tudo não recebe.
              </p>
              {previa.exemplos.map((e) => (
                <div key={e.titulo} className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">
                    {e.titulo} ({e.quantos})
                  </p>
                  <div className="whitespace-pre-line rounded-md border bg-muted/40 p-3">{e.texto}</div>
                </div>
              ))}
              {previa.semTelegram.length > 0 && (
                <p className="text-muted-foreground">
                  Sem Telegram vinculado, ficam de fora ({previa.semTelegram.length}):{" "}
                  {previa.semTelegram.join(", ")}.
                </p>
              )}
              <p className="text-muted-foreground">
                Pode repetir depois — vira cobrança de quem falta.
              </p>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPrevia(null)}>
              Cancelar
            </Button>
            <Button
              disabled={convidando || !previa || previa.comTelegram === 0}
              onClick={async () => {
                setConvidando(true);
                const r = await enviarConvitesDoCiclo(empresaId, ciclo.id);
                setConvidando(false);
                setPrevia(null);
                if (r.ok && r.resultado) {
                  const { enviados, falhas, semTelegram } = r.resultado;
                  toast.success(
                    `${enviados} convite(s) enviado(s).` +
                      (falhas > 0 ? ` ${falhas} falharam.` : "") +
                      (semTelegram > 0 ? ` ${semTelegram} sem Telegram vinculado.` : ""),
                  );
                } else if (!r.ok) {
                  toast.error(r.error);
                }
              }}
            >
              {convidando ? "Enviando..." : `Enviar a ${previa?.comTelegram ?? 0} pessoa(s)`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!preencher} onOpenChange={(open) => !open && setPreencher(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          {preencher && (
            <PreencherAvaliacaoForm
              empresaId={empresaId}
              avaliacao={preencher}
              competenciasDisponiveis={competenciasDisponiveis}
              onSuccess={() => setPreencher(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EditarCicloForm({
  empresaId,
  ciclo,
  onSuccess,
}: {
  empresaId: string;
  ciclo: Ciclo;
  onSuccess: () => void;
}) {
  const [state, formAction, isPending] = useActionState(async (prev: ActionResult, fd: FormData) => {
    const result = await editarCiclo(empresaId, ciclo.id, prev, fd);
    if (result.ok) {
      toast.success("Ciclo atualizado.");
      onSuccess();
    }
    return result;
  }, initialState);

  return (
    <form action={formAction} className="space-y-4">
      <DialogHeader>
        <DialogTitle>Editar ciclo</DialogTitle>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor="ciclo-nome">Nome</Label>
        <Input id="ciclo-nome" name="nome" defaultValue={ciclo.nome} required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="ciclo-periodo">Período avaliado</Label>
        <Input
          id="ciclo-periodo"
          name="periodoAvaliado"
          defaultValue={ciclo.periodoAvaliado ?? ""}
          placeholder="Ex.: 2º semestre de 2026"
          maxLength={60}
          required
        />
        <p className="text-xs text-muted-foreground">É o que o convite do Telegram cita.</p>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="ciclo-inicio">Início</Label>
          <Input
            id="ciclo-inicio"
            name="dataInicio"
            type="date"
            defaultValue={paraInputDate(ciclo.dataInicio)}
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="ciclo-fim">Fim</Label>
          <Input
            id="ciclo-fim"
            name="dataFim"
            type="date"
            defaultValue={paraInputDate(ciclo.dataFim)}
            required
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        As respostas já dadas não mudam. Vale só para esta empresa: o mesmo ciclo em outro CNPJ é
        alterado lá.
      </p>
      {!state.ok && (
        <Alert variant="destructive">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button type="submit" disabled={isPending}>
          {isPending ? "Salvando..." : "Salvar"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function montarNineBox(avaliacoes: Avaliacao[]) {
  const grid: Record<string, Record<string, { nome: string; nota: number }[]>> = {
    ALTO: { BAIXO: [], MEDIO: [], ALTO: [] },
    MEDIO: { BAIXO: [], MEDIO: [], ALTO: [] },
    BAIXO: { BAIXO: [], MEDIO: [], ALTO: [] },
  };
  let algumaCelulaPreenchida = false;

  for (const a of avaliacoes) {
    if (a.tipoAvaliador !== "GESTOR" || a.status !== "CONCLUIDA" || a.notaFinal === null || !a.potencial) continue;
    const desempenho = faixaDesempenho(a.notaFinal);
    grid[a.potencial]?.[desempenho]?.push({ nome: a.colaborador.nome, nota: a.notaFinal });
    algumaCelulaPreenchida = true;
  }

  return { grid, algumaCelulaPreenchida };
}

function NineBoxGrid({ nineBox }: { nineBox: ReturnType<typeof montarNineBox> }) {
  const linhas = ["ALTO", "MEDIO", "BAIXO"] as const;
  const colunas = ["BAIXO", "MEDIO", "ALTO"] as const;

  return (
    <div className="overflow-x-auto">
      <div className="grid min-w-[520px] grid-cols-[100px_repeat(3,1fr)] gap-2">
        <div />
        {colunas.map((c) => (
          <div key={c} className="text-center text-xs font-medium text-muted-foreground">
            Desempenho {potencialLabel(c).toLowerCase()}
          </div>
        ))}
        {linhas.map((linha) => (
          <Fragment key={linha}>
            <div className="flex items-center justify-end pr-2 text-xs font-medium text-muted-foreground">
              Potencial {potencialLabel(linha).toLowerCase()}
            </div>
            {colunas.map((coluna) => {
              const pessoas = nineBox.grid[linha][coluna];
              return (
                <div key={`${linha}-${coluna}`} className="min-h-20 rounded-md border bg-card p-2">
                  {pessoas.length === 0 ? (
                    <span className="text-xs text-muted-foreground/50">—</span>
                  ) : (
                    <ul className="space-y-1">
                      {pessoas.map((p, i) => (
                        <li key={i} className="text-xs">
                          {p.nome}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

function AdicionarAvaliadorForm({
  empresaId,
  cicloId,
  colaboradores,
  onSuccess,
}: {
  empresaId: string;
  cicloId: string;
  colaboradores: { id: string; nome: string }[];
  onSuccess: () => void;
}) {
  const [colaboradorId, setColaboradorId] = useState("");
  const [state, formAction, isPending] = useActionState(async (prev: ActionResult, fd: FormData) => {
    if (!colaboradorId) return { ok: false, error: "Escolha quem vai ser avaliado." };
    const result = await adicionarAvaliadorExtra(empresaId, cicloId, colaboradorId, prev, fd);
    if (result.ok) {
      toast.success("Avaliador adicionado.");
      onSuccess();
    }
    return result;
  }, initialState);

  return (
    <form action={formAction} className="space-y-4">
      <DialogHeader>
        <DialogTitle>Adicionar avaliador extra</DialogTitle>
      </DialogHeader>
      <div className="space-y-2">
        <Label>Colaborador avaliado</Label>
        <select
          value={colaboradorId}
          onChange={(e) => setColaboradorId(e.target.value)}
          required
          className={classeSelect}
        >
          <option value="" disabled>
            Escolha quem vai ser avaliado
          </option>
          {colaboradores.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nome}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="tipoAvaliador">Tipo</Label>
        <select id="tipoAvaliador" name="tipoAvaliador" required defaultValue="" className={classeSelect}>
          <option value="" disabled>
            Par ou subordinado?
          </option>
          <option value="PAR">Par</option>
          <option value="SUBORDINADO">Subordinado</option>
        </select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="avaliadorId">Quem avalia</Label>
        <select id="avaliadorId" name="avaliadorId" required defaultValue="" className={classeSelect}>
          <option value="" disabled>
            Escolha o avaliador
          </option>
          {colaboradores.filter((c) => c.id !== colaboradorId).map((c) => (
            <option key={c.id} value={c.id}>
              {c.nome}
            </option>
          ))}
        </select>
      </div>
      {!state.ok && (
        <Alert variant="destructive">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button type="submit" disabled={isPending}>
          {isPending ? "Adicionando..." : "Adicionar"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function PreencherAvaliacaoForm({
  empresaId,
  avaliacao,
  competenciasDisponiveis,
  onSuccess,
}: {
  empresaId: string;
  avaliacao: Avaliacao;
  competenciasDisponiveis: OpcaoCatalogo[];
  onSuccess: () => void;
}) {
  const [state, formAction, isPending] = useActionState(async (prev: ActionResult, fd: FormData) => {
    const result = await salvarNotasAvaliacao(empresaId, avaliacao.id, prev, fd);
    if (result.ok) {
      toast.success("Avaliação salva.");
      onSuccess();
    }
    return result;
  }, initialState);

  const notaDe = (competencia: string) => avaliacao.notas.find((n) => n.competencia === competencia)?.nota ?? "";

  return (
    <form action={formAction} className="space-y-4">
      <DialogHeader>
        <DialogTitle>
          {avaliacao.colaborador.nome} — {tipoAvaliadorLabel(avaliacao.tipoAvaliador)}
        </DialogTitle>
      </DialogHeader>

      <div className="grid gap-3 sm:grid-cols-2">
        {competenciasDisponiveis.map((c) => (
          <div key={c.value} className="space-y-1.5">
            <Label className="text-xs font-medium text-muted-foreground">{c.label}</Label>
            <select name={`nota_${c.value}`} required defaultValue={notaDe(c.value)} className={classeSelect}>
              <option value="" disabled>
                Nota
              </option>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>

      {avaliacao.tipoAvaliador === "GESTOR" && (
        <div className="space-y-1.5">
          <Label className="text-xs font-medium text-muted-foreground">
            Potencial (alimenta o nine-box)
          </Label>
          <select name="potencial" defaultValue={avaliacao.potencial ?? ""} className={classeSelect}>
            <option value="">Não informar</option>
            {NIVEIS_POTENCIAL.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="space-y-1.5">
        <Label className="text-xs font-medium text-muted-foreground">Pontos fortes</Label>
        <Textarea name="pontosFortes" rows={2} defaultValue={avaliacao.pontosFortes ?? ""} />
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs font-medium text-muted-foreground">Pontos de desenvolvimento</Label>
        <Textarea name="pontosDesenvolvimento" rows={2} defaultValue={avaliacao.pontosDesenvolvimento ?? ""} />
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs font-medium text-muted-foreground">Comentários</Label>
        <Textarea name="comentarios" rows={2} defaultValue={avaliacao.comentarios ?? ""} />
      </div>

      {!state.ok && (
        <Alert variant="destructive">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button type="submit" disabled={isPending}>
          {isPending ? "Salvando..." : "Salvar"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function BotaoExcluirAvaliacao({ onConfirm }: { onConfirm: () => Promise<void> }) {
  const [confirmando, setConfirmando] = useState(false);

  if (confirmando) {
    return (
      <div className="flex gap-1">
        <Button
          variant="destructive"
          size="sm"
          onClick={async () => {
            await onConfirm();
            setConfirmando(false);
          }}
        >
          Confirmar
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setConfirmando(false)}>
          Cancelar
        </Button>
      </div>
    );
  }

  return (
    <Button variant="ghost" size="sm" onClick={() => setConfirmando(true)}>
      Excluir
    </Button>
  );
}
