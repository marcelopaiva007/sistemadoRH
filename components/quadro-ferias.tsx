"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Palmtree, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { marcarCienteFerias } from "@/lib/actions/rh-ferias";
import { FAIXA_LABEL, GRUPO_QUADRO_LABEL, type Faixa, type GrupoQuadro } from "@/lib/ferias-faixas";
import type { LinhaQuadro } from "@/lib/ferias-carteira";
import { formatarData, paraInputDate } from "@/lib/datas";

export function BadgeFaixa({ faixa, sufixo = "" }: { faixa: Faixa; sufixo?: string }) {
  return (
    <Badge variant={faixa === "EM_DOBRA" || faixa === "URGENTE" ? "destructive" : "secondary"}>
      {FAIXA_LABEL[faixa]}
      {sufixo}
    </Badge>
  );
}

const GRUPOS: GrupoQuadro[] = ["VENCIDA", "VAI_VENCER", "PROGRAMADA"];
const MOSTRAR = 10;

/**
 * Quadro de avisos de férias: quem completou o período e ainda não programou,
 * quem completa nos próximos 30 dias e quem já tem data. Informa — não entra no
 * contador de Pendências.
 *
 * No Dashboard some quem o RH marcou como ciente; na tela de Férias fica todo
 * mundo, com a marca.
 */
export function QuadroFerias({
  linhas,
  onde,
  hrefTudo,
}: {
  linhas: LinhaQuadro[];
  onde: "dashboard" | "ferias";
  hrefTudo?: string;
}) {
  const router = useRouter();
  const [grupo, setGrupo] = useState<GrupoQuadro>("VENCIDA");
  const [tudo, setTudo] = useState(false);
  const [gravando, setGravando] = useState<string | null>(null);

  const daTela = onde === "dashboard" ? linhas.filter((l) => l.noDashboard) : linhas;
  const doGrupo = daTela.filter((l) => l.grupo === grupo);
  const visiveis = tudo ? doGrupo : doGrupo.slice(0, MOSTRAR);

  async function ciente(l: LinhaQuadro, marcar: boolean) {
    const chave = `${l.colaboradorId}:${paraInputDate(l.periodoInicio)}`;
    setGravando(chave);
    const r = await marcarCienteFerias(l.empresaId, l.colaboradorId, paraInputDate(l.periodoInicio), marcar);
    setGravando(null);
    if (r.ok) {
      toast.success(marcar ? "Ciente. Volta ao Dashboard quando chegar a hora de planejar." : "Aviso de volta ao Dashboard.");
      router.refresh();
    } else toast.error(r.error);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Palmtree className="size-4" />
          Quadro de avisos de férias
        </CardTitle>
        <CardDescription>
          Só para acompanhar; só quem tem etiqueta de prazo já conta em Pendências.{" "}
          {onde === "dashboard" ? (
            <>
              &quot;Ciente&quot; tira a pessoa daqui até chegar a hora de planejar.
              {hrefTudo && (
                <>
                  {" "}
                  <Link href={hrefTudo} className="text-primary hover:underline">
                    Ver todos na tela de Férias
                  </Link>
                </>
              )}
            </>
          ) : (
            "Mostra também quem já foi marcado como ciente no Dashboard."
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Grupo do quadro">
          {GRUPOS.map((g) => (
            <button
              key={g}
              type="button"
              aria-pressed={grupo === g}
              onClick={() => {
                setGrupo(g);
                setTudo(false);
              }}
              className={
                grupo === g
                  ? "rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
                  : "rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
              }
            >
              {GRUPO_QUADRO_LABEL[g]} ({daTela.filter((l) => l.grupo === g).length})
            </button>
          ))}
        </div>

        {doGrupo.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">Ninguém neste grupo.</p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <Table compacta>
              <TableHeader>
                <TableRow>
                  <TableHead>Colaborador</TableHead>
                  <TableHead>Empresa</TableHead>
                  <TableHead>Setor</TableHead>
                  <TableHead>{grupo === "VENCIDA" ? "Período vencido" : "Período"}</TableHead>
                  <TableHead className="text-right">{grupo === "PROGRAMADA" ? "Dias" : "Saldo"}</TableHead>
                  {grupo === "PROGRAMADA" ? (
                    <TableHead>Começa em</TableHead>
                  ) : (
                    <>
                      <TableHead>Gozar até</TableHead>
                      {grupo === "VENCIDA" && <TableHead>Começar até</TableHead>}
                    </>
                  )}
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {visiveis.map((l) => {
                  const chave = `${l.colaboradorId}:${paraInputDate(l.periodoInicio)}`;
                  return (
                    <TableRow key={chave}>
                      <TableCell>
                        <Link
                          href={`/rh/${l.empresaId}/colaboradores/${l.colaboradorId}?tab=ferias`}
                          className="font-medium hover:underline"
                        >
                          {l.nome}
                        </Link>
                      </TableCell>
                      <TableCell className="text-muted-foreground">{l.empresa}</TableCell>
                      <TableCell className="text-muted-foreground">{l.setor}</TableCell>
                      <TableCell className="tabular-nums">
                        {formatarData(l.periodoInicio)} — {formatarData(l.periodoFim)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{l.dias}</TableCell>
                      {grupo === "PROGRAMADA" ? (
                        <TableCell className="tabular-nums">{formatarData(l.programadaPara)}</TableCell>
                      ) : (
                        <>
                          <TableCell className="tabular-nums">{formatarData(l.gozarAte)}</TableCell>
                          {grupo === "VENCIDA" && (
                            <TableCell className="tabular-nums">
                              {l.faixa === "EM_DOBRA" ? "já passou" : formatarData(l.comecarAte)}
                            </TableCell>
                          )}
                        </>
                      )}
                      <TableCell className="text-right">
                        {l.emAnaliseAte ? (
                          <Badge variant="outline">Em análise até {formatarData(l.emAnaliseAte)}</Badge>
                        ) : l.faixa ? (
                          // Pendência não aceita "ciente": só sai com programação.
                          <BadgeFaixa faixa={l.faixa} />
                        ) : l.ciente ? (
                          <span className="inline-flex items-center gap-1">
                            <Badge variant="outline">Ciente</Badge>
                            <Button
                              variant="ghost"
                              size="sm"
                              title="Voltar a mostrar no Dashboard"
                              disabled={gravando === chave}
                              onClick={() => ciente(l, false)}
                            >
                              <Undo2 className="size-4" />
                            </Button>
                          </span>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={gravando === chave}
                            onClick={() => ciente(l, true)}
                          >
                            <Check className="size-4" />
                            Ciente
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
        {doGrupo.length > MOSTRAR && (
          <Button variant="ghost" size="sm" onClick={() => setTudo((v) => !v)}>
            {tudo ? "Mostrar menos" : `Mostrar todos (${doGrupo.length})`}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
