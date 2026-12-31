// Convite da avaliação cita o período do ciclo, nunca um texto fixo.
//   npx tsx scripts/test-avaliacao-convite.ts
import assert from "node:assert/strict";
import { normalizarPeriodoAvaliado, textoConviteAvaliacao } from "../lib/avaliacao-convite";

const base = { nome: "MARIA DA SILVA", marca: "LM Telecom", aFazer: 3, periodo: "2º semestre de 2026", prazo: "22/01/2027" };
for (const temEquipe of [true, false]) {
  const t = textoConviteAvaliacao({ ...base, temEquipe });
  assert.match(t, /^Oi, Maria!/);
  assert.match(t, /avaliação de desempenho do 2º semestre de 2026 está aberta/);
  assert.match(t, /Prazo: 22\/01\/2027/);
  assert.doesNotMatch(t, /1º semestre/);
}
assert.match(textoConviteAvaliacao({ ...base, temEquipe: true }), /Hoje são 3 avaliação/);

assert.deepEqual(normalizarPeriodoAvaliado("  do 2º  semestre de 2026 "), { ok: true, valor: "2º semestre de 2026" });
assert.equal(normalizarPeriodoAvaliado("").ok, false);
assert.equal(normalizarPeriodoAvaliado(null).ok, false);
console.log("Convite da avaliação: ok.");
