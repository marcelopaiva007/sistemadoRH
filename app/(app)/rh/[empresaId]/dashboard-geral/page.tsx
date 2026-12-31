import { empresasVisiveis, requireEmpresaAccess } from "@/lib/rh-auth-guard";
import { prisma } from "@/lib/prisma";
import { hojeUTC } from "@/lib/datas";
import { faixasDeFerias } from "@/lib/configuracao-avisos";
import { quadroDeFerias } from "@/lib/ferias-carteira";
import { carregarBaseDaArea } from "@/lib/desligamentos/base";
import { placarDaMeta } from "@/lib/desligamentos/painel";
import { serieMensal } from "@/lib/desligamentos/analises";
import { turnoverNoPeriodo } from "@/lib/bi";
import { ehDirecao } from "@/lib/delegacoes/consultas";
import { custoDeHoje, funcionariosMesAMesPorSetor, serieDaFolha } from "@/lib/dashboard-geral";
import { DashboardGeralView, type DadosDoDashboard } from "./dashboard-geral-view";

// Dashboard (v1.227.0, pedido do CEO em 14/12/2026) — a leitura de um minuto,
// logo abaixo de Pendências. Cada número abre a tela que o explica; nada aqui
// é digitado.
//
// ESCOPO: `empresasVisiveis` + filtro `?empresas=`, a mesma regra do Painel
// executivo e de Planos de ação — sem filtro, tudo o que o usuário enxerga;
// com filtro, a INTERSEÇÃO (id digitado à mão não vira acesso).
//
// CUSTO: só ADMIN e DIRETORIA (`ehDirecao`). Para os demais, as consultas de
// salário e benefício NEM RODAM — o bloco não é escondido no cliente, ele não
// sai do servidor.
export default async function DashboardGeralPage({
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
  const pedidas = (empresasParam ?? "").split(",").filter(Boolean);
  const escopo = pedidas.length === 0 ? visiveis : pedidas.filter((id) => visiveis.includes(id));
  const podeVerCusto = ehDirecao(usuario);
  const hoje = hojeUTC();
  const inicioDoMes = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), 1));
  const inicioMesAnterior = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() - 1, 1));
  const fimMesAnterior = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), 0));

  const inicioDaSerie = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() - 11, 1));
  const [base, planosAtrasados, custo, trocasDeSetor, quadroFerias] = await Promise.all([
    carregarBaseDaArea(empresaId, escopo),
    prisma.planoAcao.count({
      where: { empresaId: { in: escopo }, status: { in: ["ABERTO", "EM_ANDAMENTO"] }, prazo: { lt: hoje } },
    }),
    podeVerCusto ? carregarCusto(escopo, hoje) : Promise.resolve(null),
    // Trocas de setor (Movimentações) da janela do gráfico por setor: só elas
    // mudam o setor de alguém DENTRO dos 12 meses mostrados.
    prisma.movimentacao.findMany({
      where: {
        empresaId: { in: escopo },
        dataEfetiva: { gte: inicioDaSerie, lte: hoje },
        setorAnteriorNome: { not: null },
        setorNovoNome: { not: null },
      },
      select: { colaboradorId: true, dataEfetiva: true, setorAnteriorNome: true },
    }),
    faixasDeFerias().then((faixas) => quadroDeFerias(prisma, escopo, faixas, hoje)),
  ]);

  const fichas = base.fichas;
  const ativos = fichas.filter((f) => f.ativo).length;
  const mesAtual = turnoverNoPeriodo(fichas, ativos, inicioDoMes, hoje, hoje);
  const mesAnterior = turnoverNoPeriodo(fichas, ativos, inicioMesAnterior, fimMesAnterior, hoje);
  const placar = placarDaMeta(fichas, ativos, hoje.getUTCFullYear(), hoje, base.config);

  const dados: DadosDoDashboard = {
    empresas: escopo.length,
    ativos,
    admissoesNoMes: mesAtual.admissoes,
    desligamentosNoMes: mesAtual.desligados,
    desligamentosMesAnterior: mesAnterior.desligados,
    turnover: {
      ano: placar.ano,
      realizadoPct: placar.realizadoPct,
      metaPct: base.config.metaPct,
      limitePct: base.config.limitePct,
      faixa: placar.faixa,
      projecaoPct: placar.projecao?.pct ?? null,
      desligamentos: placar.desligamentos,
    },
    planosAtrasados,
    quadroMesAMes: serieMensal(fichas, ativos, hoje, 12),
    porSetor: funcionariosMesAMesPorSetor(
      fichas,
      trocasDeSetor.map((t) => ({ colaboradorId: t.colaboradorId, data: t.dataEfetiva, setorAnterior: t.setorAnteriorNome ?? "" })),
      hoje,
      12,
    ),
    custo,
  };

  return (
    <DashboardGeralView
      empresaId={empresaId}
      dados={dados}
      // Só o que o cartão mostra desce: quem já é "ciente" fica no servidor.
      quadroFerias={quadroFerias.filter((l) => l.noDashboard)}
    />
  );
}

async function carregarCusto(escopo: string[], hoje: Date): Promise<DadosDoDashboard["custo"]> {
  const [folha, comSalario, beneficios, fotos] = await Promise.all([
    prisma.colaborador.aggregate({
      where: { empresaId: { in: escopo }, ativo: true },
      _sum: { salarioBase: true },
      _count: { _all: true },
    }),
    prisma.colaborador.count({ where: { empresaId: { in: escopo }, ativo: true, salarioBase: { not: null, gt: 0 } } }),
    prisma.beneficioColaborador.aggregate({
      where: { empresaId: { in: escopo }, OR: [{ dataFim: null }, { dataFim: { gte: hoje } }] },
      _sum: { valorEmpresa: true },
    }),
    prisma.fotoMensal.findMany({
      where: { empresaId: { in: escopo } },
      select: { competencia: true, folhaSalarial: true, headcount: true, comSalario: true, semSalario: true },
    }),
  ]);
  return {
    hoje: custoDeHoje(folha._sum.salarioBase ?? 0, beneficios._sum.valorEmpresa ?? 0, folha._count._all, comSalario),
    folhaMesAMes: serieDaFolha(fotos, 12),
  };
}
