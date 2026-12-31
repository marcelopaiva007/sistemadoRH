import { empresasVisiveis, requireEmpresaAccess } from "@/lib/rh-auth-guard";
import { prisma } from "@/lib/prisma";
import { calcularFerias, type PeriodoAquisitivo } from "@/lib/ferias";
import {
  linhasDoQuadro,
  porUrgencia,
  SELECT_FERIAS_CARTEIRA,
  situacaoNaCarteira,
  type LinhaQuadro,
} from "@/lib/ferias-carteira";
import { FAIXAS, piorFaixa, type Faixa } from "@/lib/ferias-faixas";
import { faixasDeFerias } from "@/lib/configuracao-avisos";
import {
  calcularPassivoFerias,
  resumirOrigemDoHistorico,
  resumirProgramacaoFerias,
  semHistoricoDeFerias,
  type ColaboradorParaPassivo,
  type PassivoFerias,
  type PessoaVencida,
} from "@/lib/ferias-passivo";
import { hojeUTC } from "@/lib/datas";
import { FeriasView } from "./ferias-view";

// Tela de Férias do Departamento Pessoal.
//
// Saiu de dentro de Vencimentos porque as duas coisas têm natureza diferente:
// documento vencido se renova, férias vencidas viram passivo em dobro (art.
// 137) e só se resolvem concedendo. Misturado, o alerta mais caro do RH ficava
// perdido no meio dos certificados de NR.
//
// Os períodos aquisitivos NÃO vêm do banco — `calcularFerias` deriva tudo da
// data de admissão mais as solicitações registradas. Ver lib/ferias.ts.
//
// ESCOPO: `empresasVisiveis`, não o CNPJ da URL. Férias vencidas são dívida do
// GRUPO — quem decide sobre elas decide sobre o caixa das 8 empresas, e ler CNPJ
// por CNPJ faz seis pessoas espalhadas em quatro empresas parecerem seis casos
// isolados. O filtro de marca/CNPJ da lateral continua valendo (`?empresas=`).
//
// PRIVACIDADE: `salarioBase` é buscado aqui e NÃO desce para o cliente. O que
// atravessa é o agregado (`PassivoFerias`) e, na lista nominal, apenas DIAS: o
// valor por pessoa é reversível (dias × salário ÷ 30 × 4/3 ⇒ salário) e esta
// tela é alcançável por GESTOR_SETOR. Dinheiro só aparece somado por CNPJ ou
// pelo grupo — mesmo critério já usado em Indicadores para custo por setor.

export type LinhaFerias = {
  colaboradorId: string;
  nome: string;
  empresaId: string;
  empresa: string;
  setor: string;
  admissao: string;
  periodo: PeriodoAquisitivo | null;
  /** Período aquisitivo corrente, ainda não fechado — traz `progresso` dos 12 meses. */
  emCurso: PeriodoAquisitivo | null;
  saldoTotal: number;
  semHistorico: boolean;
  /** Última data para gozar todo o saldo do período mostrado sem pagar em dobro. */
  comecarAte: Date | null;
  /** Dias a pagar em dobro, somados todos os períodos que passaram do prazo. */
  diasEmDobro: number;
  /**
   * A faixa mais grave entre os períodos da pessoa — a MESMA conta do cartão de
   * férias em Pendências (lib/pendencias.ts), pessoa a pessoa. Nulo: não é
   * pendência.
   */
  faixa: Faixa | null;
  /** Revisão mais próxima entre os períodos em análise. */
  emAnaliseAte: Date | null;
  /** O período mostrado está completo e ainda no prazo. */
  vencida: boolean;
};

/** Passivo por pessoa SEM as colunas de dinheiro — ver nota de privacidade acima. */
export type PessoaVencidaNaTela = Omit<PessoaVencida, "reais" | "reaisEmDobro">;

/**
 * O recorte de `PassivoFerias` que pode ser serializado no HTML.
 *
 * `fila.linhas` também fica de fora: a fila por pessoa já é a tabela principal
 * desta tela, ordenada pelo mesmo critério — mandar as duas seria pagar o
 * transporte de 215 linhas duas vezes para desenhar a mesma informação.
 */
export type PassivoNaTela = Omit<PassivoFerias, "vencido" | "fila"> & {
  vencido: Omit<PassivoFerias["vencido"], "lista"> & { lista: PessoaVencidaNaTela[] };
  fila: Omit<PassivoFerias["fila"], "linhas">;
};

export default async function FeriasPage({
  params,
  searchParams,
}: {
  params: Promise<{ empresaId: string }>;
  searchParams: Promise<{ empresas?: string }>;
}) {
  const { empresaId } = await params;
  const { empresas: empresasParam } = await searchParams;
  const usuario = await requireEmpresaAccess(empresaId);

  const visiveis = await empresasVisiveis(usuario);
  // Mesma regra de `filtro-empresas.tsx::useFiltroEmpresas`: sem filtro na URL,
  // tudo que o usuário enxerga; com filtro, a INTERSEÇÃO — id digitado à mão não
  // vira acesso. Repetida aqui (e não importada) porque aquele módulo é "use
  // client": importá-lo de um Server Component traz referência de cliente, não
  // função. Se mudar lá, muda aqui. Mesma duplicação registrada no Placar.
  const pedidas = (empresasParam ?? "").split(",").filter(Boolean);
  const escopo = pedidas.length === 0 ? visiveis : pedidas.filter((id) => visiveis.includes(id));

  const hoje = hojeUTC();

  const [colaboradores, solicitacoes, empresas, faixas] = await Promise.all([
    // `select` explícito, nunca `include`: o que sai daqui é serializado no HTML.
    // `salarioBase` entra porque a provisão precisa dele, e sai antes de chegar
    // ao Client Component — ver a nota de privacidade no topo.
    prisma.colaborador.findMany({
      // TODOS os ativos, inclusive os sem data de admissão: é `calcularPassivoFerias`
      // que conta quem ficou de fora. Filtrar aqui faria o total nascer certo e mudo.
      where: { empresaId: { in: escopo }, ativo: true },
      orderBy: { nome: "asc" },
      select: {
        id: true,
        nome: true,
        empresaId: true,
        dataAdmissao: true,
        salarioBase: true,
        empresa: { select: { nome: true } },
        setor: { select: { nome: true } },
        feriasConferidasEm: true,
        // Férias, ausências, análises e "ciente": a mesma busca do Dashboard e
        // de Pendências (lib/ferias-carteira.ts). Ficam no servidor — o que
        // desce é só o período já calculado.
        ...SELECT_FERIAS_CARTEIRA,
      },
    }),
    // Sem filtro de status nem de colaborador ativo: aqui a pergunta não é
    // "quanto se deve", é "de onde veio este histórico e o que está agendado".
    // Um registro recusado ou de quem já saiu continua contando para responder
    // se o módulo é arquivo de importação ou ferramenta de programação.
    prisma.solicitacaoFerias.findMany({
      where: { empresaId: { in: escopo } },
      // `status` porque a regra de "programada" (contaComoProgramada) descarta
      // REPROVADA/CANCELADA — pedido morto não é agenda.
      select: { dataInicio: true, status: true, observacoes: true, solicitadoPorId: true },
    }),
    prisma.empresa.findMany({
      where: { id: { in: escopo } },
      select: { nome: true, marca: { select: { nome: true } } },
    }),
    faixasDeFerias(),
  ]);

  const paraPassivo: ColaboradorParaPassivo[] = colaboradores.map((c) => ({
    colaboradorId: c.id,
    nome: c.nome,
    empresaId: c.empresaId,
    empresaNome: c.empresa.nome,
    dataAdmissao: c.dataAdmissao,
    salarioBase: c.salarioBase,
    solicitacoes: c.ferias,
    ausencias: c.ausencias,
    feriasConferidasEm: c.feriasConferidasEm,
  }));

  const passivo = calcularPassivoFerias(paraPassivo, hoje);
  const programacao = resumirProgramacaoFerias(solicitacoes, hoje);
  const origem = resumirOrigemDoHistorico(solicitacoes);

  const linhas: LinhaFerias[] = [];
  const quadro: LinhaQuadro[] = [];
  for (const c of colaboradores) {
    if (!c.dataAdmissao) continue;
    const resumo = calcularFerias(c.dataAdmissao, c.ferias, hoje, c.ausencias);
    const situacoes = situacaoNaCarteira(c, faixas, hoje);
    quadro.push(...linhasDoQuadro(c, situacoes));

    // O período que o RH precisa resolver primeiro: o da faixa mais grave; sem
    // pendência, o que tem de começar antes. Em análise só aparece quando é o
    // único em aberto.
    const abertos = situacoes.filter((s) => s.aProgramar > 0);
    const ordem = (s: (typeof abertos)[number]) =>
      s.emAnaliseAte ? FAIXAS.length + 1 : s.faixa ? FAIXAS.indexOf(s.faixa) : FAIXAS.length;
    const critico = [...abertos].sort(
      (a, b) => ordem(a) - ordem(b) || (a.comecarAte?.getTime() ?? 0) - (b.comecarAte?.getTime() ?? 0),
    )[0];
    const revisoes = situacoes.flatMap((s) => (s.emAnaliseAte ? [s.emAnaliseAte] : []));

    linhas.push({
      colaboradorId: c.id,
      nome: c.nome,
      empresaId: c.empresaId,
      empresa: c.empresa.nome,
      setor: c.setor.nome,
      admissao: c.dataAdmissao.toISOString(),
      periodo: critico?.periodo ?? null,
      emCurso: resumo.periodos.find((p) => p.status === "EM_CURSO") ?? null,
      saldoTotal: resumo.saldoDisponivel,
      // Mais de um período adquirido e nenhuma férias registrada é quase sempre
      // buraco de cadastro, não alguém que nunca saiu de férias. Desde a
      // v1.233.0 é aviso informativo em "Passivo & panorama", não situação da
      // fila. A regra mora em lib/ferias-passivo.ts.
      semHistorico: semHistoricoDeFerias(c.ferias, resumo.periodos, c.feriasConferidasEm),
      comecarAte: critico?.comecarAte ?? null,
      diasEmDobro: situacoes.filter((x) => x.faixa === "EM_DOBRA").reduce((t, x) => t + x.aProgramar, 0),
      faixa: piorFaixa(situacoes),
      emAnaliseAte: revisoes.length > 0 ? new Date(Math.min(...revisoes.map((d) => d.getTime()))) : null,
      vencida: !!critico && critico.periodo.diasAteLimite >= 0,
    });
  }
  quadro.sort(porUrgencia);

  const passivoNaTela: PassivoNaTela = {
    ...passivo,
    vencido: {
      ...passivo.vencido,
      // Campo a campo, e não `omit`: o que atravessa a fronteira servidor →
      // cliente fica escrito, e um campo novo na lib não desce sozinho.
      lista: passivo.vencido.lista.map((p) => ({
        colaboradorId: p.colaboradorId,
        nome: p.nome,
        empresaId: p.empresaId,
        empresa: p.empresa,
        dias: p.dias,
        vencidoHaDias: p.vencidoHaDias,
        desde: p.desde,
        semHistorico: p.semHistorico,
      })),
    },
    fila: {
      janelaMeses: passivo.fila.janelaMeses,
      pessoas: passivo.fila.pessoas,
      dias: passivo.fila.dias,
    },
  };

  const marcas = [...new Set(empresas.map((e) => e.marca.nome))].sort((a, b) =>
    a.localeCompare(b, "pt-BR"),
  );

  return (
    <FeriasView
      empresaId={empresaId}
      linhas={linhas}
      quadro={quadro}
      faixas={faixas}
      passivo={passivoNaTela}
      programacao={programacao}
      origem={origem}
      escopo={{ cnpjs: empresas.length, marcas }}
    />
  );
}
