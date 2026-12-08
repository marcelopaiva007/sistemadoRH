"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { gerarLinkVinculoTelegram } from "@/lib/actions/rh-colaboradores";

/**
 * "Link de vínculo do Telegram" (O.S. 08/12/2026, item 4).
 *
 * Gera o link individual t.me/<bot>?start=<código> e copia para a área de
 * transferência — o RH cola no WhatsApp do colaborador. A pessoa toca no link,
 * toca em "Iniciar" e o Telegram dela fica vinculado a esta ficha, sem
 * compartilhar contato nem digitar CPF.
 *
 * O link aparece também na tela: copiar para a área de transferência falha em
 * alguns navegadores (aba sem foco, permissão negada), e aí o RH copia à mão.
 */
export function LinkVinculoTelegramButton({
  empresaId,
  colaboradorId,
  nome,
}: {
  empresaId: string;
  colaboradorId: string;
  nome: string;
}) {
  const [gerando, setGerando] = useState(false);
  const [link, setLink] = useState<{ url: string; dias: number } | null>(null);

  async function gerar() {
    setGerando(true);
    const r = await gerarLinkVinculoTelegram(empresaId, colaboradorId);
    setGerando(false);
    if (!r.ok) {
      toast.error(r.error);
      return;
    }
    setLink({ url: r.url, dias: r.dias });
    try {
      await navigator.clipboard.writeText(r.url);
      toast.success(`Link copiado. Mande para ${nome.split(" ")[0]} pelo WhatsApp.`);
    } catch {
      toast.message("Copie o link abaixo e mande pelo WhatsApp.");
    }
  }

  if (link) {
    return (
      <span className="flex w-full flex-col gap-1">
        <span className="text-xs text-muted-foreground">
          Mande para {nome.split(" ")[0]} tocar e depois em &quot;Iniciar&quot;. Vale {link.dias} dias e
          só serve para esta pessoa — não poste em grupo.
        </span>
        <input
          readOnly
          value={link.url}
          onFocus={(e) => e.currentTarget.select()}
          className="w-full rounded border bg-muted/40 px-2 py-1 font-mono text-xs"
          aria-label="Link de vínculo do Telegram"
        />
      </span>
    );
  }

  return (
    <Button size="sm" variant="ghost" className="w-full justify-start gap-2" disabled={gerando} onClick={gerar}>
      <Link2 className="size-4" />
      {gerando ? "Gerando..." : "Link de vínculo do Telegram"}
    </Button>
  );
}
