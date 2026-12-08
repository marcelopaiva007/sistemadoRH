"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireEmpresaAccess, empresasVisiveis } from "@/lib/rh-auth-guard";
import { proximaMatricula } from "@/lib/matricula";
import { registrarAuditoria, diffCampos } from "@/lib/audit";
import { criariCiclo } from "@/lib/organograma";
import { empresasDaMesmaMarca, marcaDaEmpresa } from "@/lib/escopo-marca";
import { invalidarConvitesDeDesligados } from "@/lib/pesquisa-vinculo";
import { convidarParaPesquisaDesligamento } from "@/lib/pesquisa-desligamento";
import { hojeUTC } from "@/lib/datas";
import { destinoDaTransferencia, ehTransferencia } from "@/lib/transferencia";
import { empresasDoGrupoDoUsuario } from "@/lib/transferencia-grupo";
import { lerAnexo } from "@/lib/anexos";
import { enviarParaBlob } from "@/lib/blob";
import { MOTIVOS_DESLIGAMENTO, TIPOS_CONTRATO, CONTRATOS_POR_PRAZO, ehCausaDesligamento } from "@/lib/constants-dp";
import { gravarRetratoDesligamento } from "@/lib/retrato-desligamento";
import type { ActionResult } from "@/lib/constants";
import { MSG_PROVA_DE_RECEBIMENTO, recibosConfirmadosTravando } from "@/lib/contracheques/protecao";
import { validarEmailColaboradorLivre } from "@/lib/colaborador-email";
import {
  ehOTelefoneDaFicha,
  erroChatIdDoTelegram,
  gerarCodigoVinculo,
  MSG_CHAT_ID_PARECE_TELEFONE,
  urlDeVinculo,
  DIAS_VALIDADE_LINK_VINCULO,
} from "@/lib/telegram-vinculo-link";

const colaboradorSchema = z.object({
  nome: z.string().trim().min(2, "Informe o nome do colaborador"),
  cpf: z
    .string()
    .trim()
    .transform((v) => v.replace(/\D/g, ""))
    .refine((v) => v === "" || v.length === 11, "CPF deve ter 11 dígitos")
    .optional(),
  email: z.string().trim().email("E-mail inválido").optional().or(z.literal("")),
  setorId: z.string().trim().min(1, "Selecione o setor"),
  posicaoId: z.string().trim().min(1, "Selecione a posição"),
  telegramChatId: z.string().trim().optional(),
  supervisorId: z.string().trim().optional(),
  gerente: z.coerce.boolean().default(false),
  ativo: z.coerce.boolean().default(true),
});

/**
 * "Reporta a" — usada tanto na criação quanto na edição, com o `idExcluido`
 * só fazendo sentido na edição (ninguém pode liderar a si mesmo, mas na
 * criação o colaborador ainda nem tem id).
 *
 * O líder vale para a MARCA inteira, não para o CNPJ da URL: um supervisor da
 * RSM tem gente da BRNET embaixo, e o organograma já mostra os CNPJs irmãos na
 * mesma árvore. Validando por empresaId, o nome aparecia na lista mas o Salvar
 * respondia "Líder inválido para essa empresa" — a tela oferecia uma escolha
 * que o servidor recusava.
 *
 * Mas a marca é cruzada com o que o USUÁRIO enxerga (25/11/2026): o
 * organograma passou a mostrar só os CNPJs visíveis, e sem a interseção aqui um
 * RH de um único CNPJ conseguia, por POST montado à mão, pendurar alguém sob
 * um líder de CNPJ irmão que ele não vê em tela nenhuma — e o nome desse líder
 * voltava na trilha de auditoria.
 */
async function validarSupervisor(
  empresaId: string,
  usuario: Parameters<typeof empresasVisiveis>[0],
  supervisorId: string,
  idExcluido?: string,
): Promise<string | null> {
  if (supervisorId === idExcluido) return "Alguém não pode liderar a si mesmo.";
  const [daMarca, visiveis] = await Promise.all([
    empresasDaMesmaMarca(empresaId),
    empresasVisiveis(usuario),
  ]);
  const supervisor = await prisma.colaborador.findFirst({
    where: { id: supervisorId, empresaId: { in: daMarca.filter((e) => visiveis.includes(e)) }, ativo: true },
  });
  if (!supervisor) return "Líder inválido para essa marca.";
  // Na criação não há ciclo possível: um colaborador novo não lidera ninguém
  // ainda, então não pode aparecer na própria cadeia de liderança.
  if (idExcluido && (await criariCiclo(idExcluido, supervisorId))) {
    return "Essa escolha criaria um ciclo de liderança (A lidera B que lidera A).";
  }
  return null;
}

/**
 * Setor e cargo valem para a MARCA inteira, igual ao líder logo acima: a
 * higienização das telas de Setores/Cargos (unificar duplicatas + remover os
 * sem colaboradores) deixou cada nome vivo numa única linha do grupo, e as
 * próprias unificações já apontam colaboradores de vários CNPJs para essa
 * linha. Validando por empresaId, o cargo aparecia no seletor mas o Salvar
 * respondia "Posição inválida para essa empresa" — a tela oferecia uma escolha
 * que o servidor recusava, e cadastrar colaborador novo ficou impossível.
 */
async function validarSetorEPosicaoDaMarca(empresaId: string, setorId: string, posicaoId: string) {
  const escopo = await empresasDaMesmaMarca(empresaId);
  const [setor, posicao] = await Promise.all([
    prisma.setor.findFirst({ where: { id: setorId, empresaId: { in: escopo } } }),
    prisma.posicao.findFirst({ where: { id: posicaoId, empresaId: { in: escopo } } }),
  ]);
  if (!setor) return "Setor inválido para essa marca.";
  if (!posicao) return "Posição inválida para essa marca.";
  return null;
}

/**
 * O chat_id do Telegram é digitado à mão aqui — o RH lê do retorno da API do
 * bot (getUpdates) e cola no campo. O bot (app/api/telegram/webhook) já
 * impede duas pessoas com o mesmo chat_id quando o vínculo nasce de um
 * /start, mas essa tela não tinha a mesma trava: nada impedia colar o mesmo
 * número em duas fichas por engano, e o erro só aparece semanas depois como
 * "Bad Request: chat not found" no envio — o dono de verdade recebe, o outro
 * nunca vai receber nada e ninguém sabe por quê.
 *
 * Não há `@@unique` no schema para isto: um índice único bloquearia o
 * `create`/`update` com um erro genérico do banco; aqui o nome de quem já
 * está com aquele número entra na mensagem, para o RH corrigir sem precisar
 * caçar.
 */
async function validarTelegramChatIdLivre(
  empresaId: string,
  telegramChatId: string,
  idExcluido?: string,
): Promise<string | null> {
  // Formato (O.S. 08/12/2026, item 4): telefone colado aqui nunca funciona —
  // o Chat ID não se descobre pelo número. Valor que já estava gravado passa
  // sem checagem de formato, para um cadastro antigo não travar o salvar de
  // outros campos do mesmo formulário.
  const ficha = idExcluido
    ? await prisma.colaborador.findUnique({
        where: { id: idExcluido },
        select: { telegramChatId: true, telefone: true },
      })
    : null;
  if (ficha?.telegramChatId !== telegramChatId) {
    const erroFormato = erroChatIdDoTelegram(telegramChatId);
    if (erroFormato) return erroFormato;
    if (ehOTelefoneDaFicha(telegramChatId, ficha?.telefone)) return MSG_CHAT_ID_PARECE_TELEFONE;
  }

  const dono = await prisma.colaborador.findFirst({
    where: { empresaId, telegramChatId, ...(idExcluido ? { NOT: { id: idExcluido } } : {}) },
    select: { nome: true },
  });
  return dono ? `Este chat_id do Telegram já está no cadastro de ${dono.nome}.` : null;
}

export async function createColaborador(
  empresaId: string,
  _prev: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);
  const raw = {
    nome: formData.get("nome"),
    cpf: formData.get("cpf") || undefined,
    email: formData.get("email") || undefined,
    setorId: formData.get("setorId"),
    posicaoId: formData.get("posicaoId"),
    telegramChatId: formData.get("telegramChatId") || undefined,
    supervisorId: formData.get("supervisorId") || undefined,
    gerente: formData.get("gerente") === "on" || formData.get("gerente") === "true",
    ativo: formData.get("ativo") === "on" || formData.get("ativo") === "true",
  };
  const parsed = colaboradorSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };

  // Tipo de contrato e data de fim — obrigatórios na admissão. É o único
  // ponto de entrada de colaborador novo no sistema, e é o momento mais
  // barato de capturar isto: preencher depois exige alguém lembrar que o
  // campo ficou vazio. Ver seção 3.3 do estudo de Gestão — o schema já chama
  // isto de "o vencimento mais caro do RH" (CLT art. 445/451).
  const tipoContrato = formData.get("tipoContrato");
  if (typeof tipoContrato !== "string" || !TIPOS_CONTRATO.some((t) => t.value === tipoContrato)) {
    return { ok: false, error: "Selecione o tipo de contrato." };
  }
  const contratoComPrazo = CONTRATOS_POR_PRAZO.includes(
    tipoContrato as (typeof CONTRATOS_POR_PRAZO)[number]
  );
  const dataFimBruta = formData.get("dataFimContrato");
  const dataFimContrato =
    typeof dataFimBruta === "string" && dataFimBruta ? new Date(`${dataFimBruta}T00:00:00Z`) : null;
  if (contratoComPrazo && !dataFimContrato) {
    return { ok: false, error: "Informe a data de fim do contrato." };
  }

  const erroEscopo = await validarSetorEPosicaoDaMarca(empresaId, parsed.data.setorId, parsed.data.posicaoId);
  if (erroEscopo) return { ok: false, error: erroEscopo };

  if (parsed.data.telegramChatId) {
    const erroChatId = await validarTelegramChatIdLivre(empresaId, parsed.data.telegramChatId);
    if (erroChatId) return { ok: false, error: erroChatId };
  }

  if (parsed.data.supervisorId) {
    const erroSupervisor = await validarSupervisor(empresaId, usuario, parsed.data.supervisorId);
    if (erroSupervisor) return { ok: false, error: erroSupervisor };
  }

  if (parsed.data.email) {
    const erroEmail = await validarEmailColaboradorLivre(prisma, {
      empresaId,
      email: parsed.data.email,
      cpfProprio: parsed.data.cpf,
    });
    if (erroEmail) return { ok: false, error: erroEmail };
  }

  let novoId: string;
  try {
    const criado = await prisma.colaborador.create({
      data: {
        empresaId,
        matricula: await proximaMatricula(),
        nome: parsed.data.nome,
        cpf: parsed.data.cpf || null,
        email: parsed.data.email || null,
        setorId: parsed.data.setorId,
        posicaoId: parsed.data.posicaoId,
        telegramChatId: parsed.data.telegramChatId || null,
        supervisorId: parsed.data.supervisorId || null,
        gerente: parsed.data.gerente,
        ativo: parsed.data.ativo,
        tipoContrato,
        dataFimContrato,
      },
      select: { id: true },
    });
    novoId = criado.id;
  } catch {
    return { ok: false, error: "Já existe um colaborador com esse CPF ou chat_id do Telegram." };
  }

  await registrarAuditoria({
    empresaId,
    acao: "CRIAR",
    entidade: "Colaborador",
    entidadeId: novoId,
    resumo: `${parsed.data.nome} foi cadastrado(a).`,
  });

  revalidatePath(`/rh/${empresaId}/colaboradores`);
  return { ok: true };
}

export async function updateColaborador(
  empresaId: string,
  id: string,
  _prev: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);
  const raw = {
    nome: formData.get("nome"),
    cpf: formData.get("cpf") || undefined,
    email: formData.get("email") || undefined,
    setorId: formData.get("setorId"),
    posicaoId: formData.get("posicaoId"),
    telegramChatId: formData.get("telegramChatId") || undefined,
    supervisorId: formData.get("supervisorId") || undefined,
    gerente: formData.get("gerente") === "on" || formData.get("gerente") === "true",
    ativo: formData.get("ativo") === "on" || formData.get("ativo") === "true",
  };
  const parsed = colaboradorSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };

  const erroEscopo = await validarSetorEPosicaoDaMarca(empresaId, parsed.data.setorId, parsed.data.posicaoId);
  if (erroEscopo) return { ok: false, error: erroEscopo };

  if (parsed.data.telegramChatId) {
    const erroChatId = await validarTelegramChatIdLivre(empresaId, parsed.data.telegramChatId, id);
    if (erroChatId) return { ok: false, error: erroChatId };
  }

  if (parsed.data.supervisorId) {
    const erroSupervisor = await validarSupervisor(empresaId, usuario, parsed.data.supervisorId, id);
    if (erroSupervisor) return { ok: false, error: erroSupervisor };
  }

  const atual = await prisma.colaborador.findUnique({
    where: { id },
    select: {
      id: true,
      empresaId: true,
      nome: true,
      cpf: true,
      email: true,
      setorId: true,
      posicaoId: true,
      telegramChatId: true,
      supervisorId: true,
      gerente: true,
      ativo: true,
    },
  });
  if (!atual) return { ok: false, error: "Colaborador não encontrado." };
  await requireEmpresaAccess(atual.empresaId);

  // Desligar não passa por aqui: este formulário não pede motivo, causa nem
  // grava o retrato da época. Era a porta pela qual uma saída entrava sem
  // nenhum dos três. O caminho é o botão "Desativar" (toggleColaboradorAtivo).
  if (atual.ativo && !parsed.data.ativo) {
    return { ok: false, error: "Para desligar, use o botão Desativar — ele pede o motivo e a causa da saída." };
  }

  if (parsed.data.email) {
    const erroEmail = await validarEmailColaboradorLivre(prisma, {
      empresaId: atual.empresaId,
      email: parsed.data.email,
      colaboradorIdExcluir: id,
      cpfProprio: parsed.data.cpf,
    });
    if (erroEmail) return { ok: false, error: erroEmail };
  }

  const novosDados = {
    nome: parsed.data.nome,
    cpf: parsed.data.cpf || null,
    email: parsed.data.email || null,
    setorId: parsed.data.setorId,
    posicaoId: parsed.data.posicaoId,
    telegramChatId: parsed.data.telegramChatId || null,
    supervisorId: parsed.data.supervisorId || null,
    gerente: parsed.data.gerente,
    ativo: parsed.data.ativo,
  };

  try {
    await prisma.$transaction(async (tx) => {
      await tx.colaborador.update({
        where: { id },
        data: novosDados,
      });
      // RD-001: transição true→false é o momento do desligamento — expira os
      // convites de pesquisa em aberto (ver lib/pesquisa-vinculo.ts) e
      // convida pra pesquisa de desligamento (fase 4, P09-OFF).
      if (atual.ativo && !parsed.data.ativo) {
        await invalidarConvitesDeDesligados(tx, id);
        await convidarParaPesquisaDesligamento(tx, id, atual.empresaId, await marcaDaEmpresa(atual.empresaId));
      }
    });
  } catch {
    return { ok: false, error: "Já existe um colaborador com esse CPF ou chat_id do Telegram." };
  }

  const mudancas = diffCampos(atual as unknown as Record<string, unknown>, novosDados);
  if (Object.keys(mudancas).length > 0) {
    await registrarAuditoria({
      empresaId: atual.empresaId,
      acao: "ATUALIZAR",
      entidade: "Colaborador",
      entidadeId: id,
      resumo: `Ficha de ${atual.nome} atualizada (${Object.keys(mudancas).join(", ")}).`,
      detalhes: mudancas,
    });
  }

  revalidatePath(`/rh/${empresaId}/colaboradores`);
  return { ok: true };
}

/**
 * Desativar é o momento real do desligamento na maioria dos casos — o botão
 * está na lista e na ficha, é um clique, e é por isso que 31 dos 137
 * desligados de hoje não têm `dataDesligamento` nem `motivoDesligamento`: o
 * bloco "Vínculo" da ficha pede os dois, mas ninguém é obrigado a passar por
 * ele para desativar. `motivoDesligamento` fica obrigatório só nesta
 * transição (true→false); reativar não pede nada, e desativar quem já estava
 * inativo (chamada redundante) também não.
 *
 * Causa gerencial (`causaDesligamento`) idem, exceto na transferência no
 * grupo — ninguém saiu, não há causa a cobrar. É também aqui que nasce o
 * retrato da estrutura da época (lib/retrato-desligamento.ts).
 */
export async function toggleColaboradorAtivo(
  empresaId: string,
  id: string,
  ativo: boolean,
  motivoDesligamento?: string,
  causaDesligamento?: string,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);

  const colaborador = await prisma.colaborador.findFirst({
    where: { id, empresaId },
    select: { id: true, empresaId: true, cpf: true, nome: true, ativo: true, dataDesligamento: true },
  });
  if (!colaborador) return { ok: false, error: "Colaborador não encontrado." };

  const estaDesligando = colaborador.ativo && !ativo;
  if (estaDesligando) {
    if (!motivoDesligamento || !MOTIVOS_DESLIGAMENTO.some((m) => m.value === motivoDesligamento)) {
      return { ok: false, error: "Selecione o motivo do desligamento." };
    }
  }

  // Transferência: o destino é o CNPJ da ficha ativa com o mesmo CPF.
  const transferindo = estaDesligando && ehTransferencia(motivoDesligamento);
  if (estaDesligando && !transferindo && !ehCausaDesligamento(causaDesligamento)) {
    return { ok: false, error: "Selecione a causa do desligamento." };
  }
  let destino: { empresaId: string; empresaNome: string } | null = null;
  if (transferindo) {
    const r = await destinoDaTransferencia(prisma, colaborador, await empresasDoGrupoDoUsuario(usuario.id));
    if (!r.ok) return { ok: false, error: r.error };
    destino = r;
  }

  await prisma.$transaction(async (tx) => {
    await tx.colaborador.update({
      where: { id, empresaId },
      data: {
        ativo,
        ...(estaDesligando
          ? {
              // Não sobrescreve uma data já registrada por outro caminho (o
              // bloco "Vínculo" pode ter sido preenchido antes do clique).
              dataDesligamento: colaborador.dataDesligamento ?? hojeUTC(),
              motivoDesligamento,
              causaDesligamento: transferindo ? null : causaDesligamento,
              transferidoParaEmpresaId: destino?.empresaId ?? null,
            }
          : {}),
      },
    });
    if (estaDesligando) {
      await gravarRetratoDesligamento(tx, id, usuario);
    }
    // RD-001 + fase 4 (P09-OFF): mesma regra do formulário de edição — ver acima.
    // Os convites expiram também na transferência (a ficha nova recebe os
    // dela); a pesquisa de DESLIGAMENTO não sai — a pessoa não saiu do grupo.
    if (estaDesligando) {
      await invalidarConvitesDeDesligados(tx, id);
      if (!transferindo) {
        await convidarParaPesquisaDesligamento(tx, id, empresaId, await marcaDaEmpresa(empresaId));
      }
    }
  });

  await registrarAuditoria({
    empresaId,
    acao: "ATUALIZAR",
    entidade: "Colaborador",
    entidadeId: id,
    resumo: destino
      ? `${colaborador.nome} foi transferido(a) para ${destino.empresaNome}.`
      : `${colaborador.nome} foi ${ativo ? "reativado(a)" : "desativado(a)"}.`,
  });

  revalidatePath(`/rh/${empresaId}/colaboradores`);
  revalidatePath(`/rh/${empresaId}/colaboradores/${id}`);
  // Headcount da empresa e do grupo.
  revalidatePath(`/rh/${empresaId}`, "layout");
  revalidatePath("/");
  return { ok: true };
}

/**
 * Só o "Reporta a" — para editar direto no Organograma sem abrir o formulário
 * inteiro do colaborador (que pede nome/setor/posição também). `supervisorId
 * null` remove o líder.
 *
 * Escopo de MARCA nos dois lados: o organograma desenha os CNPJs irmãos na
 * mesma árvore, então o lápis também aparece para quem é de outro CNPJ da
 * marca. Procurando por empresaId, esses cliques morriam em "Colaborador não
 * encontrado" — a pessoa estava na tela, só não na empresa da URL.
 */
export async function definirSupervisor(
  empresaId: string,
  id: string,
  supervisorId: string | null,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);

  // O alvo tem que estar no que o usuário ENXERGA, não só na marca do CNPJ da
  // URL: sem a interseção, quem alcança um único CNPJ da marca alterava o líder
  // de um colaborador de CNPJ irmão que não vê em tela nenhuma (achado MÉDIO do
  // pentest de 27/08/2026). O empresaId real do colaborador manda na trilha e no
  // revalidate — a tela é consolidada, então o alvo pode ser de outro CNPJ que o
  // da URL.
  const visiveis = await empresasVisiveis(usuario);
  const escopo = (await empresasDaMesmaMarca(empresaId)).filter((e) => visiveis.includes(e));
  const colaborador = await prisma.colaborador.findFirst({
    where: { id, empresaId: { in: escopo } },
    select: { nome: true, supervisorId: true, empresaId: true },
  });
  if (!colaborador) return { ok: false, error: "Colaborador não encontrado." };

  let nomeNovoLider: string | null = null;
  if (supervisorId) {
    const erro = await validarSupervisor(empresaId, usuario, supervisorId, id);
    if (erro) return { ok: false, error: erro };
    nomeNovoLider = (await prisma.colaborador.findUnique({ where: { id: supervisorId }, select: { nome: true } }))!
      .nome;
  }

  try {
    await prisma.colaborador.update({ where: { id }, data: { supervisorId } });
  } catch (e) {
    console.error("definirSupervisor:", e);
    return { ok: false, error: "Não foi possível salvar o líder. Tente de novo." };
  }

  await registrarAuditoria({
    empresaId: colaborador.empresaId,
    acao: "ATUALIZAR",
    entidade: "Colaborador",
    entidadeId: id,
    resumo: nomeNovoLider
      ? `${colaborador.nome} passou a reportar a ${nomeNovoLider}.`
      : `${colaborador.nome} ficou sem líder definido.`,
  });

  // Refresca tanto a tela consolidada aberta (o CNPJ da URL) quanto a do CNPJ
  // real do colaborador, quando diferem.
  for (const eid of new Set([empresaId, colaborador.empresaId])) {
    revalidatePath(`/rh/${eid}/organograma`);
    revalidatePath(`/rh/${eid}/colaboradores`);
  }
  revalidatePath(`/rh/${colaborador.empresaId}/colaboradores/${id}`);
  return { ok: true };
}

/**
 * Apaga a ficha inteira.
 *
 * Quem PARTICIPOU de pesquisa não pode ser apagado: a resposta é anônima
 * (Resposta.colaboradorId fica null em pesquisa anônima), então o único
 * registro de que aquela pessoa respondeu é o convite com status RESPONDED —
 * apagar a ficha apagaria essa prova sem tirar a resposta do resultado.
 *
 * Convite não respondido não é motivo para segurar a exclusão, e era: como a
 * NR-01 gerou convite para a base inteira, a checagem antiga ("tem token?")
 * recusava praticamente todo mundo, e o botão de excluir só dava erro. O
 * convite pendente vai junto com a ficha.
 *
 * O resto da ficha (documentos, férias, dependentes, EPIs...) cai por cascade
 * declarado no schema. O catch existe porque uma relação nova pode entrar sem
 * cascade e derrubar a exclusão: aí o RH lê o motivo em vez de uma tela de
 * erro do servidor.
 */
export async function deleteColaborador(empresaId: string, id: string): Promise<ActionResult> {
  await requireEmpresaAccess(empresaId);

  const colaborador = await prisma.colaborador.findFirst({
    where: { id, empresaId },
    select: { nome: true },
  });
  if (!colaborador) return { ok: false, error: "Colaborador não encontrado." };

  const [respondidos, respostas] = await Promise.all([
    prisma.surveyToken.count({ where: { colaboradorId: id, status: "RESPONDED" } }),
    prisma.resposta.count({ where: { colaboradorId: id } }),
  ]);
  if (respondidos > 0 || respostas > 0) {
    return {
      ok: false,
      error:
        "Não é possível excluir: esta pessoa respondeu a uma pesquisa e a resposta é anônima — apagar a ficha não a tira do resultado. Desative o colaborador em vez de excluir.",
    };
  }

  try {
    const apagou = await prisma.$transaction(async (tx) => {
      // Contracheque confirmado com foto é prova de recebimento: sairia em
      // cascata com a ficha (e a selfie ficaria órfã). Recibos travados.
      if ((await recibosConfirmadosTravando(tx, { colaboradorId: id })) > 0) return false;
      await tx.surveyToken.deleteMany({ where: { colaboradorId: id } });
      await tx.colaborador.delete({ where: { id, empresaId } });
      return true;
    });
    if (!apagou) return { ok: false, error: `${MSG_PROVA_DE_RECEBIMENTO} Desative o colaborador em vez de excluir.` };
  } catch {
    return {
      ok: false,
      error:
        "Não foi possível excluir: existem registros vinculados a esta ficha. Desative o colaborador em vez de excluir.",
    };
  }

  await registrarAuditoria({
    empresaId,
    acao: "EXCLUIR",
    entidade: "Colaborador",
    entidadeId: id,
    resumo: `Ficha de ${colaborador.nome} foi excluída.`,
  });

  revalidatePath(`/rh/${empresaId}/colaboradores`);
  revalidatePath(`/rh/${empresaId}`, "layout");
  revalidatePath("/");
  return { ok: true };
}

/**
 * Foto de referência do colaborador — o rosto contra o qual o RH compara a
 * selfie de cada batida de ponto.
 *
 * Ela se preenche sozinha na primeira batida de quem ainda não tem (ver
 * app/actions/portal-ponto.ts), e nesse caso nasce NÃO CONFERIDA. Esta action
 * é o outro caminho: o RH manda uma foto boa e ela já vale como conferida.
 *
 * A foto vai para o Blob privado; o banco guarda só a URL — mesma regra dos
 * documentos e da foto de batida.
 */
export async function enviarFotoReferencia(
  empresaId: string,
  colaboradorId: string,
  formData: FormData,
): Promise<ActionResult> {
  await requireEmpresaAccess(empresaId);

  const colaborador = await prisma.colaborador.findFirst({
    where: { id: colaboradorId, empresaId },
    select: { id: true, nome: true },
  });
  if (!colaborador) return { ok: false, error: "Colaborador não encontrado." };

  const leitura = await lerAnexo(formData, "foto");
  if (!leitura.ok) return { ok: false, error: leitura.error };
  if (!leitura.anexo) return { ok: false, error: "Escolha a foto." };
  // PDF passa no `lerAnexo` (ele serve documento também) e aqui não serve:
  // referência de rosto é imagem, e um PDF quebraria a comparação lado a lado.
  if (!leitura.anexo.mimeType.startsWith("image/")) {
    return { ok: false, error: "A referência precisa ser uma imagem (JPG, PNG ou WEBP)." };
  }

  const envio = await enviarParaBlob({
    empresaId,
    colaboradorId,
    nome: `referencia-${leitura.anexo.nome}`,
    mimeType: leitura.anexo.mimeType,
    bytes: leitura.anexo.bytes,
  });
  if (!envio.ok) return { ok: false, error: envio.error };

  await prisma.colaborador.update({
    where: { id: colaboradorId },
    data: { fotoUrl: envio.url, fotoConferidaPeloRh: true },
  });

  await registrarAuditoria({
    empresaId,
    acao: "ATUALIZAR",
    entidade: "Colaborador",
    entidadeId: colaboradorId,
    resumo: `Foto de referência de ${colaborador.nome} enviada pelo RH.`,
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/ponto`, "layout");
  return { ok: true };
}

/**
 * Confirma a foto que entrou sozinha na primeira batida.
 *
 * O clique que fecha o risco da promoção automática: alguém do RH olhou e diz
 * que aquele rosto é mesmo o da pessoa. Sem isto, a referência serviria de
 * comparação sem nunca ter passado por um par de olhos — e se a primeira
 * batida tivesse sido feita por outra pessoa, validaria a fraude para sempre.
 */
export async function confirmarFotoReferencia(
  empresaId: string,
  colaboradorId: string,
): Promise<ActionResult> {
  await requireEmpresaAccess(empresaId);

  const colaborador = await prisma.colaborador.findFirst({
    where: { id: colaboradorId, empresaId },
    select: { id: true, nome: true, fotoUrl: true, fotoConferidaPeloRh: true },
  });
  if (!colaborador) return { ok: false, error: "Colaborador não encontrado." };
  if (!colaborador.fotoUrl) return { ok: false, error: "Não há foto de referência para confirmar." };
  if (colaborador.fotoConferidaPeloRh) return { ok: true };

  await prisma.colaborador.update({
    where: { id: colaboradorId },
    data: { fotoConferidaPeloRh: true },
  });

  await registrarAuditoria({
    empresaId,
    acao: "ATUALIZAR",
    entidade: "Colaborador",
    entidadeId: colaboradorId,
    resumo: `Foto de referência de ${colaborador.nome} conferida pelo RH.`,
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/ponto`, "layout");
  return { ok: true };
}

/**
 * Solta o Telegram da ficha — o conserto do "já está vinculado a outro".
 *
 * POR QUE ISTO EXISTE. Em 12/08/2026 o bot passou a dizer o NOME de quem
 * segura o Telegram, com a instrução "procure o RH — o vínculo é ajustado na
 * ficha do colaborador". Só que esse ajuste não existia em tela nenhuma: a
 * ficha mostrava a etiqueta "Telegram vinculado" e nada mais. A mensagem
 * mandava fazer algo impossível — o mesmo defeito que ela tinha vindo corrigir,
 * um degrau adiante.
 *
 * Quando usar: dois colaboradores dividiram um aparelho, alguém entrou com o
 * CPF errado, ou a ficha é duplicata de outra. Soltar aqui libera o chat para
 * a pessoa certa vincular no próximo /start.
 */
export async function desvincularTelegram(
  empresaId: string,
  colaboradorId: string,
): Promise<ActionResult> {
  await requireEmpresaAccess(empresaId);

  const colaborador = await prisma.colaborador.findFirst({
    where: { id: colaboradorId, empresaId },
    select: { id: true, nome: true, telegramChatId: true },
  });
  if (!colaborador) return { ok: false, error: "Colaborador não encontrado." };
  if (!colaborador.telegramChatId) {
    return { ok: false, error: "Esta ficha não tem Telegram vinculado." };
  }

  await prisma.colaborador.update({
    where: { id: colaboradorId },
    data: { telegramChatId: null },
  });

  await registrarAuditoria({
    empresaId,
    acao: "DESVINCULAR",
    entidade: "Colaborador",
    entidadeId: colaboradorId,
    // O chat_id entra na trilha porque é ele que identifica QUAL aparelho foi
    // solto — sem isso, não dá para reconstruir quem estava com o quê.
    resumo: `Telegram (chat ${colaborador.telegramChatId}) desvinculado da ficha de ${colaborador.nome}.`,
  });

  revalidatePath(`/rh/${empresaId}/colaboradores/${colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/colaboradores`);
  return { ok: true };
}

/**
 * Link de vínculo do Telegram (O.S. 08/12/2026, item 4).
 *
 * O RH copia na ficha e manda por WhatsApp; a pessoa toca no link, toca em
 * "Iniciar" e o bot vincula o Telegram dela a ESTA ficha — sem compartilhar
 * contato nem digitar CPF. Não é possível pular o toque: o Telegram não deixa
 * bot nenhum iniciar conversa (ver lib/telegram-vinculo-link.ts).
 *
 * Só para ficha ativa e sem Telegram: ficha vinculada não troca de dono por
 * link (o webhook recusa de qualquer jeito), e gerar o link ali só confundiria.
 */
export async function gerarLinkVinculoTelegram(
  empresaId: string,
  colaboradorId: string,
): Promise<{ ok: true; url: string; dias: number } | { ok: false; error: string }> {
  await requireEmpresaAccess(empresaId);

  const colaborador = await prisma.colaborador.findFirst({
    where: { id: colaboradorId, empresaId },
    select: { id: true, nome: true, ativo: true, telegramChatId: true },
  });
  if (!colaborador) return { ok: false, error: "Colaborador não encontrado." };
  if (!colaborador.ativo) return { ok: false, error: "Ficha inativa — reative antes de vincular o Telegram." };
  if (colaborador.telegramChatId) {
    return { ok: false, error: "Esta ficha já tem Telegram vinculado. Para trocar, desvincule primeiro." };
  }

  let url: string;
  try {
    url = urlDeVinculo(gerarCodigoVinculo(colaborador.id));
  } catch (e) {
    console.error("gerarLinkVinculoTelegram:", e);
    return { ok: false, error: "Não foi possível gerar o link agora. Procure o suporte do sistema." };
  }

  await registrarAuditoria({
    empresaId,
    acao: "CRIAR",
    entidade: "Colaborador",
    entidadeId: colaborador.id,
    resumo: `Link de vínculo do Telegram gerado para ${colaborador.nome} (vale ${DIAS_VALIDADE_LINK_VINCULO} dias).`,
  });

  return { ok: true, url, dias: DIAS_VALIDADE_LINK_VINCULO };
}
