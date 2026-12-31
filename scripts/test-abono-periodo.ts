// Duração do abono: dia inteiro, meio período ou horário (lib/abono-periodo.ts).
//   npx tsx scripts/test-abono-periodo.ts
import assert from "node:assert/strict";
import { DIA_INTEIRO, duracoesSeChocam, lerDuracao, minutosAbonadosNoDia, rotuloDuracao } from "@/lib/abono-periodo";

const h = (horaInicio: string, horaFim: string) => ({ periodo: "HORARIO", horaInicio, horaFim });
const MANHA = { periodo: "MANHA", horaInicio: null, horaFim: null };
const TARDE = { periodo: "TARDE", horaInicio: null, horaFim: null };

// O caso da O.S.: atestado das 14h às 17h abona 3 horas, não o dia.
const jordan = lerDuracao(h("14:00", "17:00"), true);
assert.ok(jordan.ok);
assert.equal(minutosAbonadosNoDia([jordan.duracao]), 180);
assert.equal(rotuloDuracao(jordan.duracao), "14:00 às 17:00 (3h)");
// Meio período sem digitar horário.
assert.ok(lerDuracao({ periodo: "MANHA" }, true).ok);
assert.equal(minutosAbonadosNoDia([TARDE]), 240);
assert.equal(rotuloDuracao(MANHA), "manhã (4h)");
// Dia inteiro continua como era.
assert.deepEqual(lerDuracao({}, false), { ok: true, duracao: DIA_INTEIRO });
assert.equal(rotuloDuracao(DIA_INTEIRO, 3), "3 dia(s)");
// Recusas.
assert.equal(lerDuracao({ periodo: "TARDE" }, false).ok, false, "parcial só num dia");
assert.equal(lerDuracao(h("17:00", "14:00"), true).ok, false);
assert.equal(lerDuracao(h("14:00", "14:00"), true).ok, false);
assert.equal(lerDuracao(h("25:00", "26:00"), true).ok, false);
assert.equal(lerDuracao({ periodo: "HORARIO" }, true).ok, false);
// Sobreposição e soma.
assert.equal(duracoesSeChocam(MANHA, TARDE), false);
assert.equal(duracoesSeChocam(MANHA, h("08:00", "09:00")), true);
assert.equal(duracoesSeChocam(DIA_INTEIRO, h("08:00", "09:00")), true);
assert.equal(minutosAbonadosNoDia([h("08:00", "10:00"), h("09:00", "11:00")]), 180, "não conta duas vezes");
console.log("Abono por período e horário: ok.");
