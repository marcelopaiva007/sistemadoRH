import { empresasDoMesmoGrupo } from "@/lib/transferencia-empresa";
import { notFound } from "next/navigation";
import { requireEmpresaAccess } from "@/lib/rh-auth-guard";
import { empresasDaMesmaMarca } from "@/lib/escopo-marca";
import { prisma } from "@/lib/prisma";
import { calcularFerias } from "@/lib/ferias";
import { conformidadeDoColaborador, situacaoDoExame } from "@/lib/conformidade";
import { pendenciasDaAdmissao } from "@/lib/admissao";
import { faltasNaFicha, documentosFaltando } from "@/lib/cobranca-cadastro-colaborador";
import { opcoesDoCatalogo } from "@/lib/catalogos";
import { avisosDeDecisao, faixasDeFerias } from "@/lib/configuracao-avisos";
import { situacaoDosPeriodos } from "@/lib/ferias-faixas";
import { ColaboradorDetalhe } from "./colaborador-detalhe";
import { ehTransferencia } from "@/lib/transferencia";
import { Trilha } from "@/components/trilha";

// Ficha completa do colaborador: dados cadastrais, dependentes, dossiê digital,
// férias e ausências. Sempre escopada à empresa da rota — o id do colaborador
// sozinho nunca abre a ficha de outra empresa.
// A cobrança de cadastro é disparada desta tela por server action, e o laço
// dela é o MESMO do cron (uma chamada ao Telegram mais uma ao SMTP por
// pessoa, em série) — que declara 300 pelo mesmo motivo. Sem isto a action
// herda o padrão da plataforma e morre no meio do lote.
export const maxDuration = 300;

export default async function ColaboradorPage({
  params,
}: {
  params: Promise<{ empresaId: string; colaboradorId: string }>;
}) {
  const { empresaId, colaboradorId } = await params;
  await requireEmpresaAccess(empresaId);

  const colaborador = await prisma.colaborador.findFirst({
    where: { id: colaboradorId, empresaId },
    // `pontoPinHash` NUNCA sai do servidor (26/11/2026). Este objeto vai
    // inteiro para <ColaboradorDetalhe> ("use client") e, pelo `include` sem
    // `select`, levava junto o bcrypt do PIN do ponto — 6 dígitos, 1 milhão
    // de combinações, quebrável offline em minutos por quem abrisse o payload
    // da página. A ficha não usa o PIN (quem define/reseta é a aba
    // Colaboradores do Ponto). É o único hash/segredo do model Colaborador.
    omit: { pontoPinHash: true },
    include: {
      setor: true,
      posicao: true,
      supervisor: { select: { id: true, nome: true } },
      _count: { select: { dependentes: { where: { planoSaude: true } } } },
    },
  });
  if (!colaborador) notFound();

  // Nome do CNPJ de destino, para a ficha antiga dizer "Transferido → X".
  const transferidoParaNome =
    !colaborador.ativo && ehTransferencia(colaborador.motivoDesligamento) && colaborador.transferidoParaEmpresaId
      ? ((await prisma.empresa.findUnique({
          where: { id: colaborador.transferidoParaEmpresaId },
          select: { nome: true },
        }))?.nome ?? null)
      : null;

  // Setores e cargos são oferecidos no escopo da MARCA: o catálogo foi
  // unificado por grupo (telas de Setores/Cargos), então a linha do cargo de
  // quem é deste CNPJ pode viver num CNPJ irmão — buscar só por empresaId
  // deixava os seletores da ficha e da Carreira quase vazios.
  const escopoMarca = await empresasDaMesmaMarca(empresaId);

  const [dependentes, documentos, ferias, ausencias, requisitos, certificados, exames, setores, posicoes, candidatosSupervisor, movimentacoes, beneficios, entregasEpi, acidentes, ausenciasElegiveis, checklistDesligamento, entrevistaDesligamento, avaliacoes, metas, pdi, participacoesTreinamento, treinamentosAtivos, candidaturaDeOrigem, checklistIntegracao] =
    await Promise.all([
    prisma.dependente.findMany({ where: { colaboradorId }, orderBy: { nome: "asc" } }),
    prisma.documentoColaborador.findMany({
      where: { colaboradorId },
      orderBy: [{ createdAt: "desc" }],
      // `conteudo` fica fora de propósito: é o blob do anexo e nunca deve
      // trafegar numa listagem.
      select: {
        id: true,
        tipo: true,
        descricao: true,
        emitidoEm: true,
        validoAte: true,
        observacoes: true,
        criadoPorNome: true,
        createdAt: true,
        arquivo: { select: { id: true, nome: true, mimeType: true, tamanhoBytes: true } },
      },
    }),
    prisma.solicitacaoFerias.findMany({
      where: { colaboradorId },
      orderBy: [{ dataInicio: "desc" }],
    }),
    prisma.ausencia.findMany({
      where: { colaboradorId },
      orderBy: [{ dataInicio: "desc" }],
      select: {
        id: true,
        tipo: true,
        dataInicio: true,
        dataFim: true,
        dias: true,
        periodo: true,
        horaInicio: true,
        horaFim: true,
        abonada: true,
        cid: true,
        profissional: true,
        registroProfissional: true,
        observacoes: true,
        status: true,
        motivoDecisao: true,
        decididoPorNome: true,
        registradoPorNome: true,
        arquivo: { select: { id: true, nome: true, mimeType: true, tamanhoBytes: true } },
      },
    }),
    prisma.requisitoNR.findMany({ where: { posicaoId: colaborador.posicaoId }, orderBy: { norma: "asc" } }),
    prisma.certificadoNR.findMany({
      where: { colaboradorId },
      orderBy: [{ realizadoEm: "desc" }],
      select: {
        id: true,
        norma: true,
        realizadoEm: true,
        validoAte: true,
        cargaHoraria: true,
        instrutor: true,
        arquivo: { select: { id: true, nome: true } },
      },
    }),
    prisma.exameOcupacional.findMany({
      where: { colaboradorId },
      orderBy: [{ realizadoEm: "desc" }],
      select: {
        id: true,
        tipo: true,
        realizadoEm: true,
        validoAte: true,
        resultado: true,
        restricoes: true,
        medico: true,
        clinica: true,
        arquivo: { select: { id: true, nome: true } },
      },
    }),
    prisma.setor.findMany({ where: { empresaId: { in: escopoMarca }, ativo: true }, orderBy: { nome: "asc" } }),
    prisma.posicao.findMany({ where: { empresaId: { in: escopoMarca }, ativo: true }, orderBy: { nome: "asc" } }),
    prisma.colaborador.findMany({
      where: { empresaId, ativo: true, id: { not: colaboradorId } },
      orderBy: { nome: "asc" },
      select: { id: true, nome: true },
    }),
    prisma.movimentacao.findMany({
      where: { colaboradorId },
      orderBy: { dataEfetiva: "desc" },
      select: {
        id: true,
        tipo: true,
        dataEfetiva: true,
        setorAnteriorNome: true,
        setorNovoNome: true,
        posicaoAnteriorNome: true,
        posicaoNovaNome: true,
        supervisorAnteriorNome: true,
        supervisorNovoNome: true,
        empresaAnteriorNome: true,
        empresaNovaNome: true,
        motivo: true,
        registradoPorNome: true,
      },
    }),
    prisma.beneficioColaborador.findMany({
      where: { colaboradorId },
      orderBy: [{ dataFim: "asc" }, { dataInicio: "desc" }],
    }),
    prisma.entregaEPI.findMany({
      where: { colaboradorId },
      orderBy: [{ dataEntrega: "desc" }],
      select: {
        id: true,
        tipo: true,
        ca: true,
        fabricante: true,
        quantidade: true,
        dataEntrega: true,
        validoAte: true,
        motivo: true,
        assinado: true,
        arquivo: { select: { id: true, nome: true } },
      },
    }),
    prisma.acidenteTrabalho.findMany({
      where: { colaboradorId },
      orderBy: [{ dataHora: "desc" }],
      select: {
        id: true,
        dataHora: true,
        tipo: true,
        local: true,
        descricao: true,
        parteCorpoAtingida: true,
        houveAfastamento: true,
        catEmitida: true,
        catNumero: true,
        situacao: true,
        arquivo: { select: { id: true, nome: true } },
      },
    }),
    prisma.ausencia.findMany({
      where: { colaboradorId, tipo: "ACIDENTE_TRABALHO", acidente: null },
      orderBy: [{ dataInicio: "desc" }],
      select: { id: true, dataInicio: true, dataFim: true },
    }),
    prisma.checklistDesligamento.findMany({
      where: { colaboradorId },
      orderBy: [{ createdAt: "asc" }],
      select: { id: true, item: true, descricao: true, concluido: true, concluidoPorNome: true },
    }),
    prisma.entrevistaDesligamento.findUnique({
      where: { colaboradorId },
      select: {
        dataEntrevista: true,
        motivoReal: true,
        recomendariaEmpresa: true,
        satisfacaoGeral: true,
        pontosPositivos: true,
        pontosMelhoria: true,
        observacoes: true,
      },
    }),
    prisma.avaliacaoDesempenho.findMany({
      where: { colaboradorId },
      orderBy: [{ createdAt: "desc" }],
      select: {
        id: true,
        tipoAvaliador: true,
        avaliadorNome: true,
        notaFinal: true,
        potencial: true,
        pontosFortes: true,
        pontosDesenvolvimento: true,
        comentarios: true,
        status: true,
        concluidaEm: true,
        ciclo: { select: { id: true, nome: true, tipo: true, encerrado: true } },
        notas: { select: { competencia: true, nota: true } },
      },
    }),
    prisma.meta.findMany({
      where: { colaboradorId },
      orderBy: [{ dataFim: "asc" }],
      select: {
        id: true,
        titulo: true,
        descricao: true,
        dataInicio: true,
        dataFim: true,
        progresso: true,
        status: true,
      },
    }),
    prisma.planoDesenvolvimento.findMany({
      where: { colaboradorId },
      orderBy: [{ concluido: "asc" }, { prazo: "asc" }],
      select: {
        id: true,
        titulo: true,
        descricao: true,
        prazo: true,
        concluido: true,
        concluidoPorNome: true,
      },
    }),
    prisma.participacaoTreinamento.findMany({
      where: { colaboradorId },
      orderBy: [{ dataRealizacao: "desc" }],
      select: {
        id: true,
        dataRealizacao: true,
        presente: true,
        notaAvaliacao: true,
        certificadoEmitido: true,
        observacoes: true,
        treinamento: { select: { nome: true, categoria: true } },
        arquivo: { select: { id: true, nome: true } },
      },
    }),
    prisma.treinamento.findMany({
      where: { empresaId, ativo: true },
      orderBy: { nome: "asc" },
      select: { id: true, nome: true },
    }),
    // Só quem entrou por um processo seletivo tem checklist de admissão. Os
    // 208 importados do elleven não têm candidatura, e cobrar documento
    // admissional deles seria ruído permanente na tela.
    prisma.candidatura.findFirst({
      where: { empresaId, colaboradorId },
      select: { id: true, vaga: { select: { id: true, titulo: true } } },
    }),
    prisma.checklistIntegracao.findMany({
      where: { colaboradorId },
      orderBy: [{ concluido: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        item: true,
        descricao: true,
        responsavel: true,
        prazo: true,
        concluido: true,
        concluidoPorNome: true,
      },
    }),
  ]);

  const resumoFerias = colaborador.dataAdmissao
    ? calcularFerias(
        colaborador.dataAdmissao,
        ferias.filter((f) => f.status === "APROVADA" || f.status === "PENDENTE"),
        undefined,
        // Faltas injustificadas (art. 130) e afastamentos do INSS (art. 133)
        // mudam o direito — 26/11/2026. `calcularFerias` só considera as
        // APROVADAS; a lista já vem completa para a aba de ausências.
        ausencias,
      )
    : null;

  const conformidade = conformidadeDoColaborador(requisitos, certificados);
  // Vencimento do ASO pela NR-7 (26/11/2026) — ver lib/aso-periodicidade.ts.
  const situacaoExame = situacaoDoExame(exames, undefined, { dataNascimento: colaborador.dataNascimento });

  // Fora do Promise.all de cima de propósito: aquele array já tem 24
  // posições — inserir no meio dele para uma busca nova é o tipo de mudança
  // fácil de desalinhar sem notar. Esta é independente e mais barata que
  // tudo ali (uma tabela pequena, sem relations).
  // Opções de "Transferir para outra empresa do grupo" (OS 11/11/2026, item
  // 6): empresas do grupo e o catálogo de setor/cargo de cada MARCA, para o
  // formulário filtrar pela marca escolhida sem nova ida ao servidor.
  const transferencia = colaborador.ativo ? await opcoesDeTransferencia(colaborador.empresaId) : null;

  const tiposBeneficioCustom = await prisma.tipoBeneficio.findMany({
    where: { empresaId, ativo: true },
    orderBy: { nome: "asc" },
    select: { nome: true },
  });

  const [
    tiposEpiDisponiveis,
    motivosEntregaDisponiveis,
    tiposAcidenteDisponiveis,
    tiposMovimentacaoDisponiveis,
    statusMetaDisponiveis,
    competenciasDisponiveis,
    tiposEntregaDisponiveis,
    entregas,
    ocorrenciasDisciplinares,
  ] = await Promise.all([
    opcoesDoCatalogo(empresaId, "TIPO_EPI"),
    opcoesDoCatalogo(empresaId, "MOTIVO_ENTREGA_EPI"),
    opcoesDoCatalogo(empresaId, "TIPO_ACIDENTE"),
    opcoesDoCatalogo(empresaId, "TIPO_MOVIMENTACAO"),
    opcoesDoCatalogo(empresaId, "STATUS_META"),
    opcoesDoCatalogo(empresaId, "COMPETENCIA"),
    opcoesDoCatalogo(empresaId, "TIPO_ENTREGA"),
    // O inventário da pessoa: mesma tabela da tela de Entregas da empresa,
    // recortada por colaborador. Aguardando primeiro, porque é o que se cobra.
    prisma.entregaAoColaborador.findMany({
      where: { colaboradorId },
      orderBy: [{ confirmadoEm: "asc" }, { dataEntrega: "desc" }],
      select: {
        id: true,
        tipo: true,
        descricao: true,
        dataEntrega: true,
        confirmadoEm: true,
        devolvidoEm: true,
        entreguePorNome: true,
        observacoes: true,
      },
    }),
    prisma.ocorrenciaDisciplinar.findMany({
      where: { colaboradorId },
      orderBy: [{ dataFato: "desc" }],
      // Só os metadados da via assinada — o conteúdo do arquivo desce pela
      // rota /api/rh/[empresaId]/arquivos/[arquivoId], sob autorização, e não
      // no HTML desta página.
      include: { arquivo: { select: { id: true, nome: true, tamanhoBytes: true } } },
    }),
  ]);

  // O que a cobrança de cadastro pediria a esta pessoa se saísse agora — a
  // MESMA regra do cron (lib/cobranca-cadastro-colaborador.ts), para a ficha
  // não prometer uma lista e a mensagem mandar outra.
  const cobrancaCadastro = {
    faltas: [...faltasNaFicha(colaborador), ...documentosFaltando(documentos.map((d) => d.tipo))],
    temCanal: Boolean(colaborador.telegramChatId || colaborador.email),
  };

  const [avisos, faixas, analisesFerias, mensagensTelegram] = await Promise.all([
    avisosDeDecisao(),
    faixasDeFerias(),
    // Só as abertas, com o motivo — esta tela é do RH (requireEmpresaAccess
    // barra gestor de setor); o portal não lê esta tabela.
    prisma.analiseFerias.findMany({
      where: { colaboradorId, encerradaEm: null },
      select: { id: true, periodoAquisitivoInicio: true, motivo: true, revisarEm: true, criadaPorNome: true },
    }),
    prisma.mensagemTelegram.findMany({
      where: { colaboradorId },
      orderBy: { enviadaEm: "desc" },
      take: 100,
      select: { id: true, texto: true, entregue: true, erro: true, enviadaEm: true },
    }),
  ]);

  // "Começar até" e faixa de cada período — a mesma regra de Pendências.
  const situacoesFerias = colaborador.dataAdmissao
    ? situacaoDosPeriodos(colaborador.dataAdmissao, ferias, { faixas, ausencias, analises: analisesFerias })
    : [];

  const admissao = candidaturaDeOrigem
    ? {
        vaga: candidaturaDeOrigem.vaga,
        pendencias: pendenciasDaAdmissao({
          dataAdmissao: colaborador.dataAdmissao,
          salarioBase: colaborador.salarioBase,
          tipoContrato: colaborador.tipoContrato,
          tiposDeDocumentoNoDossie: documentos.map((d) => d.tipo),
          temExameAdmissional: exames.some((e) => e.tipo === "ADMISSIONAL"),
        }),
      }
    : null;

  return (
    <div className="space-y-4">
      <Trilha empresaId={empresaId} atual={colaborador.nome} />
      <ColaboradorDetalhe
        empresaId={empresaId}
        colaborador={colaborador}
        transferidoParaNome={transferidoParaNome}
        dependentes={dependentes}
        documentos={documentos}
        ferias={ferias}
        ausencias={ausencias}
        resumoFerias={resumoFerias}
        conformidade={conformidade}
        certificados={certificados}
        exames={exames}
        situacaoExame={situacaoExame}
        setores={setores}
        posicoes={posicoes}
        candidatosSupervisor={candidatosSupervisor}
        movimentacoes={movimentacoes}
        beneficios={beneficios}
        tiposBeneficioCustom={tiposBeneficioCustom.map((t) => t.nome)}
        tiposEpiDisponiveis={tiposEpiDisponiveis}
        motivosEntregaDisponiveis={motivosEntregaDisponiveis}
        tiposAcidenteDisponiveis={tiposAcidenteDisponiveis}
        tiposMovimentacaoDisponiveis={tiposMovimentacaoDisponiveis}
        transferencia={transferencia}
        statusMetaDisponiveis={statusMetaDisponiveis}
        dependentesNoPlanoSaude={colaborador._count.dependentes}
        entregasEpi={entregasEpi}
        entregas={entregas}
        tiposEntregaDisponiveis={tiposEntregaDisponiveis}
        acidentes={acidentes}
        ausenciasElegiveisAcidente={ausenciasElegiveis}
        checklistDesligamento={checklistDesligamento}
        entrevistaDesligamento={entrevistaDesligamento}
        avaliacoes={avaliacoes}
        competenciasDisponiveis={competenciasDisponiveis}
        metas={metas}
        pdi={pdi}
        participacoesTreinamento={participacoesTreinamento}
        treinamentosAtivos={treinamentosAtivos}
        admissao={admissao}
        cobrancaCadastro={cobrancaCadastro}
        checklistIntegracao={checklistIntegracao}
        ocorrenciasDisciplinares={ocorrenciasDisciplinares}
        avisos={avisos}
        situacoesFerias={situacoesFerias}
        analisesFerias={analisesFerias}
        mensagensTelegram={mensagensTelegram}
      />
    </div>
  );
}

async function opcoesDeTransferencia(empresaAtualId: string) {
  const todas = await empresasDoMesmoGrupo(empresaAtualId);
  const atual = todas.find((e) => e.id === empresaAtualId);
  const empresas = todas.filter((e) => e.id !== empresaAtualId);
  if (empresas.length === 0) return null;
  const marcaDe = new Map(todas.map((e) => [e.id, e.marcaId]));
  const ids = todas.map((e) => e.id);
  const [setores, posicoes] = await Promise.all([
    prisma.setor.findMany({ where: { empresaId: { in: ids }, ativo: true }, orderBy: { nome: "asc" }, select: { id: true, nome: true, empresaId: true } }),
    prisma.posicao.findMany({ where: { empresaId: { in: ids }, ativo: true }, orderBy: { nome: "asc" }, select: { id: true, nome: true, empresaId: true } }),
  ]);
  // O catálogo é por marca e pode repetir o nome em CNPJs irmãos: um por nome.
  const porMarca = (lista: { id: string; nome: string; empresaId: string }[]) => {
    const vistos = new Set<string>();
    const out: { id: string; nome: string; marcaId: string }[] = [];
    for (const i of lista) {
      const marcaId = marcaDe.get(i.empresaId);
      if (!marcaId || vistos.has(`${marcaId}:${i.nome}`)) continue;
      vistos.add(`${marcaId}:${i.nome}`);
      out.push({ id: i.id, nome: i.nome, marcaId });
    }
    return out;
  };
  return {
    empresaAtualNome: atual?.nome ?? "",
    empresas,
    setores: porMarca(setores),
    posicoes: porMarca(posicoes),
  };
}
