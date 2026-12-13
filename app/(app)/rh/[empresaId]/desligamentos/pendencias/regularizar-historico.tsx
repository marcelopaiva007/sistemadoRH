"use client";

import { useState } from "react";
import { toast } from "sonner";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { confirmarRegularizacao, previaRegularizacao, type PreviaDaRegularizacao } from "@/lib/actions/desligamentos-regularizacao";

/**
 * Regularizar de uma vez os desligamentos anteriores a 16/08/2026 (v1.223.0):
 * prévia com o que muda em cada ficha, e só grava quando a diretoria confirma.
 * As regras estão em lib/desligamentos/regularizacao.ts.
 */
export function RegularizarHistorico({ empresaId }: { empresaId: string }) {
  const [aberto, setAberto] = useState(false);
  const [previa, setPrevia] = useState<PreviaDaRegularizacao | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [gravando, setGravando] = useState(false);

  async function abrir() {
    setAberto(true);
    setCarregando(true);
    setPrevia(await previaRegularizacao(empresaId));
    setCarregando(false);
  }

  async function confirmar() {
    setGravando(true);
    const r = await confirmarRegularizacao(empresaId);
    setGravando(false);
    if (r.ok) {
      toast.success(`${r.total} ficha(s) antigas regularizadas.`);
      setAberto(false);
    } else toast.error(r.error);
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <History className="size-4" /> Desligamentos antigos (antes de 16/08/2026)
        </CardTitle>
        <CardDescription>
          Saídas de antes do sistema cujo setor ou causa ninguém registrou na época. A regularização preenche a causa quando o motivo legal já
          diz (pedido de demissão, fim de contrato…), deduz o setor pelo cargo só quando a maioria clara de quem tem o mesmo cargo está num
          setor, e marca o resto como &quot;sem registro (anterior ao sistema)&quot;. Nada é inventado, e cada ficha guarda o que foi feito.
          Saídas a partir de 16/08/2026 não entram: essas o RH e o gestor ainda conseguem responder.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="outline" onClick={abrir}>
          Ver o que seria regularizado
        </Button>
      </CardContent>

      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Regularizar desligamentos antigos</DialogTitle>
          </DialogHeader>
          {carregando || !previa ? (
            <p className="text-sm text-muted-foreground">Calculando…</p>
          ) : !previa.ok ? (
            <p className="text-sm text-destructive">{previa.error}</p>
          ) : previa.total === 0 ? (
            <p className="text-sm">Nenhuma ficha antiga pendente — o histórico já está regularizado.</p>
          ) : (
            <>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                <li>
                  <strong>{previa.total}</strong> fichas de saídas anteriores a 16/08/2026.
                </li>
                <li>
                  Causa pelo motivo legal: <strong>{previa.causaPeloMotivo}</strong> · causa &quot;sem registro&quot;:{" "}
                  <strong>{previa.causaSemRegistro}</strong>
                </li>
                <li>
                  Setor deduzido pelo cargo: <strong>{previa.setorDeduzido}</strong> · setor sem registro (fica &quot;Não definido&quot;):{" "}
                  <strong>{previa.setorSemDeducao}</strong>
                </li>
              </ul>
              <div className="max-h-80 overflow-y-auto">
                <Table compacta>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Pessoa</TableHead>
                      <TableHead>Saída</TableHead>
                      <TableHead>Causa que será gravada</TableHead>
                      <TableHead>Setor</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {previa.linhas.map((l, i) => (
                      <TableRow key={i}>
                        <TableCell className="font-medium">{l.nome}</TableCell>
                        <TableCell>{l.data}</TableCell>
                        <TableCell>{l.causa ?? "— (já tinha)"}</TableCell>
                        <TableCell>{l.setor ? `${l.setor} (pelo cargo)` : l.setorSemDeducao ? "Sem registro" : "— (já tinha)"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <DialogFooter>
                <Button onClick={confirmar} disabled={gravando}>
                  {gravando ? "Gravando…" : `Regularizar ${previa.total} fichas`}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
