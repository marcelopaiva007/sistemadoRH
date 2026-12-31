"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Clock } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CamposDuracao } from "@/components/campos-duracao";
import { ajustarDuracaoAusencia } from "@/lib/actions/rh-ausencias";
import type { Duracao } from "@/lib/abono-periodo";
import { CampoData, FormularioAction } from "@/app/(app)/rh/[empresaId]/colaboradores/[colaboradorId]/campos";

/** Corrige dias ou horas de uma ausência pendente, antes de validar. */
export function EditarDuracaoAusencia({
  empresaId,
  ausencia,
}: {
  empresaId: string;
  ausencia: Duracao & { id: string; dataInicio: Date; dataFim: Date };
}) {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  return (
    <Dialog open={aberto} onOpenChange={setAberto}>
      <DialogTrigger
        render={
          <button
            type="button"
            className="inline-flex items-center gap-1.5 text-[13px] text-primary hover:underline"
          />
        }
      >
        <Clock className="size-3.5" />
        Ajustar dias ou horas
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ajustar dias ou horas da ausência</DialogTitle>
        </DialogHeader>
        <FormularioAction
          action={ajustarDuracaoAusencia.bind(null, empresaId, ausencia.id)}
          textoBotao="Salvar"
          mensagemSucesso="Ausência ajustada. Agora é só validar."
          onSuccess={() => {
            setAberto(false);
            router.refresh();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <CampoData name="dataInicio" label="Início" defaultValue={ausencia.dataInicio} />
            <CampoData name="dataFim" label="Fim" defaultValue={ausencia.dataFim} />
          </div>
          <CamposDuracao inicial={ausencia} idPrefixo={`aus-${ausencia.id}`} />
        </FormularioAction>
      </DialogContent>
    </Dialog>
  );
}
