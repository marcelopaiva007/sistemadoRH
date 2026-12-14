// Catálogo das rotinas automáticas (lib/rotinas.ts) — sem banco.
//
//   npx tsx scripts/test-rotinas.ts
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { CHAVES_ROTINAS, ROTINAS, caminhoDaRotina, classificarResposta, mensagemDeErro, resumirCorpo, saudeDaRotina } from "../lib/rotinas";

let falhas = 0;
function ok(cond: boolean, msg: string) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    falhas++;
    console.error(`  ✗ FALHOU: ${msg}`);
  }
}

console.log("Catálogo × vercel.json × rotas\n");
const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] };
const agendadas = new Set(vercel.crons.map((c) => c.path));
const semCatalogo = [...agendadas].filter((p) => !CHAVES_ROTINAS.some((k) => caminhoDaRotina(k) === p));
ok(semCatalogo.length === 0, `toda rota do vercel.json está no catálogo (${semCatalogo.join(", ") || "ok"})`);
const divergentes = CHAVES_ROTINAS.filter((k) => (ROTINAS[k].esperaNoMaximoHoras !== null) !== agendadas.has(caminhoDaRotina(k)));
ok(divergentes.length === 0, `catálogo diz "sem agendamento" exatamente para quem não está no vercel.json (${divergentes.join(", ") || "ok"})`);
const pastas = readdirSync("app/api/cron");
ok(pastas.length === CHAVES_ROTINAS.length && pastas.every((p) => CHAVES_ROTINAS.includes(p as never)), "uma rota em app/api/cron para cada rotina do catálogo");
const semRegistro = pastas.filter((p) => !readFileSync(`app/api/cron/${p}/route.ts`, "utf8").includes(`export const GET = comRegistro("${p}", executar);`));
ok(semRegistro.length === 0, `toda rota registra a chamada com a própria chave (${semRegistro.join(", ") || "ok"})`);

console.log("\nResposta da rota\n");
ok(classificarResposta(200, { ok: true, enviados: 3 }) === "OK", "200 com ok = OK");
ok(classificarResposta(200, { ok: true, pulado: true, motivo: "fora do horário configurado" }) === "PULADA", "pulado = PULADA");
ok(classificarResposta(500, { error: "Backup falhou" }) === "ERRO", "500 = ERRO");
ok(classificarResposta(400, { ok: false, erro: "mes inválido" }) === "ERRO", "400 = ERRO");
ok(classificarResposta(200, { ok: false }) === "ERRO", "200 com ok:false = ERRO");
ok(classificarResposta(200, null) === "OK", "corpo que não é JSON, 200 = OK");
ok(mensagemDeErro({ error: "Backup falhou" }) === "Backup falhou" && mensagemDeErro({ erro: "x" }) === "x" && mensagemDeErro(null) === null, "mensagem de erro de error/erro");
const longo = resumirCorpo({ texto: "a".repeat(1000) })!;
ok(longo.length === 400 && longo.endsWith("…"), "resumo cortado em 400 caracteres");

console.log("\nSaúde da rotina\n");
const agora = new Date(Date.UTC(2026, 11, 13, 15));
const h = (n: number) => new Date(agora.getTime() - n * 3600 * 1000);
const de15 = ROTINAS["alertas-rh"];
ok(saudeDaRotina({ esperaNoMaximoHoras: null }, null, agora) === "SEM_AGENDA", "sem agendamento no vercel.json = SEM_AGENDA");
ok(saudeDaRotina(ROTINAS["backup-db"], null, agora) === "EXTERNA", "backup roda pelo GitHub Actions = EXTERNA, não conta como problema");
ok(existsSync(".github/workflows/backup-banco.yml") && readFileSync(".github/workflows/backup-banco.yml", "utf8").includes('cron: "0 9 * * *"'), "o workflow do backup existe e roda às 06h de Brasília");
ok(saudeDaRotina(de15, null, agora) === "SEM_REGISTRO", "nunca chamada = aguardando a 1ª chamada");
ok(saudeDaRotina(de15, { ultimaChamadaEm: h(11), ultimaSituacao: "OK" }, agora) === "EM_DIA", "11h sem chamada à noite é normal (de 15 em 15 min, 07h–19h45)");
ok(saudeDaRotina(de15, { ultimaChamadaEm: h(13), ultimaSituacao: "OK" }, agora) === "PARADA", "13h sem chamada = PARADA");
ok(saudeDaRotina(de15, { ultimaChamadaEm: h(1), ultimaSituacao: "ERRO" }, agora) === "COM_ERRO", "chamada recente, última execução com erro = COM_ERRO");
ok(saudeDaRotina(ROTINAS["demandas-relatorio-semanal"], { ultimaChamadaEm: h(24 * 7), ultimaSituacao: "OK" }, agora) === "EM_DIA", "semanal: 7 dias sem chamada é normal");

if (falhas) {
  console.error(`\n${falhas} falha(s)`);
  process.exit(1);
}
console.log("\nTudo certo.");
