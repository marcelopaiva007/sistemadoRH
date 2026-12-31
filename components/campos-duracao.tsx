"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PERIODOS_ABONO, type Duracao } from "@/lib/abono-periodo";

/**
 * Dia inteiro × meio período × horário — os mesmos três campos (`periodo`,
 * `horaInicio`, `horaFim`) na ausência, em Aprovações e no Tratamento de Ponto.
 */
export function CamposDuracao({ inicial, idPrefixo = "duracao" }: { inicial?: Duracao; idPrefixo?: string }) {
  const [periodo, setPeriodo] = useState(inicial?.periodo ?? "INTEIRO");
  return (
    <div className="space-y-2">
      <Label htmlFor={`${idPrefixo}-periodo`}>O abono cobre</Label>
      <select
        id={`${idPrefixo}-periodo`}
        name="periodo"
        value={periodo}
        onChange={(e) => setPeriodo(e.target.value)}
        className="h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {PERIODOS_ABONO.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </select>
      {periodo === "HORARIO" && (
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label htmlFor={`${idPrefixo}-inicio`}>Das</Label>
            <Input
              id={`${idPrefixo}-inicio`}
              name="horaInicio"
              type="time"
              defaultValue={inicial?.horaInicio ?? ""}
              required
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefixo}-fim`}>Às</Label>
            <Input id={`${idPrefixo}-fim`} name="horaFim" type="time" defaultValue={inicial?.horaFim ?? ""} required />
          </div>
        </div>
      )}
      {periodo !== "INTEIRO" && (
        <p className="text-xs text-muted-foreground">
          {periodo === "HORARIO"
            ? "Só essas horas são abonadas; o resto do dia segue a jornada normal."
            : "Conta 4 horas. O resto do dia segue a jornada normal."}{" "}
          Vale para um dia só.
        </p>
      )}
    </div>
  );
}
