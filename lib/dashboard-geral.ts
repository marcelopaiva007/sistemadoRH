// Dashboard (v1.227.0, pedido do CEO em 14/12/2026): a tela de comando logo
// abaixo de Pendências — pessoas, turnover contra a meta e custo de pessoal,
// com o quadro e a folha mês a mês. Os gerentes também abrem a tela; o bloco
// de custo é só da direção (ADMIN e DIRETORIA): numa equipe pequena, a folha
// do setor é o salário da pessoa.
//
// Puro: a série da folha sai da FotoMensal (a medição que o sistema tira todo
// dia 5). O sistema não guarda histórico de salário, então mês sem foto NÃO é
// reconstruído com o salário de hoje — isso desenharia uma folha que nunca
// existiu. A série cresce um mês por vez.

/** Abaixo desta cobertura de salário cadastrado, a soma não descreve o quadro (mesmo corte do Painel executivo e do Placar). */
export const COBERTURA_MINIMA_FOLHA = 0.5;

const MESES_CURTOS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/** "2026-11" → "nov/26". */
export function rotuloCurtoDaCompetencia(competencia: string): string {
  const [ano, mes] = competencia.split("-").map(Number);
  if (!ano || !mes || mes < 1 || mes > 12) return competencia;
  return `${MESES_CURTOS[mes - 1]}/${String(ano).slice(2)}`;
}

export type FotoParaFolha = {
  competencia: string;
  folhaSalarial: number | null;
  headcount: number;
  comSalario: number;
  semSalario: number;
};

export type PontoDaFolha = {
  competencia: string;
  rotulo: string;
  /** Soma do salário base cadastrado no mês (sem benefícios, encargos, hora extra). */
  folha: number;
  headcount: number;
  /** Fração do quadro com salário cadastrado (0 a 1). */
  cobertura: number;
  /** Cobertura suficiente para a soma descrever o quadro. */
  confiavel: boolean;
};

/**
 * Soma as linhas da foto (uma por CNPJ × setor × cargo) por competência e
 * devolve os últimos `meses`, do mais antigo para o mais novo.
 */
export function serieDaFolha(fotos: FotoParaFolha[], meses = 12): PontoDaFolha[] {
  const porCompetencia = new Map<string, { folha: number; headcount: number; com: number; sem: number }>();
  for (const f of fotos) {
    const acc = porCompetencia.get(f.competencia) ?? { folha: 0, headcount: 0, com: 0, sem: 0 };
    acc.folha += f.folhaSalarial ?? 0;
    acc.headcount += f.headcount;
    acc.com += f.comSalario;
    acc.sem += f.semSalario;
    porCompetencia.set(f.competencia, acc);
  }
  return [...porCompetencia.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-meses)
    .map(([competencia, v]) => {
      const base = v.com + v.sem;
      const cobertura = base > 0 ? v.com / base : 0;
      return {
        competencia,
        rotulo: rotuloCurtoDaCompetencia(competencia),
        folha: Math.round(v.folha * 100) / 100,
        headcount: v.headcount,
        cobertura,
        confiavel: cobertura >= COBERTURA_MINIMA_FOLHA,
      };
    });
}

export type CustoDeHoje = {
  folha: number;
  beneficios: number;
  ativos: number;
  comSalario: number;
  /** null quando a cobertura de salário não permite dizer um custo por pessoa. */
  custoMedioPorPessoa: number | null;
  cobertura: number;
};

/**
 * Custo de hoje: salário base dos ativos + benefícios vigentes. O custo médio
 * divide a folha por quem TEM salário cadastrado (dividir pelo quadro todo
 * puxaria a média para baixo a cada ficha sem salário) e soma o benefício
 * médio por ativo. Sem a cobertura mínima, não há média que se sustente.
 */
export function custoDeHoje(folha: number, beneficios: number, ativos: number, comSalario: number): CustoDeHoje {
  const cobertura = ativos > 0 ? comSalario / ativos : 0;
  const custoMedioPorPessoa =
    cobertura >= COBERTURA_MINIMA_FOLHA && comSalario > 0 ? folha / comSalario + beneficios / ativos : null;
  return { folha, beneficios, ativos, comSalario, custoMedioPorPessoa, cobertura };
}

// ── Por setor (v1.230.0, pedido do CEO em 14/12/2026) ──────────────────────
// Quadro ativo de hoje e desligamentos do ano, setor a setor, a partir das
// mesmas fichas dos cartões (mesmo escopo). Setor é uma linha por CNPJ: o
// "Comercial" de dois CNPJs soma junto, pela chave normalizada do nome — a
// mesma regra de Desligamentos e do Painel do setor. Desligado conta no setor
// da época (retrato), e transferência dentro do grupo não é desligamento.

export type FichaParaSetor = {
  ativo: boolean;
  setor: string;
  chaveSetor: string;
  dataDesligamento: Date | null;
  saidaPorTransferencia: boolean;
};

export type BarraDoSetor = { chave: string; setor: string; ativos: number; desligamentosNoAno: number };

export function quadroPorSetor(fichas: FichaParaSetor[], ano: number): BarraDoSetor[] {
  const grupos = new Map<string, { nomes: Map<string, number>; ativos: number; desligamentosNoAno: number }>();
  for (const f of fichas) {
    const saiuNoAno =
      !f.ativo && !f.saidaPorTransferencia && f.dataDesligamento !== null && f.dataDesligamento.getUTCFullYear() === ano;
    if (!f.ativo && !saiuNoAno) continue;
    const g = grupos.get(f.chaveSetor) ?? { nomes: new Map(), ativos: 0, desligamentosNoAno: 0 };
    g.nomes.set(f.setor, (g.nomes.get(f.setor) ?? 0) + 1);
    if (f.ativo) g.ativos++;
    else g.desligamentosNoAno++;
    grupos.set(f.chaveSetor, g);
  }
  return [...grupos.entries()]
    .map(([chave, g]) => ({
      chave,
      // Nome exibido: a grafia mais usada no grupo de CNPJs.
      setor: [...g.nomes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt-BR"))[0][0],
      ativos: g.ativos,
      desligamentosNoAno: g.desligamentosNoAno,
    }))
    .sort((a, b) => b.ativos - a.ativos || b.desligamentosNoAno - a.desligamentosNoAno || a.setor.localeCompare(b.setor, "pt-BR"));
}
