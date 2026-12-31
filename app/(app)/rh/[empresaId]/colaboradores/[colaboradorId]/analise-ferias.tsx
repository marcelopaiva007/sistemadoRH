"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Hourglass } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { colocarFeriasEmAnalise, encerrarAnaliseFerias } from "@/lib/actions/rh-ferias";
import { formatarData, paraInputDate } from "@/lib/datas";
import { Campo, CampoData, FormularioAction } from "./campos";

export type AnaliseAberta = {
  id: string;
  periodoAquisitivoInicio: Date;
  motivo: string;
  revisarEm: Date;
  criadaPorNome: string | null;
};

/** Colocar em análise, marcar nova data ou encerrar — por período aquisitivo. */
export function AcoesAnalise({
  empresaId,
  colaboradorId,
  periodo,
  analise,
}: {
  empresaId: string;
  colaboradorId: string;
  periodo: { inicio: Date; fim: Date };
  analise: AnaliseAberta | null;
}) {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  const [encerrando, setEncerrando] = useState(false);

  return (
    <>
      <span className="-ml-2 flex flex-wrap gap-1">
        <Button variant="ghost" size="sm" onClick={() => setAberto(true)}>
          <Hourglass className="size-4" />
          {analise ? "Nova data" : "Colocar em análise"}
        </Button>
        {analise && (
          <Button
            variant="ghost"
            size="sm"
            disabled={encerrando}
            onClick={async () => {
              setEncerrando(true);
              const r = await encerrarAnaliseFerias(empresaId, analise.id);
              setEncerrando(false);
              if (r.ok) {
                toast.success("Análise encerrada. O período voltou à situação normal.");
                router.refresh();
              } else toast.error(r.error);
            }}
          >
            Encerrar análise
          </Button>
        )}
      </span>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{analise ? "Nova data de revisão" : "Colocar em análise"}</DialogTitle>
            <DialogDescription>
              Período {formatarData(periodo.inicio)} a {formatarData(periodo.fim)}. Sai das pendências até a data de
              revisão; saldo e prazos não mudam. Só o RH vê o motivo, e ninguém é avisado.
            </DialogDescription>
          </DialogHeader>
          <FormularioAction
            action={colocarFeriasEmAnalise.bind(null, empresaId, colaboradorId, paraInputDate(periodo.inicio))}
            textoBotao={analise ? "Salvar nova data" : "Colocar em análise"}
            mensagemSucesso={analise ? "Nova data de revisão marcada." : "Período em análise."}
            onSuccess={() => {
              setAberto(false);
              router.refresh();
            }}
          >
            <Campo label="Motivo">
              <Textarea
                name="motivo"
                rows={3}
                required
                minLength={5}
                defaultValue={analise?.motivo ?? ""}
                placeholder="Ex.: aguardando parecer da contabilidade sobre a dobra"
              />
            </Campo>
            <CampoData name="revisarEm" label="Revisar em" defaultValue={analise?.revisarEm} required />
          </FormularioAction>
        </DialogContent>
      </Dialog>
    </>
  );
}
