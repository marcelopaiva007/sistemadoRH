"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireFrotaEmpresa } from "@/lib/processos-auth-guard";
import { empresasVisiveis } from "@/lib/rh-auth-guard";
import { empresasDoGrupo, grupoDoUsuario } from "@/lib/grupo";
import { moverHistoricoDoVeiculo } from "@/lib/transferencia-empresa";
import { registrarAuditoria } from "@/lib/audit";
import { lerAnexo } from "@/lib/anexos";
import { blobConfigurado, enviarDocumentoVeiculoParaBlob, removerDoBlob } from "@/lib/blob";
import { dataDoFormulario, dataHoraDoFormularioBrasilia, hojeUTC, somarDiasUTC } from "@/lib/datas";
import { retratoLicenciamento } from "@/lib/processos/licenciamento";
import {
  normalizarPlaca,
  placaValida,
  formatarPlaca,
  notificacaoFicta,
  prazoIndicacao,
  rotulo,
  TIPOS_DOCUMENTO_VEICULO,
  DIAS_NOVO_CRV,
  DIAS_COMUNICACAO_VENDA,
  PONTOS_POR_NATUREZA,
} from "@/lib/processos/ctb";
import type { ActionResult } from "@/lib/constants";
import { cpfValido } from "@/lib/cpf";
import { nomeDoCondutor, SELECT_NOME_CONDUTOR } from "@/lib/processos/condutor";
import { ehTipoVeiculo } from "@/lib/processos/tipo-veiculo";
import { cnpjValido } from "@/lib/cnpj";

// Frota do módulo Processos & Ativos.
//
// A regra de acesso NÃO é reimplementada aqui: toda action chama
// `requireProcessosEmpresa`, que por sua vez pergunta a `usuarioAlcancaEmpresa`
// — a mesma função que o RH usa, e que já cobre papel global, vínculo por CNPJ
// e vínculo por marca. Foi reimplementar essa regra à mão que deixou nove rotas
// de API com cinco variantes diferentes em 11/08/2026.
//
// E o escopo de empresa é sempre RECALCULADO no servidor. Action "use server" é
// endpoint público: um POST à mão com o `empresaId` de outro CNPJ tem que
// esbarrar na guarda, nunca no formulário.
//
// REGRA DE ESCOPO DAS ESCRITAS: as telas são CONSOLIDADAS (listam todos os
// CNPJs que a pessoa enxerga), então o alvo de uma ação pode ser de outro CNPJ
// que não o da URL. Toda busca de alvo usa `empresasVisiveis(usuario)` — o que
// a pessoa alcança —, e o `empresaId` GRAVADO vem sempre DO PRÓPRIO ALVO
// (veiculo.empresaId, colaborador.empresaId), nunca da URL. A primeira versão
// destas actions travava tudo no CNPJ do caminho: cada linha de outro CNPJ na
// tela consolidada falhava com "não encontrado no seu acesso" — e a edição de
// veículo ainda REESCREVIA o dono para o CNPJ da URL, mudando o carro de
// empresa em silêncio.

function caminho(empresaId: string) {
  return `/processos/${empresaId}`;
}

/** Cadastra ou edita um veículo. */
export async function salvarVeiculo(input: {
  id?: string | null;
  empresaId: string;
  placa: string;
  /**
   * Cadastro provisório SEM placa (OS 11/11/2026, item 9): tuk-tuk e moto
   * ainda não emplacados. O sistema gera o identificador interno
   * SEMPLACA<nº> no lugar da placa — o mesmo formato que a importação da
   * planilha já usava — e o veículo nasce "não emplacado". Quando a placa
   * sair, é só editar e digitar a placa de verdade.
   */
  semPlaca?: boolean;
  /** Tipo informado à mão (OS 11/11/2026, item 8). Vazio = deduzir. */
  tipo?: string | null;
  renavam?: string | null;
  chassi?: string | null;
  marca?: string | null;
  modelo?: string | null;
  anoFab?: number | null;
  anoModelo?: number | null;
  ufEmplacamento?: string | null;
  municipioEmplacamento?: string | null;
  propriedade?: string | null;
  motorizacao?: string | null;
  situacao?: string | null;
  aderidoSne?: boolean;
  dataAdesaoSne?: string | null;
  recallPendente?: boolean;
  hodometroAtual?: number | null;
  /** Valor de referência da tabela FIPE, em reais — informado à mão. */
  valorFipe?: number | null;
  observacoes?: string | null;
  cidadeBase?: string | null;
  setor?: string | null;
  emplacado?: boolean;
  motoristaInformado?: string | null;
  /** Motorista do CADASTRO de colaboradores (31/08/2026) — o texto acima é legado. */
  motoristaColaboradorId?: string | null;
  /** Motorista externo já cadastrado (v1.233.0) — exclui o de cima. */
  motoristaExternoId?: string | null;
  /** Motorista externo NOVO: vira um condutor sem ficha de colaborador. */
  motoristaExternoNovo?: DadosExterno | null;
  /** Proprietário que consta no CRLV — CPF ou CNPJ (04/11/2026). Diferente
   *  da empresa onde o carro trabalha (`empresaId`/`empresaDestinoId`). */
  proprietarioNome?: string | null;
  proprietarioDocumento?: string | null;
  /** A empresa onde o veículo TRABALHA, escolhida no formulário. Na edição,
   *  mover para outro CNPJ que o usuário alcança (é como o RH tira da empresa
   *  provisória "A DEFINIR"); desde 04/11/2026 vale também no cadastro novo,
   *  que antes caía sempre no CNPJ da URL. */
  empresaDestinoId?: string | null;
}): Promise<ActionResult & { id?: string }> {
  const usuario = await requireFrotaEmpresa(input.empresaId);

  // EDITANDO: o alvo tem que estar no alcance do usuário — o `update` por id
  // puro aceitaria o id de um veículo de empresa que ele nem enxerga (IDOR).
  // E o veículo FICA na empresa dele: a tela é consolidada, então editar um
  // carro da empresa B estando na URL da empresa A não pode mudá-lo de dono.
  let existente:
    | { id: string; empresaId: string; placa: string; aderidoSne: boolean; dataAdesaoSne: Date | null }
    | null = null;
  // O CNPJ de destino, quando o usuário move o veículo na edição. Só vale para
  // um CNPJ que ele alcança — nunca da URL, e por escolha explícita.
  let empresaDestino: string | null = null;
  if (!input.id && input.empresaDestinoId && input.empresaDestinoId !== input.empresaId) {
    // Cadastro novo direto na empresa onde o carro trabalha — a mesma regra da
    // edição: só um CNPJ que a pessoa alcança, nunca um id solto do payload.
    const visiveis = await empresasVisiveis(usuario);
    if (!visiveis.includes(input.empresaDestinoId)) {
      return { ok: false, error: "Empresa onde o veículo trabalha está fora do seu acesso." };
    }
    empresaDestino = input.empresaDestinoId;
  }
  if (input.id) {
    const visiveis = await empresasVisiveis(usuario);
    existente = await prisma.veiculo.findFirst({
      where: { id: input.id, empresaId: { in: visiveis } },
      select: { id: true, empresaId: true, placa: true, aderidoSne: true, dataAdesaoSne: true },
    });
    if (!existente) return { ok: false, error: "Veículo não encontrado no seu acesso." };
    if (input.empresaDestinoId && input.empresaDestinoId !== existente.empresaId) {
      // Trocar a marca/CNPJ do veículo vale para QUALQUER empresa ativa do
      // grupo — OS 11/11/2026, item 7 ("LM para VAPT", marcas com logins
      // diferentes). A parede de grupo continua: fora dele, recusa.
      const doGrupo = await empresasDoGrupo(await grupoDoUsuario(usuario.id));
      if (!doGrupo.includes(input.empresaDestinoId)) {
        return { ok: false, error: "Empresa de destino fora do grupo." };
      }
      empresaDestino = input.empresaDestinoId;
    }
  }

  // Sem placa (só no cadastro novo): gera o próximo SEMPLACA<nº>. Na edição
  // de um provisório, a placa chega igual e passa pela regra de "inalterada".
  const placa =
    input.semPlaca && !existente ? await proximoIdentificadorSemPlaca() : normalizarPlaca(input.placa);
  if (input.semPlaca && !existente && !(input.chassi ?? "").trim() && !(input.modelo ?? "").trim()) {
    return {
      ok: false,
      error: "Sem placa, informe pelo menos o chassi ou o modelo — é o que vai identificar o veículo até o emplacamento.",
    };
  }
  // Na edição, placa INALTERADA não passa pela validação de formato: a frota
  // importada tem placas provisórias (SEMPLACA-01) e legadas fora do padrão, e
  // travar aqui impediria o RH de completar renavam/chassi desses veículos. Só
  // valida quando a placa é nova ou foi trocada — a hora de exigir o formato.
  const placaMudou = !existente || existente.placa !== placa;
  if (placaMudou && !(input.semPlaca && !existente) && !placaValida(placa)) {
    return {
      ok: false,
      error: "Placa inválida. Use o formato ABC1234 ou ABC1D23 — ou marque \"Ainda sem placa\".",
    };
  }
  const tipo = (input.tipo ?? "").trim() || null;
  if (tipo && !ehTipoVeiculo(tipo)) return { ok: false, error: "Tipo de veículo inválido." };

  // A adesão ao SNE só vale para o desconto de 40% se for ANTERIOR à
  // notificação — por isso a data é obrigatória quando o "sim" é marcado.
  // Guardar só o booleano deixaria o sistema sem como responder "esta multa
  // pegou desconto?", que é justamente a pergunta que a adesão existe para
  // responder.
  //
  // Na EDIÇÃO, um "sim" sem data reaproveita a data já gravada: sem isso, todo
  // ajuste de modelo num veículo aderido exigiria redigitar uma data que a
  // pessoa não tem à mão — e redigitá-la errado mudaria em silêncio o que
  // decide o desconto.
  const aderidoSne = input.aderidoSne ?? false;
  const dataAdesaoSne =
    dataDoFormulario(input.dataAdesaoSne ?? null) ?? (aderidoSne ? (existente?.dataAdesaoSne ?? null) : null);
  if (aderidoSne && !dataAdesaoSne) {
    return { ok: false, error: "Informe a data da adesão ao SNE — é ela que decide o desconto." };
  }

  // Placa é única no sistema inteiro, não por empresa: o mesmo carro não pode
  // estar em dois CNPJs. Checagem explícita para a mensagem ser legível, em vez
  // de estourar erro de constraint do Postgres na cara do usuário.
  const jaExiste = await prisma.veiculo.findUnique({ where: { placa }, select: { id: true, empresaId: true } });
  if (jaExiste && jaExiste.id !== input.id) {
    return { ok: false, error: `A placa ${formatarPlaca(placa)} já está cadastrada.` };
  }

  // Proprietário (04/11/2026): CPF ou CNPJ pelos dígitos, com dígito
  // verificador conferido — documento errado aqui é o que vai para a
  // indicação de condutor e para o recibo de transferência. Nome sem documento
  // é aceito (dado em levantamento); documento sem nome, não.
  const proprietarioNome = (input.proprietarioNome ?? "").trim().slice(0, 200) || null;
  const proprietarioDocumento = (input.proprietarioDocumento ?? "").replace(/\D/g, "") || null;
  let proprietarioTipo: "PF" | "PJ" | null = null;
  if (proprietarioDocumento) {
    if (proprietarioDocumento.length === 11) {
      if (!cpfValido(proprietarioDocumento)) return { ok: false, error: "CPF do proprietário inválido." };
      proprietarioTipo = "PF";
    } else if (proprietarioDocumento.length === 14) {
      if (!cnpjValido(proprietarioDocumento)) return { ok: false, error: "CNPJ do proprietário inválido." };
      proprietarioTipo = "PJ";
    } else {
      return { ok: false, error: "Documento do proprietário deve ser um CPF (11 dígitos) ou CNPJ (14 dígitos)." };
    }
    if (!proprietarioNome) return { ok: false, error: "Informe o nome do proprietário do documento." };
  }

  // O motorista vem do CADASTRO (31/08/2026) — e só de ficha ativa que o
  // usuário alcança: id solto no payload não vira vínculo com gente de fora.
  const motoristaColaboradorId = input.motoristaColaboradorId || null;
  if (motoristaColaboradorId) {
    const visiveis = await empresasVisiveis(usuario);
    const ficha = await prisma.colaborador.findFirst({
      where: { id: motoristaColaboradorId, ativo: true, empresaId: { in: visiveis } },
      select: { id: true },
    });
    if (!ficha) {
      return { ok: false, error: "Motorista não encontrado entre os colaboradores ativos do seu acesso." };
    }
  }

  // Externo já cadastrado, também só dentro do alcance de quem edita.
  let motoristaExternoId = motoristaColaboradorId ? null : input.motoristaExternoId || null;
  if (motoristaExternoId) {
    const visiveis = await empresasVisiveis(usuario);
    const externo = await prisma.condutor.findFirst({
      where: { id: motoristaExternoId, colaboradorId: null, empresaId: { in: visiveis } },
      select: { id: true },
    });
    if (!externo) return { ok: false, error: "Motorista externo não encontrado no seu acesso." };
  }
  if (!motoristaColaboradorId && !motoristaExternoId && input.motoristaExternoNovo) {
    const criado = await criarExterno(
      empresaDestino ?? existente?.empresaId ?? input.empresaId,
      input.motoristaExternoNovo,
      await empresasVisiveis(usuario),
    );
    if (!criado.ok) return criado;
    motoristaExternoId = criado.id;
  }

  const dados = {
    // Criando, o dono é o CNPJ da tela; editando, o carro fica onde está —
    // exceto quando o usuário escolhe MOVER (empresaDestino), que é como se
    // tira da empresa provisória "A DEFINIR" da importação.
    empresaId: empresaDestino ?? existente?.empresaId ?? input.empresaId,
    placa,
    renavam: (input.renavam ?? "").replace(/\D/g, "") || null,
    chassi: (input.chassi ?? "").trim().toUpperCase() || null,
    marca: (input.marca ?? "").trim() || null,
    modelo: (input.modelo ?? "").trim() || null,
    anoFab: input.anoFab ?? null,
    anoModelo: input.anoModelo ?? null,
    ufEmplacamento: (input.ufEmplacamento ?? "").trim().toUpperCase().slice(0, 2) || null,
    // Campo que o formulário não manda NÃO é apagado (v1.233.0). Na edição,
    // `undefined` no Prisma é "não mexa" — antes, corrigir a placa zerava o
    // município, o recall e as observações em silêncio.
    municipioEmplacamento:
      input.municipioEmplacamento === undefined
        ? undefined
        : (input.municipioEmplacamento ?? "").trim() || null,
    propriedade: input.propriedade ?? "PROPRIO",
    motorizacao: input.motorizacao ?? "COMBUSTAO",
    situacao: input.situacao ?? "ATIVO",
    aderidoSne,
    dataAdesaoSne,
    recallPendente: input.recallPendente,
    hodometroAtual: input.hodometroAtual ?? null,
    // Zero e negativo viram null: valor FIPE inexistente se declara vazio, não
    // com um número que entraria na soma do relatório como se fosse real.
    valorFipe: typeof input.valorFipe === "number" && input.valorFipe > 0 ? input.valorFipe : null,
    observacoes:
      input.observacoes === undefined ? undefined : (input.observacoes ?? "").trim().slice(0, 1000) || null,
    cidadeBase: (input.cidadeBase ?? "").trim() || null,
    setor: (input.setor ?? "").trim() || null,
    // Provisório sem placa nunca nasce como emplacado.
    emplacado: input.semPlaca && !existente ? false : (input.emplacado ?? false),
    tipo,
    motoristaInformado: (input.motoristaInformado ?? "").trim() || null,
    motoristaColaboradorId,
    motoristaExternoId,
    proprietarioTipo,
    proprietarioNome,
    proprietarioDocumento,
  };

  // Mudou de empresa: o histórico inteiro vai junto, na mesma transação —
  // documentos, multas, manutenções, consumo, financeiro, alocações (OS
  // 11/11/2026, item 7). Antes só a linha do veículo mudava, e o resto ficava
  // órfão no CNPJ antigo.
  let movidos: { registros: number; anexos: number } | null = null;
  const veiculo = input.id
    ? empresaDestino
      ? await prisma.$transaction(
          async (tx) => {
            const v = await tx.veiculo.update({ where: { id: input.id! }, data: dados });
            movidos = await moverHistoricoDoVeiculo(tx, v.id, empresaDestino!);
            return v;
          },
          { timeout: 30_000 },
        )
      : await prisma.veiculo.update({ where: { id: input.id }, data: dados })
    : await prisma.veiculo.create({
        data: { ...dados, criadoPorId: usuario.id, criadoPorNome: usuario.name ?? usuario.username },
      });

  await registrarAuditoria({
    empresaId: input.empresaId,
    acao: input.id ? "ATUALIZAR" : "CRIAR",
    entidade: "Veiculo",
    entidadeId: veiculo.id,
    resumo:
      `${input.id ? "Editou" : "Cadastrou"} o veículo ${formatarPlaca(placa)}` +
      (empresaDestino && input.id ? " — MOVIDO de empresa, com o histórico" : ""),
    detalhes: empresaDestino
      ? { empresaAnterior: existente?.empresaId, empresaNova: empresaDestino, ...(movidos ?? {}) }
      : undefined,
  });
  if (empresaDestino && input.id && existente && existente.empresaId !== input.empresaId) {
    revalidatePath(caminho(existente.empresaId));
  }

  revalidatePath(caminho(input.empresaId));
  return { ok: true, id: veiculo.id };
}

/** Documento com validade do veículo — é daqui que sai metade dos alertas. */
/**
 * Cadastra/edita um documento do veículo — e, desde 27/08/2026, ANEXA o arquivo.
 *
 * Passou a receber `FormData` (era objeto tipado) porque `<input type="file">`
 * não vive em estado controlado do React: o arquivo só chega ao servidor por
 * FormData. Mesmo contrato de `criarDocumento` do dossiê do colaborador, e a
 * validação do anexo é a MESMA função (`lerAnexo`: 4 MB, PDF/JPG/PNG/WEBP/HEIC).
 *
 * Sobre onde o arquivo fica: Blob quando configurado, bytes no Postgres quando
 * não. Não é indiferença — é o que mantém a funcionalidade viva num ambiente
 * sem token (Preview) sem inchar o banco em produção, que é onde o Blob está
 * ligado. Se o Blob ESTÁ configurado e a subida falha, a action devolve erro em
 * vez de cair no Postgres: guardar 4 MB no banco por causa de uma falha de rede
 * seria a decisão errada tomada em silêncio.
 */
export async function salvarDocumentoVeiculo(
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const empresaId = String(formData.get("empresaId") ?? "");
  const veiculoId = String(formData.get("veiculoId") ?? "");
  const id = String(formData.get("id") ?? "") || null;

  const usuario = await requireFrotaEmpresa(empresaId);

  // O id vem do cliente e a tela é consolidada: o veículo pode ser de OUTRO
  // CNPJ visível — o que não pode é ser de um CNPJ fora do alcance.
  const visiveis = await empresasVisiveis(usuario);
  const veiculo = await prisma.veiculo.findFirst({
    where: { id: veiculoId, empresaId: { in: visiveis } },
    select: { id: true, placa: true, empresaId: true },
  });
  if (!veiculo) return { ok: false, error: "Veículo não encontrado no seu acesso." };

  const tipo = String(formData.get("tipo") ?? "").trim();
  if (!tipo) return { ok: false, error: "Escolha o tipo de documento." };

  // Editando: o documento tem que ser DESTE veículo. Sem isto, um id de outro
  // carro (ou de outro CNPJ) passaria pelo update — a checagem acima valida o
  // veículo, não o documento.
  const atual = id
    ? await prisma.documentoVeiculo.findFirst({
        where: { id, veiculoId: veiculo.id },
        select: { id: true, arquivoId: true, arquivo: { select: { blobUrl: true } } },
      })
    : null;
  if (id && !atual) return { ok: false, error: "Documento não encontrado neste veículo." };

  const anexoLido = await lerAnexo(formData);
  if (!anexoLido.ok) return { ok: false, error: anexoLido.error };
  const anexo = anexoLido.anexo;

  let blobUrl: string | null = null;
  if (anexo && blobConfigurado()) {
    const envio = await enviarDocumentoVeiculoParaBlob({
      empresaId: veiculo.empresaId,
      veiculoId: veiculo.id,
      nome: anexo.nome,
      mimeType: anexo.mimeType,
      bytes: anexo.bytes,
    });
    if (!envio.ok) return { ok: false, error: envio.error };
    blobUrl = envio.url;
  }

  const exercicioBruto = String(formData.get("exercicio") ?? "").trim();
  const valorBruto = String(formData.get("valor") ?? "").trim();
  const dados = {
    // Do veículo, não da URL: o documento pertence ao CNPJ do carro.
    empresaId: veiculo.empresaId,
    veiculoId: veiculo.id,
    tipo,
    exercicio: exercicioBruto ? Number(exercicioBruto) : null,
    dataEmissao: dataDoFormulario(formData.get("dataEmissao")),
    dataVencimento: dataDoFormulario(formData.get("dataVencimento")),
    valor: valorBruto ? Number(valorBruto.replace(",", ".")) : null,
    observacoes: String(formData.get("observacoes") ?? "").trim().slice(0, 500) || null,
  };

  const arquivoAntigoId = atual?.arquivoId ?? null;
  const blobAntigo = atual?.arquivo?.blobUrl ?? null;

  const documentoId = await prisma.$transaction(async (tx) => {
    // O arquivo nasce numa linha própria antes do documento (mesma transação,
    // para não sobrar arquivo órfão se a segunda escrita falhar).
    const arquivo = anexo
      ? await tx.arquivo.create({
          data: {
            empresaId: veiculo.empresaId,
            nome: anexo.nome,
            mimeType: anexo.mimeType,
            tamanhoBytes: anexo.bytes.byteLength,
            // Um OU outro, nunca os dois: com Blob ligado o banco guarda só a URL.
            blobUrl,
            conteudo: blobUrl ? null : anexo.bytes,
            criadoPorId: usuario.id,
            criadoPorNome: usuario.name ?? usuario.username,
          },
          select: { id: true },
        })
      : null;

    if (atual) {
      await tx.documentoVeiculo.update({
        where: { id: atual.id },
        // Sem anexo novo o vínculo NÃO é tocado: editar a data de vencimento
        // não pode apagar o PDF que já estava lá.
        data: arquivo ? { ...dados, arquivoId: arquivo.id } : dados,
      });
      // `arquivoId` é UNIQUE: o antigo só sai DEPOIS de o vínculo apontar para
      // o novo, na mesma transação (padrão de anexarViaAssinadaOcorrencia).
      if (arquivo && arquivoAntigoId) {
        await tx.arquivo.delete({ where: { id: arquivoAntigoId } });
      }
      return atual.id;
    }

    const criado = await tx.documentoVeiculo.create({
      data: {
        ...dados,
        arquivoId: arquivo?.id ?? null,
        criadoPorId: usuario.id,
        criadoPorNome: usuario.name ?? usuario.username,
      },
      select: { id: true },
    });
    return criado.id;
  });

  // Fora da transação, best-effort: o vínculo no banco é o que importa; blob
  // órfão só ocupa espaço.
  if (anexo && arquivoAntigoId && blobAntigo) await removerDoBlob(blobAntigo);

  await registrarAuditoria({
    empresaId: veiculo.empresaId,
    acao: id ? "ATUALIZAR" : "CRIAR",
    entidade: "DocumentoVeiculo",
    entidadeId: documentoId,
    resumo:
      `${id ? "Editou" : "Registrou"} ${rotulo(TIPOS_DOCUMENTO_VEICULO, tipo)} do veículo ` +
      `${formatarPlaca(veiculo.placa)}` +
      (anexo ? ` (anexo "${anexo.nome}"${arquivoAntigoId ? " substituiu o anterior" : ""})` : ""),
    detalhes: {
      tipo,
      arquivo: anexo?.nome ?? null,
      dataVencimento: dados.dataVencimento?.toISOString() ?? null,
    },
  });

  revalidatePath(caminho(empresaId));
  return { ok: true };
}

/**
 * Exclui um documento do veículo — e o arquivo junto.
 *
 * O FK é ON DELETE SET NULL: apagar só o documento deixaria o arquivo órfão no
 * banco (some da tela e continua guardado). Os dois saem na mesma transação, e
 * o blob logo depois.
 */
export async function excluirDocumentoVeiculo(input: {
  empresaId: string;
  id: string;
}): Promise<ActionResult> {
  const usuario = await requireFrotaEmpresa(input.empresaId);
  const visiveis = await empresasVisiveis(usuario);

  // Pelo VEÍCULO do documento, não pela empresa da URL: a tela é consolidada e
  // o documento pode ser de outro CNPJ visível.
  const documento = await prisma.documentoVeiculo.findFirst({
    where: { id: input.id, veiculo: { empresaId: { in: visiveis } } },
    select: {
      id: true,
      tipo: true,
      arquivoId: true,
      arquivo: { select: { blobUrl: true } },
      veiculo: { select: { placa: true, empresaId: true } },
    },
  });
  if (!documento) return { ok: false, error: "Documento não encontrado no seu acesso." };

  await prisma.$transaction(async (tx) => {
    await tx.documentoVeiculo.delete({ where: { id: documento.id } });
    if (documento.arquivoId) await tx.arquivo.delete({ where: { id: documento.arquivoId } });
  });

  if (documento.arquivo?.blobUrl) await removerDoBlob(documento.arquivo.blobUrl);

  await registrarAuditoria({
    empresaId: documento.veiculo.empresaId,
    acao: "EXCLUIR",
    entidade: "DocumentoVeiculo",
    entidadeId: documento.id,
    resumo:
      `Excluiu ${rotulo(TIPOS_DOCUMENTO_VEICULO, documento.tipo)} do veículo ` +
      `${formatarPlaca(documento.veiculo.placa)}${documento.arquivoId ? " (arquivo removido junto)" : ""}`,
  });

  revalidatePath(caminho(input.empresaId));
  return { ok: true };
}

/**
 * Marca o licenciamento de UM exercício como EM DIA — o clique da tela de
 * Emplacamento (pedido da Direção em 31/08/2026: "ter como a gestão dizer que
 * está tudo em dia").
 *
 * O que se grava é um DocumentoVeiculo tipo LICENCIAMENTO com o exercício —
 * a MESMA linha que a aba de documentos do veículo mostra e que o alerta de
 * vencimento lê. Não é um flag paralelo de propósito: duas fontes de "está em
 * dia" é como o sistema acaba com telas que discordam entre si. O vencimento
 * gravado é a data limite derivada da placa (lib/processos/licenciamento.ts);
 * sem calendário derivável, grava sem vencimento — o pagamento aconteceu do
 * mesmo jeito.
 */
export async function marcarLicenciamentoEmDia(input: {
  empresaId: string;
  veiculoId: string;
  exercicio: number;
}): Promise<ActionResult> {
  const usuario = await requireFrotaEmpresa(input.empresaId);

  if (!Number.isInteger(input.exercicio) || input.exercicio < 2020 || input.exercicio > 2100) {
    return { ok: false, error: "Exercício inválido." };
  }

  // Tela consolidada: o veículo pode ser de outro CNPJ visível — nunca de um
  // fora do alcance (mesma regra de salvarDocumentoVeiculo).
  const visiveis = await empresasVisiveis(usuario);
  const veiculo = await prisma.veiculo.findFirst({
    where: { id: input.veiculoId, empresaId: { in: visiveis } },
    select: { id: true, placa: true, empresaId: true, emplacado: true, ufEmplacamento: true },
  });
  if (!veiculo) return { ok: false, error: "Veículo não encontrado no seu acesso." };
  if (!veiculo.emplacado) {
    return {
      ok: false,
      error:
        "Este veículo está marcado como NÃO emplacado — emplaque (e registre no cadastro) antes de falar em licenciamento em dia.",
    };
  }

  const jaRegistrado = await prisma.documentoVeiculo.findFirst({
    where: { veiculoId: veiculo.id, tipo: "LICENCIAMENTO", exercicio: input.exercicio },
    select: { id: true },
  });
  if (jaRegistrado) {
    return { ok: false, error: `O licenciamento ${input.exercicio} deste veículo já está em dia.` };
  }

  const retrato = retratoLicenciamento(
    { ...veiculo, registradoNoExercicio: false },
    input.exercicio,
    hojeUTC(),
  );

  const criado = await prisma.documentoVeiculo.create({
    data: {
      // Do veículo, não da URL: o documento pertence ao CNPJ do carro.
      empresaId: veiculo.empresaId,
      veiculoId: veiculo.id,
      tipo: "LICENCIAMENTO",
      exercicio: input.exercicio,
      dataVencimento: retrato.dataLimite,
      observacoes: "Marcado como em dia pela tela de Emplacamento.",
      criadoPorId: usuario.id,
      criadoPorNome: usuario.name ?? usuario.username,
    },
    select: { id: true },
  });

  await registrarAuditoria({
    empresaId: veiculo.empresaId,
    acao: "CRIAR",
    entidade: "DocumentoVeiculo",
    entidadeId: criado.id,
    resumo:
      `Marcou o licenciamento ${input.exercicio} do veículo ` +
      `${formatarPlaca(veiculo.placa)} como em dia (tela de Emplacamento)`,
    detalhes: {
      exercicio: input.exercicio,
      dataLimite: retrato.dataLimite?.toISOString() ?? null,
      finalDaPlaca: retrato.final,
      uf: retrato.ufEfetiva + (retrato.ufAssumida ? " (assumida)" : ""),
    },
  });

  revalidatePath(caminho(input.empresaId));
  return { ok: true };
}

/**
 * Desfaz um "em dia" marcado por engano — SÓ quando o registro veio da tela de
 * Emplacamento e ainda não tem arquivo anexado. Um LICENCIAMENTO com o PDF do
 * CRLV anexado se exclui pela aba de documentos do veículo, olhando para ele —
 * não por um desfazer genérico que apagaria a prova junto.
 */
export async function desfazerLicenciamentoEmDia(input: {
  empresaId: string;
  veiculoId: string;
  exercicio: number;
}): Promise<ActionResult> {
  const usuario = await requireFrotaEmpresa(input.empresaId);
  const visiveis = await empresasVisiveis(usuario);

  const documento = await prisma.documentoVeiculo.findFirst({
    where: {
      veiculoId: input.veiculoId,
      tipo: "LICENCIAMENTO",
      exercicio: input.exercicio,
      veiculo: { empresaId: { in: visiveis } },
    },
    select: { id: true, arquivoId: true, veiculo: { select: { placa: true, empresaId: true } } },
  });
  if (!documento) return { ok: false, error: "Registro de licenciamento não encontrado no seu acesso." };
  if (documento.arquivoId) {
    return {
      ok: false,
      error:
        "Este licenciamento tem arquivo anexado — para removê-lo, use a aba de documentos do veículo, onde dá para ver o que será apagado.",
    };
  }

  await prisma.documentoVeiculo.delete({ where: { id: documento.id } });

  await registrarAuditoria({
    empresaId: documento.veiculo.empresaId,
    acao: "EXCLUIR",
    entidade: "DocumentoVeiculo",
    entidadeId: documento.id,
    resumo:
      `Desfez o "em dia" do licenciamento ${input.exercicio} do veículo ` +
      `${formatarPlaca(documento.veiculo.placa)} (tela de Emplacamento)`,
  });

  revalidatePath(caminho(input.empresaId));
  return { ok: true };
}

/**
 * Apaga um veículo do cadastro. Pedido do RH em 27/08/2026: a importação da
 * frota da L&M deixou placas repetidas, e não havia como tirar do sistema um
 * cadastro feito por engano — só dava para mudar a situação para BAIXADO, o
 * que não é a mesma coisa (o carro continua na lista, e a placa repetida
 * continua ocupando o `@unique`).
 *
 * O QUE CAI JUNTO. As seis tabelas filhas do veículo — alocações, infrações,
 * documentos, transferências, consumos e manutenções — têm `onDelete: Cascade`.
 * Apagar o veículo apaga TUDO isso, inclusive o histórico de quem dirigia no
 * dia de cada multa, que é a prova que sustenta a indicação de condutor.
 *
 * A PRIMEIRA VERSÃO exigia a placa redigitada quando havia histórico. O CEO
 * decidiu em 27/08/2026 que basta o "tem certeza?" da tela em todos os casos —
 * a exclusão é operação de quem já pode editar a frota, e o atrito extra não
 * pagava. A decisão está registrada aqui para a próxima pessoa não "consertar"
 * de volta achando que foi esquecimento.
 *
 * O que ficou: o diálogo LISTA o que será apagado antes do clique, e a
 * auditoria guarda a contagem. Informar continua; travar não.
 */
export async function excluirVeiculo(input: {
  empresaId: string;
  id: string;
}): Promise<ActionResult> {
  const usuario = await requireFrotaEmpresa(input.empresaId);
  const visiveis = await empresasVisiveis(usuario);

  // Pelo alcance do usuário, não pela empresa da URL: a tela é consolidada e a
  // linha clicada pode ser de outro CNPJ visível. O `empresaId` da auditoria
  // sai do PRÓPRIO veículo, nunca do caminho.
  const veiculo = await prisma.veiculo.findFirst({
    where: { id: input.id, empresaId: { in: visiveis } },
    select: {
      id: true,
      placa: true,
      marca: true,
      modelo: true,
      empresaId: true,
      _count: {
        select: {
          alocacoes: true,
          infracoes: true,
          documentos: true,
          transferencias: true,
          consumos: true,
          manutencoes: true,
        },
      },
      // O Cascade apaga o DocumentoVeiculo, mas o Arquivo fica: a relação é
      // `SetNull` do lado do arquivo. Sem esta coleta, cada exclusão deixaria
      // linha órfã em Arquivo e o PDF pago no Blob para sempre.
      documentos: { select: { arquivoId: true, arquivo: { select: { blobUrl: true } } } },
    },
  });
  if (!veiculo) return { ok: false, error: "Veículo não encontrado no seu acesso." };

  const c = veiculo._count;
  const vinculos = [
    { n: c.infracoes, um: "infração", varios: "infrações" },
    { n: c.alocacoes, um: "entrega a condutor", varios: "entregas a condutor" },
    { n: c.documentos, um: "documento", varios: "documentos" },
    { n: c.manutencoes, um: "manutenção", varios: "manutenções" },
    { n: c.consumos, um: "abastecimento", varios: "abastecimentos" },
    { n: c.transferencias, um: "transferência", varios: "transferências" },
  ].filter((v) => v.n > 0);
  const total = vinculos.reduce((s, v) => s + v.n, 0);
  const listaDeVinculos = vinculos.map((v) => `${v.n} ${v.n === 1 ? v.um : v.varios}`).join(", ");

  const arquivoIds = veiculo.documentos.map((d) => d.arquivoId).filter((id): id is string => !!id);
  const blobs = veiculo.documentos.map((d) => d.arquivo?.blobUrl).filter((u): u is string => !!u);

  await prisma.$transaction(async (tx) => {
    // O delete do veículo leva as seis filhas por Cascade; os Arquivos saem
    // depois, já sem ninguém apontando para eles.
    await tx.veiculo.delete({ where: { id: veiculo.id } });
    if (arquivoIds.length > 0) await tx.arquivo.deleteMany({ where: { id: { in: arquivoIds } } });
  });

  // Fora da transação, como na exclusão de documento: falha de rede no Blob não
  // pode desfazer uma exclusão que o banco já confirmou.
  for (const url of blobs) await removerDoBlob(url);

  await registrarAuditoria({
    empresaId: veiculo.empresaId,
    acao: "EXCLUIR",
    entidade: "Veiculo",
    entidadeId: veiculo.id,
    resumo:
      `Excluiu o veículo ${formatarPlaca(veiculo.placa)}` +
      `${veiculo.marca || veiculo.modelo ? ` (${[veiculo.marca, veiculo.modelo].filter(Boolean).join(" ")})` : ""}` +
      `${total > 0 ? ` e o histórico junto: ${listaDeVinculos}` : " — cadastro sem histórico"}`,
    detalhes: {
      placa: veiculo.placa,
      empresaId: veiculo.empresaId,
      apagadosEmCascata: { ...c },
      arquivosRemovidos: arquivoIds.length,
    },
  });

  revalidatePath(caminho(input.empresaId));
  return { ok: true };
}

type DadosExterno = {
  nome: string;
  cpf?: string | null;
  telefone?: string | null;
  empresa?: string | null;
};

/** Valida o que se sabe do motorista externo. Só o nome é obrigatório. */
function lerExterno(d: DadosExterno):
  | { ok: true; dados: { nomeExterno: string; cpfExterno: string | null; telefoneExterno: string | null; empresaExterna: string | null } }
  | { ok: false; error: string } {
  const nome = (d.nome ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
  if (nome.length < 3) return { ok: false, error: "Informe o nome do motorista externo." };
  const cpf = (d.cpf ?? "").replace(/\D/g, "") || null;
  if (cpf && !cpfValido(cpf)) return { ok: false, error: "CPF do motorista externo inválido." };
  return {
    ok: true,
    dados: {
      nomeExterno: nome,
      cpfExterno: cpf,
      telefoneExterno: (d.telefone ?? "").trim().slice(0, 30) || null,
      empresaExterna: (d.empresa ?? "").trim().slice(0, 120) || null,
    },
  };
}

/**
 * Cria o condutor externo — ou reaproveita o que já tem o mesmo CPF: a mesma
 * pessoa dirigindo dois carros não pode virar dois motoristas, senão a multa de
 * um não soma no outro.
 */
async function criarExterno(
  empresaId: string,
  d: DadosExterno,
  visiveis: string[],
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const lido = lerExterno(d);
  if (!lido.ok) return lido;
  if (lido.dados.cpfExterno) {
    const daCasa = await prisma.colaborador.findFirst({
      where: { cpf: lido.dados.cpfExterno, ativo: true, empresaId: { in: visiveis } },
      select: { nome: true },
    });
    if (daCasa) {
      return { ok: false, error: `Este CPF é de ${daCasa.nome}, colaborador ativo — escolha pelo cadastro.` };
    }
    const mesmo = await prisma.condutor.findFirst({
      where: { colaboradorId: null, cpfExterno: lido.dados.cpfExterno, empresaId: { in: visiveis } },
      select: { id: true },
    });
    if (mesmo) {
      await prisma.condutor.update({ where: { id: mesmo.id }, data: { ...lido.dados, ativo: true } });
      return { ok: true, id: mesmo.id };
    }
  }
  const novo = await prisma.condutor.create({
    data: { empresaId, ...lido.dados, condutorExterno: true },
  });
  await registrarAuditoria({
    empresaId,
    acao: "CRIAR",
    entidade: "Condutor",
    entidadeId: novo.id,
    resumo: `Cadastrou o motorista externo ${lido.dados.nomeExterno}`,
  });
  return { ok: true, id: novo.id };
}

/**
 * Transforma um colaborador em condutor — ou edita os dados de habilitação.
 *
 * A validade da CNH é LIDA do documento, nunca calculada. A regra de anos mudou
 * por faixa etária, e uma projeção erraria a data do alerta — o que é pior que
 * não alertar, porque dá a sensação de estar coberto.
 */
export async function salvarCondutor(input: {
  id?: string | null;
  empresaId: string;
  /** Vazio = motorista externo; então `externo` é obrigatório. */
  colaboradorId?: string | null;
  externo?: (DadosExterno & { ativo?: boolean }) | null;
  cnhNumero?: string | null;
  cnhCategoria?: string | null;
  cnhUf?: string | null;
  cnhValidade?: string | null;
  possuiEAR?: boolean;
  toxicologicoUltimaData?: string | null;
  toxicologicoValidade?: string | null;
  cursoReciclagemUltimaData?: string | null;
  statusHabilitacao?: string | null;
  condutorExterno?: boolean;
}): Promise<ActionResult> {
  const usuario = await requireFrotaEmpresa(input.empresaId);

  const visiveis = await empresasVisiveis(usuario);
  if (!input.colaboradorId) return salvarCondutorExterno(input, visiveis);

  const colaborador = await prisma.colaborador.findFirst({
    where: { id: input.colaboradorId, empresaId: { in: visiveis } },
    select: { id: true, nome: true, empresaId: true },
  });
  if (!colaborador) return { ok: false, error: "Colaborador não encontrado no seu acesso." };

  const dados = {
    // Do colaborador, não da URL: numa tela consolidada, registrar o motorista
    // da empresa B estando na URL da empresa A não pode movê-lo de CNPJ — as
    // multas dele são indicadas pela empresa DELE.
    empresaId: colaborador.empresaId,
    colaboradorId: colaborador.id,
    cnhNumero: (input.cnhNumero ?? "").replace(/\D/g, "") || null,
    cnhCategoria: (input.cnhCategoria ?? "").trim().toUpperCase() || null,
    cnhUf: (input.cnhUf ?? "").trim().toUpperCase().slice(0, 2) || null,
    cnhValidade: dataDoFormulario(input.cnhValidade ?? null),
    possuiEAR: input.possuiEAR ?? false,
    toxicologicoUltimaData: dataDoFormulario(input.toxicologicoUltimaData ?? null),
    toxicologicoValidade: dataDoFormulario(input.toxicologicoValidade ?? null),
    cursoReciclagemUltimaData: dataDoFormulario(input.cursoReciclagemUltimaData ?? null),
    statusHabilitacao: input.statusHabilitacao ?? "APTO",
    condutorExterno: input.condutorExterno ?? false,
  };

  // upsert pelo colaborador: o vínculo é 1:1, e tentar criar duas vezes o mesmo
  // condutor é o caminho natural de quem abre a tela por dois lugares.
  //
  // No UPDATE, campo `undefined` no input NÃO sobrescreve: `undefined` em data
  // do Prisma significa "não mexa". Sem isto, a primeira versão apagava a
  // validade da CNH de quem só corrigia a categoria — e, na sincronização
  // seguinte, a pendência de CNH vencendo era "resolvida" sozinha, sem ninguém
  // ter renovado nada. O CREATE continua com o objeto completo: criar sem os
  // campos é criar com eles vazios mesmo.
  const semApagar = {
    ...dados,
    cnhNumero: input.cnhNumero === undefined ? undefined : dados.cnhNumero,
    cnhCategoria: input.cnhCategoria === undefined ? undefined : dados.cnhCategoria,
    cnhUf: input.cnhUf === undefined ? undefined : dados.cnhUf,
    cnhValidade: input.cnhValidade === undefined ? undefined : dados.cnhValidade,
    toxicologicoUltimaData:
      input.toxicologicoUltimaData === undefined ? undefined : dados.toxicologicoUltimaData,
    toxicologicoValidade:
      input.toxicologicoValidade === undefined ? undefined : dados.toxicologicoValidade,
    cursoReciclagemUltimaData:
      input.cursoReciclagemUltimaData === undefined ? undefined : dados.cursoReciclagemUltimaData,
  };
  await prisma.condutor.upsert({
    where: { colaboradorId: colaborador.id },
    create: dados,
    update: semApagar,
  });

  await registrarAuditoria({
    empresaId: colaborador.empresaId,
    acao: input.id ? "ATUALIZAR" : "CRIAR",
    entidade: "Condutor",
    entidadeId: colaborador.id,
    resumo: `${input.id ? "Editou" : "Cadastrou"} os dados de condutor de ${colaborador.nome}`,
  });

  revalidatePath(caminho(input.empresaId));
  return { ok: true };
}

/** A metade externa de `salvarCondutor`: sem ficha, o dono do registro é ele mesmo. */
async function salvarCondutorExterno(
  input: Parameters<typeof salvarCondutor>[0],
  visiveis: string[],
): Promise<ActionResult> {
  if (!input.externo) return { ok: false, error: "Escolha o colaborador ou informe o motorista externo." };

  let id = input.id || null;
  if (id) {
    const alvo = await prisma.condutor.findFirst({
      where: { id, colaboradorId: null, empresaId: { in: visiveis } },
      select: { id: true },
    });
    if (!alvo) return { ok: false, error: "Motorista externo não encontrado no seu acesso." };
    const lido = lerExterno(input.externo);
    if (!lido.ok) return lido;
    if (lido.dados.cpfExterno) {
      const outro = await prisma.condutor.findFirst({
        where: { colaboradorId: null, cpfExterno: lido.dados.cpfExterno, id: { not: id }, empresaId: { in: visiveis } },
        select: { nomeExterno: true },
      });
      if (outro) return { ok: false, error: `Este CPF já está no motorista externo ${outro.nomeExterno}.` };
    }
    await prisma.condutor.update({
      where: { id },
      data: { ...lido.dados, ativo: input.externo.ativo ?? true },
    });
  } else {
    const criado = await criarExterno(input.empresaId, input.externo, visiveis);
    if (!criado.ok) return criado;
    id = criado.id;
  }

  // Mesma regra do condutor da casa: `undefined` não mexe.
  const texto = (v: string | null | undefined) => (v === undefined ? undefined : (v ?? "").trim().toUpperCase() || null);
  const data = (v: string | null | undefined) => (v === undefined ? undefined : dataDoFormulario(v));
  const condutor = await prisma.condutor.update({
    where: { id },
    data: {
      cnhNumero: input.cnhNumero === undefined ? undefined : (input.cnhNumero ?? "").replace(/\D/g, "") || null,
      cnhCategoria: texto(input.cnhCategoria),
      cnhUf: input.cnhUf === undefined ? undefined : (input.cnhUf ?? "").trim().toUpperCase().slice(0, 2) || null,
      cnhValidade: data(input.cnhValidade),
      possuiEAR: input.possuiEAR ?? false,
      toxicologicoUltimaData: data(input.toxicologicoUltimaData),
      toxicologicoValidade: data(input.toxicologicoValidade),
      cursoReciclagemUltimaData: data(input.cursoReciclagemUltimaData),
      statusHabilitacao: input.statusHabilitacao ?? "APTO",
    },
    select: { empresaId: true, nomeExterno: true },
  });

  await registrarAuditoria({
    empresaId: condutor.empresaId,
    acao: "ATUALIZAR",
    entidade: "Condutor",
    entidadeId: id,
    resumo: `Salvou os dados do motorista externo ${condutor.nomeExterno}`,
  });
  revalidatePath(caminho(input.empresaId));
  return { ok: true };
}

/**
 * Registra um abastecimento ou recarga.
 *
 * Um registro por EVENTO — é do evento que saem as contas (km/l entre dois
 * hodômetros, R$/km, consumo por condutor). O condutor entra por padrão como
 * quem está com o veículo agora (alocação aberta), editável na tela.
 */
export async function registrarConsumo(input: {
  empresaId: string;
  veiculoId: string;
  data: string;
  tipo: string;
  combustivel?: string | null;
  quantidade: number;
  valorTotal: number;
  hodometro?: number | null;
  condutorId?: string | null;
  posto?: string | null;
}): Promise<ActionResult> {
  const usuario = await requireFrotaEmpresa(input.empresaId);

  const visiveis = await empresasVisiveis(usuario);
  const veiculo = await prisma.veiculo.findFirst({
    where: { id: input.veiculoId, empresaId: { in: visiveis } },
    select: { id: true, placa: true, empresaId: true },
  });
  if (!veiculo) return { ok: false, error: "Veículo não encontrado no seu acesso." };

  const data = dataDoFormulario(input.data);
  if (!data) return { ok: false, error: "Informe a data." };
  if (!(input.quantidade > 0)) return { ok: false, error: "Informe a quantidade (litros ou kWh)." };
  if (!(input.valorTotal > 0)) return { ok: false, error: "Informe o valor pago." };

  // Sem condutor informado, assume quem está com o veículo — é o caso normal,
  // e é o vínculo que permite comparar motoristas depois.
  let condutorId = input.condutorId ?? null;
  if (!condutorId) {
    const alocacao = await prisma.alocacaoVeiculo.findFirst({
      where: { veiculoId: veiculo.id, dataFim: null },
      select: { condutorId: true },
    });
    condutorId = alocacao?.condutorId ?? null;
  } else {
    const condutor = await prisma.condutor.findFirst({
      where: { id: condutorId, empresaId: { in: visiveis } },
      select: { id: true },
    });
    if (!condutor) return { ok: false, error: "Condutor não encontrado no seu acesso." };
  }

  await prisma.consumoVeiculo.create({
    data: {
      empresaId: veiculo.empresaId,
      veiculoId: veiculo.id,
      condutorId,
      data,
      tipo: input.tipo === "ENERGIA" ? "ENERGIA" : "COMBUSTIVEL",
      combustivel: input.combustivel ?? null,
      quantidade: input.quantidade,
      valorTotal: input.valorTotal,
      hodometro: input.hodometro ?? null,
      posto: (input.posto ?? "").trim() || null,
      criadoPorId: usuario.id,
      criadoPorNome: usuario.name ?? usuario.username,
    },
  });

  // O hodômetro do abastecimento é a leitura mais fresca que o sistema recebe
  // do carro — atualiza o cadastro de carona, sem tela própria para isso.
  if (input.hodometro) {
    await prisma.veiculo.updateMany({
      where: { id: veiculo.id, OR: [{ hodometroAtual: null }, { hodometroAtual: { lt: input.hodometro } }] },
      data: { hodometroAtual: input.hodometro },
    });
  }

  await registrarAuditoria({
    empresaId: veiculo.empresaId,
    acao: "CRIAR",
    entidade: "ConsumoVeiculo",
    resumo: `Registrou ${input.tipo === "ENERGIA" ? "recarga" : "abastecimento"} do veículo ${formatarPlaca(veiculo.placa)}`,
  });

  revalidatePath(caminho(input.empresaId));
  return { ok: true };
}

/** Registra uma manutenção — e, se houver próxima revisão, ela vira pendência. */
export async function registrarManutencao(input: {
  empresaId: string;
  veiculoId: string;
  tipo: string;
  descricao: string;
  data: string;
  valor?: number | null;
  hodometro?: number | null;
  fornecedor?: string | null;
  proximaRevisaoData?: string | null;
  proximaRevisaoKm?: number | null;
}): Promise<ActionResult> {
  const usuario = await requireFrotaEmpresa(input.empresaId);

  const visiveis = await empresasVisiveis(usuario);
  const veiculo = await prisma.veiculo.findFirst({
    where: { id: input.veiculoId, empresaId: { in: visiveis } },
    select: { id: true, placa: true, empresaId: true },
  });
  if (!veiculo) return { ok: false, error: "Veículo não encontrado no seu acesso." };

  const data = dataDoFormulario(input.data);
  if (!data) return { ok: false, error: "Informe a data." };
  const descricao = (input.descricao ?? "").trim();
  if (!descricao) return { ok: false, error: "Descreva o que foi feito." };

  await prisma.manutencaoVeiculo.create({
    data: {
      empresaId: veiculo.empresaId,
      veiculoId: veiculo.id,
      tipo: input.tipo || "OUTRA",
      descricao: descricao.slice(0, 500),
      data,
      valor: input.valor ?? null,
      hodometro: input.hodometro ?? null,
      fornecedor: (input.fornecedor ?? "").trim() || null,
      proximaRevisaoData: dataDoFormulario(input.proximaRevisaoData ?? null),
      proximaRevisaoKm: input.proximaRevisaoKm ?? null,
      criadoPorId: usuario.id,
      criadoPorNome: usuario.name ?? usuario.username,
    },
  });

  if (input.hodometro) {
    await prisma.veiculo.updateMany({
      where: { id: veiculo.id, OR: [{ hodometroAtual: null }, { hodometroAtual: { lt: input.hodometro } }] },
      data: { hodometroAtual: input.hodometro },
    });
  }

  await registrarAuditoria({
    empresaId: veiculo.empresaId,
    acao: "CRIAR",
    entidade: "ManutencaoVeiculo",
    resumo: `Registrou manutenção (${input.tipo}) do veículo ${formatarPlaca(veiculo.placa)}`,
  });

  revalidatePath(caminho(input.empresaId));
  return { ok: true };
}

/**
 * Importa condutores EM LOTE a partir do cadastro de colaboradores.
 *
 * O RH já guarda a CNH como documento do colaborador (tipos CNH e
 * CNH_CATEGORIA, com validade) — pedido do CEO em 23/08/2026: os motoristas
 * saem do cadastro que existe, não de um cadastro um a um. Esta action pega
 * todo colaborador ativo do escopo que TEM documento de CNH e ainda NÃO é
 * condutor, e cria o condutor puxando a validade do documento mais recente.
 *
 * O que ela NÃO inventa: categoria só entra se a descrição do documento for
 * exatamente uma categoria reconhecível ("AB", "D"...) — texto livre não vira
 * dado de habilitação por palpite. EAR nunca é presumido: marcar EAR muda o
 * limite de pontos e a exigência de toxicológico, e isso é afirmação que só o
 * RH pode fazer olhando a CNH. O que faltar se completa na tela, editando.
 */
export async function importarCondutoresDoCadastro(input: {
  empresaId: string;
}): Promise<ActionResult & { criados?: number; comValidade?: number }> {
  const usuario = await requireFrotaEmpresa(input.empresaId);
  const visiveis = await empresasVisiveis(usuario);

  // Colaboradores ativos, com documento de CNH, ainda sem condutor.
  const candidatos = await prisma.colaborador.findMany({
    where: {
      empresaId: { in: visiveis },
      ativo: true,
      condutor: null,
      documentos: { some: { tipo: { in: ["CNH", "CNH_CATEGORIA"] } } },
    },
    select: {
      id: true,
      empresaId: true,
      documentos: {
        where: { tipo: { in: ["CNH", "CNH_CATEGORIA"] } },
        orderBy: { createdAt: "desc" },
        select: { validoAte: true, descricao: true },
      },
    },
  });
  if (candidatos.length === 0) {
    return { ok: false, error: "Ninguém para importar: todo colaborador com CNH no cadastro já é condutor." };
  }

  const CATEGORIA = /^(A|B|C|D|E|AB|AC|AD|AE)$/;
  let comValidade = 0;
  const dados = candidatos.map((c) => {
    // O documento mais recente que tenha validade preenchida; a descrição só
    // vira categoria quando é inequivocamente uma.
    const comData = c.documentos.find((d) => d.validoAte);
    const descricao = (c.documentos[0]?.descricao ?? "").trim().toUpperCase();
    if (comData?.validoAte) comValidade++;
    return {
      empresaId: c.empresaId,
      colaboradorId: c.id,
      cnhValidade: comData?.validoAte ?? null,
      cnhCategoria: CATEGORIA.test(descricao) ? descricao : null,
    };
  });

  await prisma.condutor.createMany({ data: dados, skipDuplicates: true });

  await registrarAuditoria({
    empresaId: input.empresaId,
    acao: "CRIAR",
    entidade: "Condutor",
    resumo: `Importou ${dados.length} condutor(es) do cadastro de colaboradores (${comValidade} com validade de CNH)`,
  });

  revalidatePath(caminho(input.empresaId));
  return { ok: true, criados: dados.length, comValidade };
}

/**
 * Entrega o veículo a alguém — e é este registro que, meses depois, responde
 * "quem estava com a placa no dia da infração?".
 *
 * Encerra automaticamente a alocação aberta anterior do MESMO veículo: dois
 * condutores em posse ao mesmo tempo tornaria a resposta ambígua justamente no
 * momento em que ela precisa ser inequívoca — a indicação de condutor é feita
 * sob responsabilidade da empresa.
 */
export async function abrirAlocacao(input: {
  empresaId: string;
  veiculoId: string;
  condutorId: string;
  dataInicio: string;
  tipo?: string | null;
  kmEntrega?: number | null;
  observacoes?: string | null;
}): Promise<ActionResult> {
  const usuario = await requireFrotaEmpresa(input.empresaId);

  const visiveis = await empresasVisiveis(usuario);
  const [veiculo, condutor] = await Promise.all([
    prisma.veiculo.findFirst({
      where: { id: input.veiculoId, empresaId: { in: visiveis } },
      select: { id: true, placa: true, empresaId: true },
    }),
    // O condutor pode ser de OUTRO CNPJ do grupo — neste grupo é o normal, não
    // a exceção. O que importa é os dois estarem no alcance de quem registra.
    prisma.condutor.findFirst({
      where: { id: input.condutorId, empresaId: { in: visiveis } },
      select: { id: true, ...SELECT_NOME_CONDUTOR },
    }),
  ]);
  if (!veiculo) return { ok: false, error: "Veículo não encontrado no seu acesso." };
  if (!condutor) return { ok: false, error: "Condutor não encontrado no seu acesso." };

  const dataInicio = dataDoFormulario(input.dataInicio);
  if (!dataInicio) return { ok: false, error: "Informe a data de entrega." };

  await prisma.$transaction([
    prisma.alocacaoVeiculo.updateMany({
      where: { veiculoId: veiculo.id, dataFim: null },
      data: { dataFim: dataInicio },
    }),
    prisma.alocacaoVeiculo.create({
      data: {
        // Do veículo: a posse pertence ao CNPJ do carro, que é quem recebe a
        // multa e precisa responder "quem dirigia".
        empresaId: veiculo.empresaId,
        veiculoId: veiculo.id,
        condutorId: condutor.id,
        dataInicio,
        tipo: input.tipo ?? "PERMANENTE",
        kmEntrega: input.kmEntrega ?? null,
        observacoes: (input.observacoes ?? "").trim().slice(0, 500) || null,
        criadoPorId: usuario.id,
        criadoPorNome: usuario.name ?? usuario.username,
      },
    }),
  ]);

  await registrarAuditoria({
    empresaId: veiculo.empresaId,
    acao: "VINCULAR",
    entidade: "AlocacaoVeiculo",
    entidadeId: veiculo.id,
    resumo: `Entregou o veículo ${formatarPlaca(veiculo.placa)} a ${nomeDoCondutor(condutor)}`,
  });

  revalidatePath(caminho(input.empresaId));
  return { ok: true };
}

export async function encerrarAlocacao(input: {
  empresaId: string;
  alocacaoId: string;
  dataFim: string;
  kmDevolucao?: number | null;
}): Promise<ActionResult> {
  const usuario = await requireFrotaEmpresa(input.empresaId);

  const visiveis = await empresasVisiveis(usuario);
  const alocacao = await prisma.alocacaoVeiculo.findFirst({
    where: { id: input.alocacaoId, empresaId: { in: visiveis } },
    select: { id: true, dataInicio: true, empresaId: true, veiculo: { select: { placa: true } } },
  });
  if (!alocacao) return { ok: false, error: "Registro não encontrado no seu acesso." };

  const dataFim = dataDoFormulario(input.dataFim);
  if (!dataFim) return { ok: false, error: "Informe a data de devolução." };
  // Devolver antes de entregar deixaria um período negativo — e a consulta de
  // "quem dirigia no dia X" passaria a não achar ninguém, ou a achar dois.
  if (dataFim < alocacao.dataInicio) {
    return { ok: false, error: "A devolução não pode ser anterior à entrega." };
  }

  await prisma.alocacaoVeiculo.update({
    where: { id: alocacao.id },
    data: { dataFim, kmDevolucao: input.kmDevolucao ?? null },
  });

  await registrarAuditoria({
    empresaId: alocacao.empresaId,
    acao: "DESVINCULAR",
    entidade: "AlocacaoVeiculo",
    entidadeId: alocacao.id,
    resumo: `Recebeu de volta o veículo ${formatarPlaca(alocacao.veiculo.placa)}`,
  });

  revalidatePath(caminho(input.empresaId));
  return { ok: true };
}

/**
 * Registra a multa e calcula, de uma vez, todos os relógios que ela dispara.
 *
 * Os prazos são gravados como COLUNA e não recalculados na leitura. O motivo
 * aparece meses depois: a data que vale no SNE é a inclusão + 30 dias (CTB,
 * art. 282-A, §2º), e essa regra já mudou. Gravando, um alerta antigo continua
 * explicando por que disparou quando disparou.
 */
export async function registrarInfracao(input: {
  id?: string | null;
  empresaId: string;
  veiculoId: string;
  numeroAIT: string;
  orgaoAutuador?: string | null;
  dataHoraInfracao: string;
  local?: string | null;
  codigoInfracao?: string | null;
  descricao?: string | null;
  natureza?: string | null;
  geraPontos?: boolean;
  valorOriginal?: number | null;
  dataExpedicaoNA?: string | null;
  recebidaViaSne?: boolean;
  prazoDefesaAutuacao?: string | null;
}): Promise<ActionResult & { id?: string }> {
  const usuario = await requireFrotaEmpresa(input.empresaId);

  const visiveis = await empresasVisiveis(usuario);
  const veiculo = await prisma.veiculo.findFirst({
    where: { id: input.veiculoId, empresaId: { in: visiveis } },
    select: { id: true, placa: true, empresaId: true, aderidoSne: true, dataAdesaoSne: true },
  });
  if (!veiculo) return { ok: false, error: "Veículo não encontrado no seu acesso." };

  // Edição: a infração-alvo também tem que estar no acesso do usuário. Sem
  // isto, o `update({ where: { id } })` (id puro, logo abaixo) reatribuiria uma
  // multa de OUTRO CNPJ para este veículo — a multa some da frota de origem e
  // do prazo de indicação de condutor, sem rastro na trilha de lá. Achado ALTA
  // do pentest de 27/08/2026 (escopo multi-empresa, mesma classe da v1.105.0).
  if (input.id) {
    const alvo = await prisma.infracao.findFirst({
      where: { id: input.id, empresaId: { in: visiveis } },
      select: { id: true },
    });
    if (!alvo) return { ok: false, error: "Infração não encontrada no seu acesso." };
  }

  const numeroAIT = (input.numeroAIT ?? "").trim().toUpperCase();
  if (!numeroAIT) return { ok: false, error: "Informe o número do auto de infração (AIT)." };

  // Horário de BRASÍLIA, não do servidor: `new Date("2026-08-23T14:30")` na
  // Vercel leria 14:30 UTC e a tela mostraria 11:30 — e é esta hora que decide
  // QUEM estava com o veículo na consulta de indicação.
  const dataHoraInfracao = dataHoraDoFormularioBrasilia(input.dataHoraInfracao);
  if (!dataHoraInfracao) {
    return { ok: false, error: "Informe a data e a hora da infração." };
  }

  const duplicada = await prisma.infracao.findFirst({
    where: { numeroAIT, empresaId: veiculo.empresaId, ...(input.id ? { NOT: { id: input.id } } : {}) },
    select: { id: true },
  });
  if (duplicada) return { ok: false, error: `O AIT ${numeroAIT} já está registrado.` };

  const dataExpedicaoNA = dataDoFormulario(input.dataExpedicaoNA ?? null);
  // A ficção do SNE só se aplica se o veículo estava aderido — e o desconto de
  // 40% depende de a adesão ser anterior a esta notificação.
  const viaSne = (input.recebidaViaSne ?? false) && veiculo.aderidoSne;
  const notificacao = dataExpedicaoNA ? notificacaoFicta(dataExpedicaoNA, viaSne) : null;

  // Pontos NÃO derivam da natureza sozinhos: sete dispositivos do CTB são
  // infração sem pontuação (art. 259, §4º, II). Por isso `geraPontos` é uma
  // escolha de quem lança, lida do próprio auto — e a natureza só dá o número
  // quando a resposta é sim.
  const geraPontos = input.geraPontos ?? true;
  const pontos = geraPontos && input.natureza ? (PONTOS_POR_NATUREZA[input.natureza] ?? 0) : 0;

  const dados = {
    // Do veículo: a multa chega no CNPJ do carro, e é ele que indica.
    empresaId: veiculo.empresaId,
    veiculoId: veiculo.id,
    numeroAIT,
    orgaoAutuador: (input.orgaoAutuador ?? "").trim() || null,
    dataHoraInfracao,
    local: (input.local ?? "").trim() || null,
    codigoInfracao: (input.codigoInfracao ?? "").trim() || null,
    descricao: (input.descricao ?? "").trim().slice(0, 500) || null,
    natureza: input.natureza ?? null,
    geraPontos,
    pontos,
    valorOriginal: input.valorOriginal ?? null,
    dataExpedicaoNA,
    dataNotificacaoFicta: notificacao,
    prazoIndicacaoCondutor: notificacao ? prazoIndicacao(notificacao) : null,
    prazoDefesaAutuacao: dataDoFormulario(input.prazoDefesaAutuacao ?? null),
  };

  const infracao = input.id
    ? await prisma.infracao.update({ where: { id: input.id }, data: dados })
    : await prisma.infracao.create({
        data: { ...dados, criadoPorId: usuario.id, criadoPorNome: usuario.name ?? usuario.username },
      });

  await registrarAuditoria({
    empresaId: veiculo.empresaId,
    acao: input.id ? "ATUALIZAR" : "CRIAR",
    entidade: "Infracao",
    entidadeId: infracao.id,
    resumo: `${input.id ? "Editou" : "Registrou"} a multa ${numeroAIT} do veículo ${formatarPlaca(veiculo.placa)}`,
  });

  revalidatePath(caminho(input.empresaId));
  return { ok: true, id: infracao.id };
}

/**
 * Quem estava com o veículo naquele instante — a consulta que o módulo inteiro
 * existe para tornar possível.
 *
 * `dataFim: null` cobre quem está com o carro agora; o `gte` cobre quem estava
 * e já devolveu. Sem o histórico, esta pergunta vira uma corrente de WhatsApp e
 * trinta dias passam.
 */
export async function sugerirCondutor(input: {
  empresaId: string;
  veiculoId: string;
  quando: string;
}): Promise<
  | { ok: true; condutorId: string | null; nome: string | null; origem: "alocacao" | "cadastro" | null }
  | { ok: false; error: string }
> {
  const usuario = await requireFrotaEmpresa(input.empresaId);
  const quando = new Date(input.quando);
  if (Number.isNaN(quando.getTime())) return { ok: false, error: "Data inválida." };

  const visiveis = await empresasVisiveis(usuario);
  const alocacao = await prisma.alocacaoVeiculo.findFirst({
    where: {
      empresaId: { in: visiveis },
      veiculoId: input.veiculoId,
      dataInicio: { lte: quando },
      OR: [{ dataFim: null }, { dataFim: { gte: quando } }],
    },
    orderBy: { dataInicio: "desc" },
    select: { condutorId: true, condutor: { select: SELECT_NOME_CONDUTOR } },
  });
  if (alocacao) {
    return {
      ok: true,
      condutorId: alocacao.condutorId,
      nome: nomeDoCondutor(alocacao.condutor),
      origem: "alocacao",
    };
  }

  // Sem alocação formal, o MOTORISTA DO CADASTRO ainda responde à pergunta —
  // pedido do RH em 31/08/2026. O vínculo com a ficha (motoristaColaboradorId)
  // vem primeiro: é direto, sem ambiguidade. O texto da planilha é o fallback
  // (pode trazer "A / B"), e só vira sugestão quando casa com UM condutor
  // cadastrado: a indicação em si continua exigindo um Condutor de verdade
  // (CNH), e ambiguidade aqui indicaria a pessoa errada num ato formal.
  const veiculo = await prisma.veiculo.findFirst({
    where: { id: input.veiculoId, empresaId: { in: visiveis } },
    select: {
      motoristaInformado: true,
      motoristaColaboradorId: true,
      motoristaExterno: { select: { id: true, ...SELECT_NOME_CONDUTOR } },
    },
  });
  if (veiculo?.motoristaExterno) {
    return {
      ok: true,
      condutorId: veiculo.motoristaExterno.id,
      nome: nomeDoCondutor(veiculo.motoristaExterno),
      origem: "cadastro",
    };
  }
  if (veiculo?.motoristaColaboradorId) {
    const condutorDaFicha = await prisma.condutor.findFirst({
      where: { colaboradorId: veiculo.motoristaColaboradorId, empresaId: { in: visiveis } },
      select: { id: true, ...SELECT_NOME_CONDUTOR },
    });
    if (condutorDaFicha) {
      return {
        ok: true,
        condutorId: condutorDaFicha.id,
        nome: nomeDoCondutor(condutorDaFicha),
        origem: "cadastro",
      };
    }
  }
  const informado = veiculo?.motoristaInformado?.trim();
  if (!informado) return { ok: true, condutorId: null, nome: null, origem: null };

  const normalizar = (s: string) =>
    s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim().toUpperCase();
  const nomesInformados = informado.split("/").map(normalizar).filter(Boolean);

  const condutores = await prisma.condutor.findMany({
    where: { empresaId: { in: visiveis } },
    select: { id: true, ...SELECT_NOME_CONDUTOR },
  });
  const casados = condutores.filter((c) => {
    const nome = normalizar(nomeDoCondutor(c));
    return nomesInformados.some((n) => nome === n || nome.startsWith(`${n} `) || n.startsWith(`${nome} `));
  });

  // Só match ÚNICO sugere. Dois nomes na planilha, dois homônimos, nada: o RH
  // escolhe na lista, como sempre pôde.
  if (casados.length !== 1) return { ok: true, condutorId: null, nome: null, origem: null };
  return { ok: true, condutorId: casados[0].id, nome: nomeDoCondutor(casados[0]), origem: "cadastro" };
}

/** Indica o condutor e fecha o relógio de 30 dias. */
export async function indicarCondutor(input: {
  empresaId: string;
  infracaoId: string;
  condutorId: string;
  formaIndicacao: string;
}): Promise<ActionResult & { aviso?: string }> {
  const usuario = await requireFrotaEmpresa(input.empresaId);

  const visiveis = await empresasVisiveis(usuario);
  const [infracao, condutor] = await Promise.all([
    prisma.infracao.findFirst({
      where: { id: input.infracaoId, empresaId: { in: visiveis } },
      select: { id: true, empresaId: true, numeroAIT: true, prazoIndicacaoCondutor: true, statusIndicacao: true },
    }),
    prisma.condutor.findFirst({
      where: { id: input.condutorId, empresaId: { in: visiveis } },
      select: { id: true, ...SELECT_NOME_CONDUTOR },
    }),
  ]);
  if (!infracao) return { ok: false, error: "Multa não encontrada no seu acesso." };
  if (!condutor) return { ok: false, error: "Condutor não encontrado no seu acesso." };

  // Reindicar não existe: a indicação é ato formal perante o órgão autuador, e
  // uma segunda por cima só embaralharia o registro do que foi comunicado.
  // Corrigir indicação errada é caso para o suporte, com trilha — não para um
  // segundo clique.
  if (infracao.statusIndicacao !== "PENDENTE") {
    return { ok: false, error: "Esta multa já teve condutor indicado. Registro não alterado." };
  }

  // Indicar depois do prazo não é bloqueado — o registro tem que refletir o que
  // aconteceu, inclusive quando aconteceu tarde. O que muda é o status, para a
  // Central parar de cobrar e o histórico dizer a verdade.
  const hoje = hojeUTC();
  const atrasada = infracao.prazoIndicacaoCondutor ? hoje > infracao.prazoIndicacaoCondutor : false;

  // Não há mais acumulador de pontos sendo somado aqui, e é de propósito: os
  // pontos do condutor são DERIVADOS das infrações indicadas a ele nos últimos
  // 12 meses (tela de Condutores) — pontuação no CTB expira em janela móvel, e
  // um acumulador nunca esquece: reindicação somaria duas vezes, correção não
  // estornaria, e um ano depois o sistema acusaria alguém de estar perto da
  // suspensão por pontos que a lei já apagou.
  await prisma.infracao.update({
    where: { id: infracao.id },
    data: {
      condutorIndicadoId: condutor.id,
      dataIndicacao: new Date(),
      formaIndicacao: input.formaIndicacao,
      statusIndicacao: atrasada ? "PERDIDO" : "INDICADO",
    },
  });

  await registrarAuditoria({
    empresaId: infracao.empresaId,
    acao: "VINCULAR",
    entidade: "Infracao",
    entidadeId: infracao.id,
    resumo: `Indicou ${nomeDoCondutor(condutor)} como condutor na multa ${infracao.numeroAIT}${atrasada ? " (fora do prazo)" : ""}`,
  });

  revalidatePath(caminho(input.empresaId));
  // A escrita ACONTECEU — devolver ok:false aqui faria qualquer chamador
  // honesto tratar como falha e tentar de novo, regravando. Sucesso com aviso
  // é `ok: true` + `aviso`.
  return atrasada
    ? { ok: true, aviso: "Indicação registrada, mas FORA do prazo de 30 dias — a multa por não identificação já é devida." }
    : { ok: true };
}

/** Compra e venda de veículo, com os dois relógios do CTB já calculados. */
export async function registrarTransferencia(input: {
  empresaId: string;
  veiculoId: string;
  tipo: string;
  contraparteNome?: string | null;
  contraparteDocumento?: string | null;
  municipioContraparte?: string | null;
  dataNegocio: string;
  modalidadeAtpv?: string | null;
}): Promise<ActionResult> {
  const usuario = await requireFrotaEmpresa(input.empresaId);

  const visiveis = await empresasVisiveis(usuario);
  const veiculo = await prisma.veiculo.findFirst({
    where: { id: input.veiculoId, empresaId: { in: visiveis } },
    select: { id: true, placa: true, empresaId: true },
  });
  if (!veiculo) return { ok: false, error: "Veículo não encontrado no seu acesso." };

  const dataNegocio = dataDoFormulario(input.dataNegocio);
  if (!dataNegocio) return { ok: false, error: "Informe a data do negócio." };

  const ehVenda = input.tipo === "VENDA";
  const modalidadeAtpv = input.modalidadeAtpv ?? "ELETRONICA";

  await prisma.transferenciaVeiculo.create({
    data: {
      empresaId: veiculo.empresaId,
      veiculoId: veiculo.id,
      tipo: input.tipo,
      contraparteNome: (input.contraparteNome ?? "").trim() || null,
      contraparteDocumento: (input.contraparteDocumento ?? "").replace(/\D/g, "") || null,
      municipioContraparte: (input.municipioContraparte ?? "").trim() || null,
      dataNegocio,
      modalidadeAtpv,
      // Comprando, 30 dias para o novo CRV (art. 123, §1º).
      prazoNovoCrv: ehVenda ? null : somarDiasUTC(dataNegocio, DIAS_NOVO_CRV),
      // Vendendo, a janela do art. 134 é 60 dias contados do FIM dos 30 do
      // comprador — do 30º ao 90º dia. Somar 60 direto encerraria o prazo um
      // mês antes do que a lei manda.
      //
      // E só a ATPV IMPRESSA gera a tarefa: assinar a ATPV-e eletronicamente já
      // vale como comunicação de venda.
      prazoComunicacaoVenda:
        ehVenda && modalidadeAtpv === "IMPRESSA" ? somarDiasUTC(dataNegocio, DIAS_COMUNICACAO_VENDA) : null,
      // A eletrônica já nasce comunicada — é o que a evita virar pendência.
      dataComunicacaoVenda: ehVenda && modalidadeAtpv === "ELETRONICA" ? dataNegocio : null,
      criadoPorId: usuario.id,
      criadoPorNome: usuario.name ?? usuario.username,
    },
  });

  if (ehVenda) {
    await prisma.veiculo.update({
      where: { id: veiculo.id },
      data: { situacao: "VENDIDO", dataVenda: dataNegocio },
    });
  }

  await registrarAuditoria({
    empresaId: veiculo.empresaId,
    acao: "CRIAR",
    entidade: "TransferenciaVeiculo",
    entidadeId: veiculo.id,
    resumo: `Registrou ${ehVenda ? "a venda" : "a compra"} do veículo ${formatarPlaca(veiculo.placa)}`,
  });

  revalidatePath(caminho(input.empresaId));
  return { ok: true };
}

/** Prefixo do identificador provisório de veículo sem placa (OS 11/11/2026, item 9). */
const PREFIXO_SEM_PLACA = "SEMPLACA";

/**
 * O próximo SEMPLACA<nº> livre. A importação da planilha já gravou alguns
 * (SEMPLACA01, SEMPLACA02…): segue a numeração deles, com dois dígitos.
 */
async function proximoIdentificadorSemPlaca(): Promise<string> {
  const existentes = await prisma.veiculo.findMany({
    where: { placa: { startsWith: PREFIXO_SEM_PLACA } },
    select: { placa: true },
  });
  const maior = existentes.reduce((m, v) => {
    const n = Number(v.placa.slice(PREFIXO_SEM_PLACA.length));
    return Number.isFinite(n) && n > m ? n : m;
  }, 0);
  return `${PREFIXO_SEM_PLACA}${String(maior + 1).padStart(2, "0")}`;
}

/**
 * Vincula, em lote, o motorista do CADASTRO aos veículos que só têm o nome em
 * texto da planilha (OS 11/11/2026, item 10). Mesma régua de escopo do
 * `salvarVeiculo`: veículo e colaborador têm de estar no alcance de quem faz,
 * e o colaborador tem de estar ativo. O texto legado fica gravado (é a origem
 * do dado); a tela passa a mostrar o vínculo.
 */
export async function vincularMotoristasEmLote(input: {
  empresaId: string;
  vinculos: { veiculoId: string; colaboradorId: string }[];
}): Promise<ActionResult & { vinculados?: number }> {
  const usuario = await requireFrotaEmpresa(input.empresaId);
  const pares = input.vinculos.filter((v) => v.veiculoId && v.colaboradorId).slice(0, 300);
  if (pares.length === 0) return { ok: false, error: "Escolha o motorista de pelo menos um veículo." };

  const visiveis = await empresasVisiveis(usuario);
  const [veiculos, colaboradores] = await Promise.all([
    prisma.veiculo.findMany({
      where: { id: { in: pares.map((p) => p.veiculoId) }, empresaId: { in: visiveis } },
      select: { id: true, placa: true, empresaId: true },
    }),
    prisma.colaborador.findMany({
      where: { id: { in: pares.map((p) => p.colaboradorId) }, ativo: true, empresaId: { in: visiveis } },
      select: { id: true, nome: true },
    }),
  ]);
  const veiculoPorId = new Map(veiculos.map((v) => [v.id, v]));
  const nomePorId = new Map(colaboradores.map((c) => [c.id, c.nome]));
  const validos = pares.filter((p) => veiculoPorId.has(p.veiculoId) && nomePorId.has(p.colaboradorId));
  if (validos.length !== pares.length) {
    return { ok: false, error: "Algum veículo ou motorista está fora do seu acesso ou inativo. Nada foi gravado." };
  }

  await prisma.$transaction(
    validos.map((p) =>
      prisma.veiculo.update({ where: { id: p.veiculoId }, data: { motoristaColaboradorId: p.colaboradorId, motoristaExternoId: null } }),
    ),
  );

  for (const empresaId of new Set(validos.map((p) => veiculoPorId.get(p.veiculoId)!.empresaId))) {
    const daEmpresa = validos.filter((p) => veiculoPorId.get(p.veiculoId)!.empresaId === empresaId);
    await registrarAuditoria({
      empresaId,
      acao: "ATUALIZAR",
      entidade: "Veiculo",
      entidadeId: null,
      resumo: `Vinculou motorista do cadastro a ${daEmpresa.length} veículo(s) que só tinham o nome em texto da planilha.`,
      detalhes: {
        vinculos: daEmpresa.map((p) => ({
          placa: veiculoPorId.get(p.veiculoId)!.placa,
          motorista: nomePorId.get(p.colaboradorId),
        })),
      },
    });
  }

  revalidatePath(caminho(input.empresaId));
  return { ok: true, vinculados: validos.length };
}
