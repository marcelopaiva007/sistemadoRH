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

import { somarMesesUTC } from "@/lib/datas";
import { ehSetorSemSetor } from "@/lib/retrato-desligamento";
import type { MesDaComparacao } from "@/lib/desligamentos/analises";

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

// ── Funcionários mês a mês por setor (v1.231.0, pedido do CEO em 14/12/2026)
// O mesmo gráfico de "Funcionários mês a mês", um setor por vez, para ver se o
// setor está crescendo ou encolhendo. Mesmas fichas e mesmo escopo dos cartões.
//
// Regras:
// - O setor de cada pessoa em cada mês é o da ÉPOCA: a troca de setor
//   registrada em Movimentações tira a pessoa de um setor e põe no outro no
//   mês da troca — não é admissão nem desligamento, só move a linha. Troca
//   feita direto no cadastro, sem Movimentação, o sistema não tem como datar:
//   a pessoa aparece no setor de hoje desde a admissão.
// - Admissão conta no setor em que a pessoa entrou; desligamento, no setor em
//   que estava ao sair (retrato). Transferência entre CNPJs do grupo não conta
//   como admissão nem desligamento (mesma regra do gráfico geral).
// - O mesmo setor em vários CNPJs soma junto (chave normalizada do nome);
//   "Não definido"/"Demitidos" viram um grupo só, "Sem setor definido".
// - Quadro de cada mês = quem estava no recorte no último dia do mês (no mês
//   corrente, os ativos de hoje). Somando todos os setores dá a linha geral.


export type FichaParaSetorMensal = {
  id: string;
  ativo: boolean;
  /** Setor para contas: o de hoje, ou o da saída para quem saiu. */
  setor: string;
  dataAdmissao: Date | null;
  dataAdmissaoNoQuadro?: Date | null;
  dataDesligamento: Date | null;
  entradaPorTransferencia?: boolean;
  saidaPorTransferencia?: boolean;
};

/** Uma troca de setor registrada em Movimentações. */
export type TrocaDeSetor = { colaboradorId: string; data: Date; setorAnterior: string };

export type SetorMesAMes = {
  chave: string;
  setor: string;
  /** Quadro hoje. */
  ativos: number;
  /** Quadro de hoje menos o do fim do primeiro mês da série. */
  variacao: number;
  serie: MesDaComparacao[];
};

const SEM_SETOR = "__sem_setor__";
const chaveDoNome = (nome: string) =>
  !nome.trim() || ehSetorSemSetor(nome) ? SEM_SETOR : nome.trim().toLowerCase().replace(/\s+/g, " ");

export function funcionariosMesAMesPorSetor(
  fichas: FichaParaSetorMensal[],
  trocas: TrocaDeSetor[],
  hoje: Date,
  meses = 12,
): SetorMesAMes[] {
  const trocasDe = new Map<string, TrocaDeSetor[]>();
  for (const t of trocas) {
    if (t.data > hoje) continue;
    const lista = trocasDe.get(t.colaboradorId) ?? [];
    lista.push(t);
    trocasDe.set(t.colaboradorId, lista);
  }
  for (const lista of trocasDe.values()) lista.sort((a, b) => a.data.getTime() - b.data.getTime());
  // Setor no dia `d`: o "anterior" da primeira troca DEPOIS de `d`; sem troca depois, o de hoje.
  const setorEm = (f: FichaParaSetorMensal, d: Date) => {
    for (const t of trocasDe.get(f.id) ?? []) if (t.data > d) return t.setorAnterior;
    return f.setor;
  };
  const admissao = (f: FichaParaSetorMensal) => (f.dataAdmissaoNoQuadro === undefined ? f.dataAdmissao : f.dataAdmissaoNoQuadro);

  // Ficha inativa sem data de saída não tem lugar no tempo: fica fora (como no gráfico geral).
  const validas = fichas.filter((f) => f.ativo || f.dataDesligamento !== null);

  const mesesDaSerie: { rotulo: string; ano: number; mes: number; fim: Date; atual: boolean }[] = [];
  for (let i = meses - 1; i >= 0; i--) {
    const ref = somarMesesUTC(hoje, -i);
    const ano = ref.getUTCFullYear();
    const mes = ref.getUTCMonth();
    mesesDaSerie.push({
      rotulo: `${String(mes + 1).padStart(2, "0")}/${ano}`,
      ano,
      mes,
      fim: i === 0 ? hoje : new Date(Date.UTC(ano, mes + 1, 0)),
      atual: i === 0,
    });
  }
  const indiceDoMes = (d: Date | null) =>
    d === null ? -1 : mesesDaSerie.findIndex((m) => m.ano === d.getUTCFullYear() && m.mes === d.getUTCMonth());

  const grupos = new Map<string, { nomes: Map<string, number>; serie: MesDaComparacao[] }>();
  const grupo = (nome: string) => {
    const chave = chaveDoNome(nome);
    let g = grupos.get(chave);
    if (!g) {
      g = { nomes: new Map(), serie: mesesDaSerie.map((m) => ({ mes: m.rotulo, admissoes: 0, desligamentos: 0, quadro: 0 })) };
      grupos.set(chave, g);
    }
    g.nomes.set(nome.trim(), (g.nomes.get(nome.trim()) ?? 0) + 1);
    return g;
  };

  for (const f of validas) {
    const entrada = admissao(f);
    mesesDaSerie.forEach((m, i) => {
      const noQuadro = m.atual
        ? f.ativo
        : (entrada === null || entrada <= m.fim) && (f.dataDesligamento === null || f.dataDesligamento > m.fim);
      if (noQuadro) grupo(setorEm(f, m.fim)).serie[i].quadro++;
    });
    const iEntrada = indiceDoMes(entrada);
    if (iEntrada >= 0 && !f.entradaPorTransferencia && entrada) grupo(setorEm(f, entrada)).serie[iEntrada].admissoes++;
    const iSaida = indiceDoMes(f.dataDesligamento);
    if (iSaida >= 0 && !f.ativo && !f.saidaPorTransferencia) grupo(f.setor).serie[iSaida].desligamentos++;
  }

  return [...grupos.entries()]
    .map(([chave, g]) => {
      const ultimo = g.serie[g.serie.length - 1]?.quadro ?? 0;
      return {
        chave,
        setor:
          chave === SEM_SETOR
            ? "Sem setor definido"
            : [...g.nomes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt-BR"))[0][0],
        ativos: ultimo,
        variacao: ultimo - (g.serie[0]?.quadro ?? 0),
        serie: g.serie,
      };
    })
    .filter((s) => s.serie.some((m) => m.quadro > 0 || m.admissoes > 0 || m.desligamentos > 0))
    .sort(
      (a, b) =>
        Number(a.chave === SEM_SETOR) - Number(b.chave === SEM_SETOR) ||
        b.ativos - a.ativos ||
        a.setor.localeCompare(b.setor, "pt-BR"),
    );
}
