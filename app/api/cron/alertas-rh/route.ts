// Motor de alertas (fase 3, lib/alertas.ts) — roda 1×/dia. A detecção é
// diária; o e-mail, desde 13/12/2026 (v1.220.0), é um RESUMO MENSAL único por
// pessoa, enviado no início do mês (lib/alertas-resumo-mensal.ts). Disparo
// manual com `?resumo=agora` manda o resumo fora da janela dos dias 1–7 — mas
// nunca duas vezes no mesmo mês.
//
// Desde a Central de Sinais, a mesma passada também PERSISTE: cada situação
// detectada (dos 3 alertas E do radar de desvio) vira/atualiza um `Sinal`,
// que é onde dono, prazo e desfecho ficam registrados (lib/sinais.ts). O
// e-mail mensal é o toque no ombro; o sinal é a memória.

import { NextRequest, NextResponse } from "next/server";
import { comRegistro } from "@/lib/rotinas-registro";
import { verificarPlanosDeAcaoVencidos, verificarDesligamentosConcentrados, verificarTaxaRespostaBaixa, type ResultadoAlertas } from "@/lib/alertas";
import { enviarResumoMensalDeAlertas, type Dirigente } from "@/lib/alertas-resumo-mensal";
import { enviarAvisosDeFeriasAoRH } from "@/lib/avisos-ferias-rh";
import { prisma } from "@/lib/prisma";
import { empresasVisiveis } from "@/lib/rh-auth-guard";
import { coletarCandidatosDeAnomalias, registrarSinais } from "@/lib/sinais-registro";
import { deveRodarAgora, origemAutorizacao } from "@/lib/cron-horario";

export const runtime = "nodejs";
// 300 s desde a v1.221.0: no início do mês esta rota também monta o relatório
// gerencial (lib/relatorio-gerencial-mensal.ts), que carrega o quadro inteiro.
export const maxDuration = 300;

/**
 * Quem recebe o relatório gerencial: ADMIN e DIRETORIA ativos, com e-mail e
 * grupo, cada um com o escopo que o sistema dá a ele nas telas
 * (`empresasVisiveis` — respeita diretoria presa a marcas).
 */
async function carregarDirigentes(): Promise<Dirigente[]> {
  const usuarios = await prisma.user.findMany({
    where: { role: { in: ["ADMIN", "DIRETORIA"] }, ativo: true, email: { not: null }, grupoId: { not: null } },
    select: { id: true, nome: true, email: true, role: true },
  });
  return Promise.all(
    usuarios.map(async (u) => ({
      email: u.email!,
      nome: u.nome,
      escopo: await empresasVisiveis({ id: u.id, role: u.role, empresas: [] }),
    })),
  );
}

// O JSON de resposta é log de operação: os candidatos completos iriam
// duplicados (já estão no banco) e com frase inteira — só as contagens dizem
// se a rodada foi saudável.
const resumo = (r: ResultadoAlertas) => ({ avaliados: r.avaliados, situacoes: r.itens.length });

async function executar(req: NextRequest) {
  const origem = origemAutorizacao(req);
  if (!origem) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // vercel.json chama esta rota a cada 15 min; só roda de fato perto do
  // horário configurado em Configuração → Lembretes (padrão 10:00). Disparo
  // manual (?secret=) ignora o horário de propósito — ver lib/cron-horario.ts.
  if (origem === "cron" && !(await deveRodarAgora("alertas-rh"))) {
    return NextResponse.json({ ok: true, pulado: true, motivo: "fora do horário configurado" });
  }

  const [planosVencidos, desligamentos, taxaResposta, anomalias] = await Promise.all([
    verificarPlanosDeAcaoVencidos(),
    verificarDesligamentosConcentrados(),
    verificarTaxaRespostaBaixa(),
    coletarCandidatosDeAnomalias(),
  ]);

  const sinais = await registrarSinais([
    ...planosVencidos.candidatos,
    ...desligamentos.candidatos,
    ...taxaResposta.candidatos,
    ...anomalias,
  ]);

  const resumoMensal = await enviarResumoMensalDeAlertas(
    [...desligamentos.itens, ...planosVencidos.itens, ...taxaResposta.itens],
    { forcar: req.nextUrl.searchParams.get("resumo") === "agora", carregarDirigentes },
  );

  // Falha aqui não derruba os alertas que já saíram.
  const avisosFerias = await enviarAvisosDeFeriasAoRH().catch((e: unknown) => {
    console.error("cron alertas-rh: avisos de férias", e);
    return { erro: e instanceof Error ? e.message : String(e) };
  });

  return NextResponse.json({
    ok: true,
    resumoMensal,
    avisosFerias,
    AL09_planosVencidos: resumo(planosVencidos),
    AL10_desligamentosConcentrados: resumo(desligamentos),
    AL08_taxaRespostaBaixa: resumo(taxaResposta),
    sinais,
  });
}

// Registro de cada chamada (lib/rotinas-registro.ts, tela /admin/rotinas).
export const GET = comRegistro("alertas-rh", executar);
