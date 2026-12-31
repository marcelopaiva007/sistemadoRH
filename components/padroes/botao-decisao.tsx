"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import type { ActionResult } from "@/lib/constants";

/** A caixa que vale para UMA decisão, mesmo com o aviso do tipo ligado. */
export function CaixaNaoAvisar({ marcada, onMudar }: { marcada: boolean; onMudar: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-[13px]">
      <input type="checkbox" checked={marcada} onChange={(e) => onMudar(e.target.checked)} className="size-4" />
      Não avisar o colaborador
    </label>
  );
}

/**
 * Aprovar, reprovar ou cancelar na ficha. Só abre a janela quando há o que
 * perguntar — motivo ou aviso; aprovar com o aviso desligado segue um clique.
 */
export function BotaoDecisao({
  children,
  titulo,
  motivo = "nao",
  podeAvisar,
  sucesso,
  onConfirmar,
}: {
  children: ReactNode;
  titulo: string;
  motivo?: "nao" | "opcional" | "obrigatorio";
  /** O aviso deste tipo de decisão está ligado em Configuração → Lembretes. */
  podeAvisar: boolean;
  sucesso: string;
  onConfirmar: (motivo: string, naoAvisar: boolean) => Promise<ActionResult>;
}) {
  const [aberto, setAberto] = useState(false);
  const [texto, setTexto] = useState("");
  const [naoAvisar, setNaoAvisar] = useState(false);
  const [enviando, setEnviando] = useState(false);

  async function confirmar() {
    setEnviando(true);
    const r = await onConfirmar(texto.trim(), naoAvisar);
    setEnviando(false);
    if (!r.ok) {
      toast.error(r.error);
      return;
    }
    toast.success(sucesso);
    setAberto(false);
    setTexto("");
    setNaoAvisar(false);
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        title={titulo}
        disabled={enviando}
        onClick={() => (motivo === "nao" && !podeAvisar ? confirmar() : setAberto(true))}
      >
        {children}
      </Button>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{titulo}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {motivo !== "nao" && (
              <Textarea
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                rows={2}
                placeholder={
                  (motivo === "obrigatorio" ? "Motivo" : "Motivo (opcional)") +
                  (podeAvisar && !naoAvisar ? " — vai na mensagem ao colaborador" : " — fica só na auditoria")
                }
              />
            )}
            {podeAvisar && <CaixaNaoAvisar marcada={naoAvisar} onMudar={setNaoAvisar} />}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAberto(false)}>
              Voltar
            </Button>
            <Button
              disabled={enviando || (motivo === "obrigatorio" && texto.trim().length < 5)}
              onClick={confirmar}
            >
              {enviando ? "Gravando..." : "Confirmar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
