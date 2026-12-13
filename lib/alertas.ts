// Motor de alertas — fase 3 do roadmap de 02/08/2026 (docs/RD-001..., seed em
// lib/data/pesquisas-rh-seed.json, chave "alertas"). Só os 3 gatilhos que não
// dependem de pesquisa ou dado que ainda não existe:
//   AL08 — taxa de resposta baixa durante janela ativa
//   AL09 — plano de ação vencido
//   AL10 — desligamentos concentrados numa área em 90 dias
// Os outros 8 (AL01-07, AL11) dependem de IRP por área, eNPS por área, LNPS
// de gestor ou pesquisas que ainda não existem (P06/P11/P15) — ficam pra
// quando essas fases existirem.
//
// E-mail: desde 13/12/2026 (v1.220.0) as checagens NÃO enviam nada. Cada uma
// devolve `itens` (a situação + quem deve saber dela) e o cron junta tudo num
// ÚNICO resumo mensal por pessoa (lib/alertas-resumo-mensal.ts). Antes saía um
// e-mail por alerta, todo dia, repetindo a mesma frase enquanto a situação
// persistia — o CEO pediu menos alertas e tudo num e-mail só. A detecção
// diária continua: é ela que alimenta a Central de Sinais (`candidatos`).
//
// `cliente` (default `prisma`) aceita um `tx` de transação — é o que deixa
// isto testável com o mesmo padrão de rollback dos outros smokes
// (scripts/smoke-alertas-rh.ts), sem gravar nada de verdade no banco.
// Além do e-mail, cada checagem devolve `candidatos` — a mesma situação, no
// formato que a Central de Sinais persiste (lib/sinais.ts). Um único ponto de
// detecção de propósito: se a query mudasse aqui e não na Central, o e-mail e
// o cartão contariam histórias diferentes sobre o mesmo fato.
import { prisma, type Cliente } from "@/lib/prisma";
import { formatarData, hojeUTC } from "@/lib/datas";
import { causaDesligamentoLabel } from "@/lib/constants-dp";
import { buscarDestinatarios } from "@/lib/pesquisa-notificacoes";
import { planoAcaoVencidoWhere } from "@/lib/pendencias";
import type { CandidatoSinal } from "@/lib/sinais";
import { MOTIVO_TRANSFERENCIA } from "@/lib/transferencia";

// regras_globais.n_minimo_exibicao no seed — mesmo corte usado pra não expor
// agregado de amostra pequena, reaproveitado aqui pra não alertar taxa de
// resposta de um setor com gente demais para ser ruído estatístico.
const N_MINIMO_PARA_ALERTAR_RESPOSTA = 5;
const TAXA_RESPOSTA_MINIMA_PCT = 60;
const DESLIGAMENTOS_MINIMOS_90D = 3;
const JANELA_DESLIGAMENTOS_DIAS = 90;

export type TipoItemAlerta = "AL08" | "AL09" | "AL10";

/** Uma situação para o resumo mensal: o que aconteceu, onde, e quem deve saber. */
export type ItemAlerta = {
  tipo: TipoItemAlerta;
  empresaId: string;
  empresaNome: string;
  /** Frase principal (a mesma do cartão da Central de Sinais). */
  titulo: string;
  /** Linhas de detalhe — no AL10, uma por pessoa desligada. */
  detalhes: string[];
  destinatarios: { email: string | null; nome: string }[];
};

export type ResultadoAlertas = {
  avaliados: number;
  /** As mesmas situações do resumo mensal, prontas para `registrarSinais`. */
  candidatos: CandidatoSinal[];
  /** Situações para o resumo mensal por e-mail (lib/alertas-resumo-mensal.ts). */
  itens: ItemAlerta[];
};

async function destinatarioGestorDoSetor(
  cliente: Cliente,
  empresaId: string,
  setorId: string,
): Promise<{ email: string; nome: string }[]> {
  const vinculo = await cliente.userEmpresa.findFirst({
    where: { empresaId, setorId, role: "GESTOR_SETOR", ativo: true },
    select: { user: { select: { email: true, nome: true } } },
  });
  return vinculo?.user.email ? [{ email: vinculo.user.email, nome: vinculo.user.nome }] : [];
}

/**
 * AL09 — plano de ação com prazo vencido, ainda não concluído nem cancelado.
 *
 * A condição vem de planoAcaoVencidoWhere (lib/pendencias.ts), a mesma do
 * cartão de Pendências. O default de `hoje` era `new Date()` até 20/08/2026 e
 * fazia o e-mail chamar de "vencido" um plano ainda no dia do prazo, enquanto
 * o cartão mostrava zero — `hojeUTC()` alinha os dois: vencido é a partir do
 * dia SEGUINTE ao prazo.
 */
export async function verificarPlanosDeAcaoVencidos(
  cliente: Cliente = prisma,
  hoje: Date = hojeUTC(),
): Promise<ResultadoAlertas> {
  const vencidos = await cliente.planoAcao.findMany({
    where: planoAcaoVencidoWhere(hoje),
    select: {
      id: true,
      empresaId: true,
      titulo: true,
      prazo: true,
      responsavelNome: true,
      setorId: true,
      setor: { select: { nome: true } },
      // Snapshot do nome para a unidade do sinal — o cartão da Central precisa
      // dizer ONDE sem uma segunda consulta.
      empresa: { select: { nome: true } },
    },
  });

  const candidatos: CandidatoSinal[] = [];
  const itens: ItemAlerta[] = [];
  for (const plano of vencidos) {
    const [diretoria, gestor] = await Promise.all([
      buscarDestinatarios(plano.empresaId, cliente),
      plano.setorId ? destinatarioGestorDoSetor(cliente, plano.empresaId, plano.setorId) : Promise.resolve([]),
    ]);
    const local = plano.setor ? ` (${plano.setor.nome})` : "";
    const dono = plano.responsavelNome ? ` Responsável: ${plano.responsavelNome}.` : "";
    const mensagem = `Plano de ação "${plano.titulo}"${local} venceu em ${formatarData(plano.prazo)} e ainda não foi concluído.${dono}`;

    candidatos.push({
      tipo: "PLANO_VENCIDO",
      // Chave por plano, sem tempo: enquanto ele seguir vencido é a MESMA
      // ocorrência — o cron confirma a linha em vez de abrir outra.
      chaveDedupe: `AL09:${plano.id}`,
      nivelUnidade: "EMPRESA",
      unidadeId: plano.empresaId,
      unidadeNome: plano.empresa.nome,
      empresaId: plano.empresaId,
      titulo: mensagem,
      observado: `vencido desde ${formatarData(plano.prazo)} e ainda aberto`,
      esperado: "concluído (ou cancelado com motivo) até o prazo",
      recorte: null,
      gravidade: "ALTA",
    });

    itens.push({
      tipo: "AL09",
      empresaId: plano.empresaId,
      empresaNome: plano.empresa.nome,
      titulo: mensagem,
      detalhes: [],
      destinatarios: [...diretoria, ...gestor],
    });
  }

  return { avaliados: vencidos.length, candidatos, itens };
}

/** AL10 — 3+ desligamentos no mesmo setor nos últimos 90 dias. */
export async function verificarDesligamentosConcentrados(
  cliente: Cliente = prisma,
  hoje: Date = new Date(),
): Promise<ResultadoAlertas> {
  const corte = new Date(hoje.getTime() - JANELA_DESLIGAMENTOS_DIAS * 24 * 60 * 60 * 1000);
  const desligados = await cliente.colaborador.findMany({
    where: {
      ativo: false,
      dataDesligamento: { gte: corte, lte: hoje },
      // Transferência no grupo não é desligamento (25/11/2026): três pessoas
      // mudando de CNPJ no mesmo setor não são "turnover concentrado". OR com
      // null explícito porque `not` sozinho, no SQL, também descarta o motivo
      // vazio — e esse é a maioria do histórico.
      OR: [{ motivoDesligamento: null }, { motivoDesligamento: { not: MOTIVO_TRANSFERENCIA } }],
    },
    select: {
      empresaId: true,
      setorId: true,
      nome: true,
      dataDesligamento: true,
      causaDesligamento: true,
      setor: { select: { nome: true } },
      empresa: { select: { nome: true } },
      supervisor: { select: { nome: true } },
    },
    orderBy: { dataDesligamento: "asc" },
  });

  type Setor = {
    empresaId: string;
    empresaNome: string;
    setorId: string;
    setorNome: string;
    count: number;
    pessoas: string[];
  };
  const porSetor = new Map<string, Setor>();
  for (const c of desligados) {
    const chave = `${c.empresaId}:${c.setorId}`;
    // Quem saiu, quando, de qual gestor e por quê — o resumo mensal precisa
    // dizer isso sem obrigar a abrir o sistema (pedido do CEO, 13/12/2026).
    const quando = c.dataDesligamento ? formatarData(c.dataDesligamento) : "data não informada";
    const gestor = c.supervisor?.nome ?? "gestor não informado";
    const causa = c.causaDesligamento ? causaDesligamentoLabel(c.causaDesligamento) : "causa não informada";
    const linha = `${c.nome} — saiu em ${quando} · gestor: ${gestor} · causa: ${causa}`;
    const atual = porSetor.get(chave);
    if (atual) {
      atual.count++;
      atual.pessoas.push(linha);
    } else {
      porSetor.set(chave, {
        empresaId: c.empresaId,
        empresaNome: c.empresa.nome,
        setorId: c.setorId,
        setorNome: c.setor.nome,
        count: 1,
        pessoas: [linha],
      });
    }
  }

  const emRisco = [...porSetor.values()].filter((s) => s.count >= DESLIGAMENTOS_MINIMOS_90D);

  const candidatos: CandidatoSinal[] = [];
  const itens: ItemAlerta[] = [];
  for (const setor of emRisco) {
    const diretoria = await buscarDestinatarios(setor.empresaId, cliente);
    const mensagem = `${setor.count} desligamentos no setor "${setor.setorNome}" nos últimos ${JANELA_DESLIGAMENTOS_DIAS} dias — turnover concentrado, vale investigar.`;

    candidatos.push({
      tipo: "DESLIGAMENTOS_CONCENTRADOS",
      // Condição contínua (janela móvel de 90 dias): chave sem tempo — a linha
      // viva vai sendo confirmada com a contagem do dia.
      chaveDedupe: `AL10:${setor.setorId}`,
      nivelUnidade: "SETOR",
      unidadeId: setor.setorId,
      unidadeNome: setor.setorNome,
      empresaId: setor.empresaId,
      titulo: mensagem,
      observado: `${setor.count} desligamentos em ${JANELA_DESLIGAMENTOS_DIAS} dias`,
      esperado: `menos de ${DESLIGAMENTOS_MINIMOS_90D} na mesma janela`,
      recorte:
        "Limiar fixo, não estatístico — o radar de desvio (Poisson contra a própria média) é quem separa pico real de ruído por tamanho de unidade.",
      gravidade: "ALTA",
    });

    itens.push({
      tipo: "AL10",
      empresaId: setor.empresaId,
      empresaNome: setor.empresaNome,
      titulo: mensagem,
      detalhes: setor.pessoas,
      destinatarios: diretoria,
    });
  }

  return { avaliados: porSetor.size, candidatos, itens };
}

/** AL08 — taxa de resposta abaixo de 60% num setor, com pesquisa ainda ativa (janela aberta). */
export async function verificarTaxaRespostaBaixa(cliente: Cliente = prisma): Promise<ResultadoAlertas> {
  const pesquisasAtivas = await cliente.pesquisa.findMany({
    where: { status: "ACTIVE" },
    select: { id: true, empresaId: true, titulo: true, empresa: { select: { nome: true } } },
  });

  let avaliados = 0;
  const candidatos: CandidatoSinal[] = [];
  const itens: ItemAlerta[] = [];

  for (const pesquisa of pesquisasAtivas) {
    const tokens = await cliente.surveyToken.findMany({
      where: { pesquisaId: pesquisa.id, status: { not: "EXCLUIDO" } },
      select: { status: true, colaborador: { select: { setorId: true, setor: { select: { nome: true } } } } },
    });

    const porSetor = new Map<string, { setorNome: string; total: number; respondidos: number }>();
    for (const t of tokens) {
      const chave = t.colaborador.setorId;
      const atual = porSetor.get(chave) ?? { setorNome: t.colaborador.setor.nome, total: 0, respondidos: 0 };
      atual.total++;
      if (t.status === "RESPONDED") atual.respondidos++;
      porSetor.set(chave, atual);
    }

    for (const [setorId, dados] of porSetor) {
      if (dados.total < N_MINIMO_PARA_ALERTAR_RESPOSTA) continue;
      avaliados++;
      const taxaPct = Math.round((dados.respondidos / dados.total) * 100);
      if (taxaPct >= TAXA_RESPOSTA_MINIMA_PCT) continue;

      const diretoria = await buscarDestinatarios(pesquisa.empresaId, cliente);
      const gestor = await destinatarioGestorDoSetor(cliente, pesquisa.empresaId, setorId);
      const mensagem = `Taxa de resposta do setor "${dados.setorNome}" na pesquisa "${pesquisa.titulo}" está em ${taxaPct}% (${dados.respondidos}/${dados.total}), abaixo da meta de ${TAXA_RESPOSTA_MINIMA_PCT}%.`;

      candidatos.push({
        tipo: "TAXA_RESPOSTA_BAIXA",
        // Por pesquisa × setor: a mesma pesquisa pode ter dois setores atrasados,
        // e o mesmo setor pode voltar em pesquisa nova — ocorrências distintas.
        chaveDedupe: `AL08:${pesquisa.id}:${setorId}`,
        nivelUnidade: "SETOR",
        unidadeId: setorId,
        unidadeNome: dados.setorNome,
        empresaId: pesquisa.empresaId,
        titulo: mensagem,
        observado: `${taxaPct}% de resposta (${dados.respondidos}/${dados.total})`,
        esperado: `pelo menos ${TAXA_RESPOSTA_MINIMA_PCT}% durante a janela da pesquisa`,
        recorte: `Setores com menos de ${N_MINIMO_PARA_ALERTAR_RESPOSTA} convidados ficam fora deste sinal — amostra pequena demais para taxa dizer algo.`,
        // "ATENCAO", não "ALTA": ainda dá tempo de corrigir durante a janela —
        // é lembrete de gestão da coleta, não dano consumado.
        gravidade: "ATENCAO",
      });

      itens.push({
        tipo: "AL08",
        empresaId: pesquisa.empresaId,
        empresaNome: pesquisa.empresa.nome,
        titulo: mensagem,
        detalhes: [],
        destinatarios: [...diretoria, ...gestor],
      });
    }
  }

  return { avaliados, candidatos, itens };
}
