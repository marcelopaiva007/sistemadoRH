"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { BellOff, Palmtree } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { definirAvisoDecisao, definirAvisoFeriasRH, definirFaixasFerias } from "@/lib/actions/rh-lembretes";
import type { AvisosFeriasRH } from "@/lib/configuracao-avisos";
import type { FaixasFerias } from "@/lib/ferias-faixas";
import type { ActionResult } from "@/lib/constants";

export type Decisao = { tipo: string; label: string; descricao: string; ligado: boolean };

function useGravar() {
  const router = useRouter();
  const [ocupado, setOcupado] = useState(false);
  async function gravar(acao: () => Promise<ActionResult>, sucesso: string) {
    setOcupado(true);
    try {
      const r = await acao();
      if (r.ok) {
        toast.success(sucesso);
        router.refresh();
      } else toast.error(r.error);
    } catch {
      toast.error("Não foi possível salvar — verifique a conexão e tente de novo.");
    } finally {
      setOcupado(false);
    }
  }
  return { ocupado, gravar };
}

function LinhaLigaDesliga({
  titulo,
  descricao,
  ligado,
  podeConfigurar,
  ocupado,
  onMudar,
}: {
  titulo: string;
  descricao: string;
  ligado: boolean;
  podeConfigurar: boolean;
  ocupado: boolean;
  onMudar: (ligado: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-3 rounded-md border px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-sm">
          {titulo}: <b>{ligado ? "ligado" : "desligado"}</b>
        </p>
        <p className="text-xs text-muted-foreground">{descricao}</p>
      </div>
      {podeConfigurar && (
        <Button size="sm" variant={ligado ? "outline" : "default"} disabled={ocupado} onClick={() => onMudar(!ligado)}>
          {ligado ? "Desligar" : "Ligar"}
        </Button>
      )}
    </div>
  );
}

/** Quais decisões do RH avisam o colaborador pelo Telegram. */
export function CartaoDecisoes({
  empresaId,
  decisoes,
  podeConfigurar,
}: {
  empresaId: string;
  decisoes: Decisao[];
  podeConfigurar: boolean;
}) {
  const { ocupado, gravar } = useGravar();
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <BellOff className="size-4" />
          Avisos de decisões ao colaborador
        </CardTitle>
        <CardDescription>
          O que o RH decide em Aprovações e na ficha avisa a pessoa pelo Telegram, na hora. Desligado, não sai
          nada — nem Telegram, nem e-mail. Contracheque e lembretes não dependem disto.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {decisoes.map((d) => (
          <LinhaLigaDesliga
            key={d.tipo}
            titulo={d.label}
            descricao={d.descricao}
            ligado={d.ligado}
            podeConfigurar={podeConfigurar}
            ocupado={ocupado}
            onMudar={(ligado) =>
              gravar(
                () => definirAvisoDecisao(empresaId, d.tipo, ligado),
                `Aviso de ${d.label.toLowerCase()} ${ligado ? "ligado" : "desligado"}.`,
              )
            }
          />
        ))}
      </CardContent>
    </Card>
  );
}

/** Dias das faixas de pendência e os dois avisos de férias ao RH. */
export function CartaoFerias({
  empresaId,
  faixas,
  avisos,
  podeConfigurar,
}: {
  empresaId: string;
  faixas: FaixasFerias;
  avisos: AvisosFeriasRH;
  podeConfigurar: boolean;
}) {
  const { ocupado, gravar } = useGravar();
  const [dias, setDias] = useState({
    planejar: String(faixas.planejar),
    programar: String(faixas.programar),
    urgente: String(faixas.urgente),
  });
  const mudou = (["planejar", "programar", "urgente"] as const).some((k) => Number(dias[k]) !== faixas[k]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Palmtree className="size-4" />
          Férias
        </CardTitle>
        <CardDescription>
          Quantos dias antes de &quot;Começar até&quot; as férias viram pendência, e os avisos que o RH recebe.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            gravar(
              () =>
                definirFaixasFerias(empresaId, {
                  planejar: Number(dias.planejar),
                  programar: Number(dias.programar),
                  urgente: Number(dias.urgente),
                }),
              "Faixas de férias atualizadas.",
            );
          }}
        >
          {(
            [
              ["planejar", "Planejar"],
              ["programar", "Programar"],
              ["urgente", "Urgente"],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="text-xs text-muted-foreground">
              {label} (dias)
              <Input
                type="number"
                min={1}
                max={300}
                value={dias[k]}
                disabled={!podeConfigurar || ocupado}
                onChange={(e) => setDias((d) => ({ ...d, [k]: e.target.value }))}
                className="mt-1 w-24"
              />
            </label>
          ))}
          {podeConfigurar && (
            <Button type="submit" size="sm" variant="outline" disabled={ocupado || !mudou}>
              Salvar dias
            </Button>
          )}
        </form>
        <LinhaLigaDesliga
          titulo="Aviso no dia em que o período fecha"
          descricao="Uma vez por período, com a data-limite para começar as férias."
          ligado={avisos.fechamento}
          podeConfigurar={podeConfigurar}
          ocupado={ocupado}
          onMudar={(v) =>
            gravar(() => definirAvisoFeriasRH(empresaId, "fechamento", v), `Aviso ${v ? "ligado" : "desligado"}.`)
          }
        />
        <LinhaLigaDesliga
          titulo="Resumo mensal"
          descricao="No 1º dia útil: quem completou o período no mês anterior e quem completa neste."
          ligado={avisos.resumoMensal}
          podeConfigurar={podeConfigurar}
          ocupado={ocupado}
          onMudar={(v) =>
            gravar(() => definirAvisoFeriasRH(empresaId, "resumoMensal", v), `Resumo ${v ? "ligado" : "desligado"}.`)
          }
        />
      </CardContent>
    </Card>
  );
}
