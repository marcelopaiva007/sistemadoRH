import { requireEmpresaAccess, empresasVisiveis } from "@/lib/rh-auth-guard";
import { ehTransferencia } from "@/lib/transferencia";
import { prisma } from "@/lib/prisma";
import { hojeUTC, somarAnosUTC } from "@/lib/datas";
import { empresasDaMesmaMarca } from "@/lib/escopo-marca";
import { cadastroIncompleto } from "@/lib/pendencias";
import { buscarConflitosDeEmailNoGrupo } from "@/lib/colaborador-email";
import { ColaboradoresTable } from "./colaboradores-table";

// A cobrança de cadastro é disparada desta tela por server action, e o laço
// dela é o MESMO do cron (uma chamada ao Telegram mais uma ao SMTP por
// pessoa, em série) — que declara 300 pelo mesmo motivo. Sem isto a action
// herda o padrão da plataforma e morre no meio do lote.
export const maxDuration = 300;

export default async function ColaboradoresPage({
  params,
  searchParams,
}: {
  params: Promise<{ empresaId: string }>;
  searchParams: Promise<{ empresas?: string; status?: string; lacuna?: string; desligados?: string }>;
}) {
  const { empresaId } = await params;
  const {
    empresas: empresasParam,
    status: statusParam,
    lacuna: lacunaParam,
    desligados: desligadosParam,
  } = await searchParams;
  const usuario = await requireEmpresaAccess(empresaId);

  // Mesma regra da tela inicial da empresa: o padrão é a MARCA do caminho, e o
  // filtro ?empresas= (árvore da lateral) estreita DENTRO dela. Até 10/08/2026
  // o padrão era tudo que o usuário enxerga — quem abria a Vapt com acesso ao
  // grupo via os colaboradores dos 11 CNPJs misturados, e "em cada CNPJ os
  // devidos colaboradores" foi exatamente o pedido do RH. De brinde, a base
  // inteira deixa de ser serializada para o navegador a cada abertura.
  const [todasDaMarca, visiveis] = await Promise.all([
    empresasDaMesmaMarca(empresaId),
    empresasVisiveis(usuario),
  ]);
  const daMarcaVisiveis = todasDaMarca.filter((id) => visiveis.includes(id));
  const pedidas = (empresasParam ?? "").split(",").filter(Boolean);
  // SEM filtro, o padrão segue sendo a MARCA do caminho (pedido do RH de
  // 10/08/2026 — abrir a Vapt não mistura os 11 CNPJs do grupo). Mas um
  // `?empresas=` EXPLÍCITO pode atravessar marcas: é o que os cartões da
  // Central de Pendências mandam — eles somam o GRUPO inteiro, e intersectar
  // o pedido com a marca fazia o cartão "Sem Telegram vinculado" dizer 8 e a
  // lista abrir com 1 (reclamação do RH em 01/09/2026; valia igual para "sem
  // setor" e "cadastros incompletos"). A fronteira de segurança continua a
  // interseção com `visiveis`: id digitado à mão na URL não vira acesso.
  const escopo =
    pedidas.length === 0 ? daMarcaVisiveis : pedidas.filter((id) => visiveis.includes(id));
  // Catálogos e mapa de marca cobrem TUDO que a tela pode mostrar — a marca
  // do caminho e as que entraram pelo filtro explícito.
  const escopoCatalogo = [...new Set([...daMarcaVisiveis, ...escopo])];

  // 26/11/2026: desligado há mais de um ano não vem mais por padrão. A lista
  // inteira (todos os anos de desligamento) era serializada para o navegador a
  // cada abertura, e o padrão da tela é "Ativos" — quem procura alguém antigo
  // pede com ?desligados=todos (o aviso na tela tem o link). Três casos trazem
  // tudo sem pedir, para os números de fora continuarem batendo com a lista:
  // ?status=inativos e ?lacuna= (blocos "Lacunas dos desligados" e
  // "Preenchimento da base", que contam a base inteira) e o próprio
  // ?desligados=todos. Desligado SEM data de desligamento sempre vem — é
  // lacuna a corrigir, não histórico. O recorte de empresas é o mesmo `escopo`
  // de antes: isto só tira linhas de dentro dele.
  const trazTodosDesligados =
    desligadosParam === "todos" || statusParam === "inativos" || Boolean(lacunaParam);
  const corteDesligados = somarAnosUTC(hojeUTC(), -1);
  const filtroDesligadosAntigos = trazTodosDesligados
    ? {}
    : {
        OR: [
          { ativo: true },
          { dataDesligamento: null },
          { dataDesligamento: { gte: corteDesligados } },
        ],
      };

  const [linhas, setores, posicoes, desligadosAntigosOcultos] = await Promise.all([
    // `select` explícito, não `include`: esta lista vai inteira para um Client
    // Component, e tudo que entra aqui é serializado no HTML enviado ao
    // navegador. Com `include` iam junto salarioBase, bancoConta, bancoAgencia,
    // chavePix, rg, pis e o resto da ficha — de toda a base visível, mesmo sem
    // a tela mostrar nada disso. São os mesmos campos que lib/audit.ts trata
    // como sensíveis.
    prisma.colaborador.findMany({
      where: { empresaId: { in: escopo }, ...filtroDesligadosAntigos },
      orderBy: [{ ativo: "desc" }, { empresaId: "asc" }, { nome: "asc" }],
      select: {
        id: true,
        nome: true,
        cpf: true,
        email: true,
        telefone: true,
        telegramChatId: true,
        // Telegram recusou a última mensagem (OS 11/11/2026, item 4).
        telegramInvalidoEm: true,
        supervisorId: true,
        gerente: true,
        ativo: true,
        empresaId: true,
        setorId: true,
        posicaoId: true,
        setor: { select: { nome: true } },
        posicao: { select: { nome: true } },
        // Lidos só para derivar os booleanos abaixo — não seguem para o cliente.
        salarioBase: true,
        dataAdmissao: true,
        feriasConferidasEm: true,
        dataDesligamento: true,
        motivoDesligamento: true,
        // RG e endereço entram AQUI e param aqui: viram um único booleano
        // `semCadastroCompleto` logo abaixo. Mandá-los para a tabela colocaria
        // documento e endereço de toda a base no HTML da página — é exatamente
        // o que o comentário do tipo `Colaborador` em colaboradores-table.tsx
        // proíbe. Os campos bancários saíram da consulta em 13/08/2026, quando
        // deixaram de pesar na regra de cadastro completo.
        rg: true,
        logradouro: true,
        numeroEndereco: true,
        bairro: true,
        uf: true,
        _count: {
          select: {
            ferias: true,
            // Só as PENDENTES de assinatura — vira o booleano do filtro
            // ?lacuna=disciplinar, o destino do cartão "Disciplinar sem
            // assinatura" da tela de Pendências. Mesma condição do contador
            // (lib/pendencias.ts), para o número e a lista baterem.
            ocorrenciasDisciplinares: { where: { statusAssinatura: "PENDENTE" } },
          },
        },
      },
    }),
    // Buscar setores/posições para TODA a marca, não apenas o escopo filtrado.
    // O usuário pode ter aberto um CNPJ específico sem cargos, mas quer oferecer
    // aqueles que existem em irmãos da mesma marca (catálogo unificado).
    prisma.setor.findMany({ where: { empresaId: { in: escopoCatalogo }, ativo: true }, orderBy: { nome: "asc" } }),
    prisma.posicao.findMany({ where: { empresaId: { in: escopoCatalogo }, ativo: true }, orderBy: { nome: "asc" } }),
    trazTodosDesligados
      ? Promise.resolve(0)
      : prisma.colaborador.count({
          where: { empresaId: { in: escopo }, ativo: false, dataDesligamento: { lt: corteDesligados } },
        }),
  ]);

  // empresaId → marcaId, para o formulário de novo/editar colaborador oferecer
  // só o catálogo da marca da empresa-alvo. O catálogo de setores/cargos foi
  // unificado por marca, e a validação no servidor aceita a marca inteira —
  // mas nunca outra marca (um ADMIN enxerga todas aqui).
  // Busca para TODA a marca visível (daMarcaVisiveis), não apenas o escopo
  // filtrado, porque os cargos/setores são catálogo unificado da marca.
  const empresasComMarca = await prisma.empresa.findMany({
    where: { id: { in: escopoCatalogo } },
    select: { id: true, marcaId: true },
  });
  const marcaPorEmpresa = Object.fromEntries(empresasComMarca.map((e) => [e.id, e.marcaId]));

  // O filtro "?lacuna=salario|admissao" só precisa saber SE o campo está vazio.
  // Trocar o valor pelo booleano aqui mantém salário e data de admissão dentro
  // do servidor sem perder o filtro.
  const umAnoAtras = somarAnosUTC(hojeUTC(), -1);
  const colaboradores = linhas.map(
    ({
      salarioBase, dataAdmissao, dataDesligamento, motivoDesligamento, _count,
      rg, logradouro, numeroEndereco, bairro, uf,
      ...c
    }) => ({
      ...c,
      semSalario: salarioBase === null || salarioBase === undefined,
      semAdmissao: !dataAdmissao,
      // Mesma regra que conta o cartão "Cadastros incompletos" em
      // lib/pendencias.ts — a função é literalmente a mesma, para o número do
      // cartão e o tamanho desta lista nunca discordarem.
      semCadastroCompleto: cadastroIncompleto({
        cpf: c.cpf, email: c.email, telefone: c.telefone, dataAdmissao,
        rg, logradouro, numeroEndereco, bairro, uf,
      }),
      // Mesma regra de lib/dashboard.ts::lacunasDaBase e
      // lib/ferias-passivo.ts::semHistoricoDeFerias: 1+ ano de casa e nenhuma
      // solicitação de férias registrada.
      semFerias: Boolean(dataAdmissao && dataAdmissao < umAnoAtras && _count.ferias === 0 && !c.feriasConferidasEm),
      semDataDesligamento: !dataDesligamento,
      semMotivoDesligamento: !motivoDesligamento,
      // Ficha encerrada porque a pessoa foi para outro CNPJ do grupo — o chip
      // diz "Transferido" em vez de "Inativo" (lib/transferencia.ts).
      transferido: !c.ativo && ehTransferencia(motivoDesligamento),
      comDisciplinarPendente: _count.ocorrenciasDisciplinares > 0,
    }),
  );

  const candidatosConflito = colaboradores
    .filter((c) => Boolean(c.email))
    .map((c) => ({ id: c.id, cpf: c.cpf, email: c.email }));
  const conflitosEmailExternos = await buscarConflitosDeEmailNoGrupo(
    prisma,
    escopo,
    candidatosConflito,
  );

  return (
    <ColaboradoresTable
      empresaId={empresaId}
      empresasDoEscopo={escopo}
      colaboradores={colaboradores}
      conflitosEmailExternos={conflitosEmailExternos}
      setores={setores}
      posicoes={posicoes}
      marcaPorEmpresa={marcaPorEmpresa}
      desligadosAntigosOcultos={desligadosAntigosOcultos}
    />
  );
}
