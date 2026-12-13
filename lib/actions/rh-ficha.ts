"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireEmpresaAccess } from "@/lib/rh-auth-guard";
import { destinoDaTransferencia, ehTransferencia } from "@/lib/transferencia";
import { empresasDoGrupoDoUsuario } from "@/lib/transferencia-grupo";
import { empresasDaMesmaMarca } from "@/lib/escopo-marca";
import { registrarAuditoria, diffCampos } from "@/lib/audit";
import { violouUnique } from "@/lib/prisma-erros";
import { criariCiclo } from "@/lib/organograma";
import { dataDoFormulario, inicioDoDiaUTC, mesmoDiaUTC } from "@/lib/datas";
import { validarEmailColaboradorLivre } from "@/lib/colaborador-email";
import { ehCausaOuSemRegistro } from "@/lib/constants-dp";
import { gravarRetratoDesligamento } from "@/lib/retrato-desligamento";
import type { ActionResult } from "@/lib/constants";
import { CONTRATOS_POR_PRAZO, TIPOS_CONTRATO, tipoContratoLabel } from "@/lib/constants-dp";
import { MOVIMENTACAO_MUDANCA_CONTRATO } from "@/lib/constants-movimentacao";

// A ficha é editada por blocos (identificação, endereço, emergência, banco,
// vínculo) e cada bloco é um formulário próprio. A action grava SÓ os campos
// que vieram no FormData — assim um bloco nunca apaga o que outro preencheu.

type Tipo = "texto" | "data" | "inteiro" | "decimal";

const CAMPOS: Record<string, Tipo> = {
  // identificação / contato
  nome: "texto",
  cpf: "texto",
  email: "texto",
  telefone: "texto",
  sexo: "texto",
  dataNascimento: "data",
  matricula: "texto",
  rg: "texto",
  rgOrgaoEmissor: "texto",
  rgUf: "texto",
  pis: "texto",
  ctpsNumero: "texto",
  ctpsSerie: "texto",
  ctpsUf: "texto",
  tituloEleitor: "texto",
  estadoCivil: "texto",
  escolaridade: "texto",
  nomeMae: "texto",
  nomePai: "texto",
  nacionalidade: "texto",
  naturalidade: "texto",
  // endereço
  cep: "texto",
  logradouro: "texto",
  numeroEndereco: "texto",
  complemento: "texto",
  bairro: "texto",
  cidade: "texto",
  uf: "texto",
  // contato de emergência
  emergenciaNome: "texto",
  emergenciaParentesco: "texto",
  emergenciaTelefone: "texto",
  // Os campos bancários saíram desta tabela em 13/08/2026, com o bloco de
  // pagamento da ficha. A chave passou a ser o CPF do colaborador (PIX-CPF), e
  // esta tabela é a lista do que a ficha ACEITA gravar: manter banco, agência,
  // conta e chavePix aqui deixaria um caminho de escrita aberto para campos que
  // nenhuma tela mostra — server action é endpoint público, e o que continua
  // aceito continua gravável por um POST à mão. As colunas seguem no banco com
  // o histórico; só não há mais como escrever nelas.
  // vínculo
  dataAdmissao: "data",
  dataDesligamento: "data",
  motivoDesligamento: "texto",
  causaDesligamento: "texto",
  tipoContrato: "texto",
  dataFimContrato: "data",
  jornadaSemanal: "inteiro",
  salarioBase: "decimal",
};

// Campos com validação própria (o resto é texto livre — a ficha vai sendo
// completada aos poucos e travar demais só faz o RH desistir de preencher).
const SO_DIGITOS = new Set(["cpf", "pis", "tituloEleitor", "cep"]);

// Sentinela do <select> de líder: campo ausente = bloco não postou isso;
// string vazia = "sem líder". Fora da tabela CAMPOS porque setor/cargo/líder
// são chaves estrangeiras — precisam ser conferidas contra a marca (setor e
// cargo) ou a empresa (líder) antes de gravar, e um id inválido aqui é erro
// de escopo, não texto livre.
const CAMPOS_ESTRUTURA = ["setorId", "posicaoId", "supervisorId"] as const;

function lerCampo(formData: FormData, campo: string, tipo: Tipo): unknown | undefined {
  if (!formData.has(campo)) return undefined;
  const bruto = formData.get(campo);
  const texto = typeof bruto === "string" ? bruto.trim() : "";

  if (tipo === "data") return dataDoFormulario(bruto);
  if (texto === "") return null;
  if (tipo === "inteiro") {
    const n = Number.parseInt(texto, 10);
    return Number.isFinite(n) ? n : null;
  }
  if (tipo === "decimal") {
    // Aceita "3.500,00" e "3500.00" — o RH digita no formato brasileiro.
    const n = Number(texto.replace(/\./g, "").replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }
  return SO_DIGITOS.has(campo) ? texto.replace(/\D/g, "") : texto;
}

/**
 * Confere setor/cargo/líder e escreve em `data`. Devolve a mensagem de erro,
 * ou null se está tudo certo.
 *
 * Setor e cargo são conferidos contra a MARCA, não contra o CNPJ da rota: a
 * higienização das telas de Setores/Cargos unificou os nomes duplicados numa
 * linha só por grupo, então o cargo de um colaborador da BRNET pode viver
 * cadastrado na RSM — validar por empresa recusava a própria lista que a tela
 * oferece (ver validarSetorEPosicaoDaMarca em rh-colaboradores.ts).
 *
 * Setor e cargo são obrigatórios no banco (NOT NULL): a ficha corrige quem
 * ficou em "Não definido" na importação, nunca esvazia. Líder é opcional e
 * pode ser removido — vazio ali significa "sem líder".
 *
 * Aceita setor/cargo inativos: quem já está num setor desativado continua
 * podendo ter o resto da estrutura corrigida sem ser forçado a mudar de setor
 * na mesma tacada.
 */
async function validarEstrutura(
  empresaId: string,
  colaborador: { id: string; supervisorId: string | null },
  formData: FormData,
  data: Record<string, unknown>,
): Promise<string | null> {
  const colaboradorId = colaborador.id;
  const escopoMarca = await empresasDaMesmaMarca(empresaId);

  const setorId = String(formData.get("setorId") ?? "").trim();
  if (formData.has("setorId")) {
    if (!setorId) return "Selecione o setor.";
    const setor = await prisma.setor.findFirst({
      where: { id: setorId, empresaId: { in: escopoMarca } },
      select: { id: true },
    });
    if (!setor) return "Setor inválido para esta marca.";
    data.setorId = setorId;
  }

  const posicaoId = String(formData.get("posicaoId") ?? "").trim();
  if (formData.has("posicaoId")) {
    if (!posicaoId) return "Selecione o cargo.";
    const posicao = await prisma.posicao.findFirst({
      where: { id: posicaoId, empresaId: { in: escopoMarca } },
      select: { id: true },
    });
    if (!posicao) return "Cargo inválido para esta marca.";
    data.posicaoId = posicaoId;
  }

  if (formData.has("supervisorId")) {
    const supervisorId = String(formData.get("supervisorId") ?? "").trim();
    if (!supervisorId) {
      data.supervisorId = null;
    } else if (supervisorId !== colaborador.supervisorId) {
      // Manter o líder atual nunca é rejeitado: ele pode ter sido desligado e
      // ainda não substituído, e travar aqui impediria corrigir o setor.
      if (supervisorId === colaboradorId) return "Alguém não pode liderar a si mesmo.";
      const supervisor = await prisma.colaborador.findFirst({
        where: { id: supervisorId, empresaId, ativo: true },
        select: { id: true },
      });
      if (!supervisor) return "Líder inválido para esta empresa.";
      if (await criariCiclo(colaboradorId, supervisorId)) {
        return "Essa escolha criaria um ciclo de liderança (A lidera B que lidera A).";
      }
      data.supervisorId = supervisorId;
    }
  }

  return null;
}

export async function atualizarFicha(
  empresaId: string,
  colaboradorId: string,
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const usuario = await requireEmpresaAccess(empresaId);

  const atual = await prisma.colaborador.findFirst({ where: { id: colaboradorId, empresaId } });
  if (!atual) return { ok: false, error: "Colaborador não encontrado nesta empresa." };

  const data: Record<string, unknown> = {};
  for (const [campo, tipo] of Object.entries(CAMPOS)) {
    const valor = lerCampo(formData, campo, tipo);
    if (valor !== undefined) data[campo] = valor;
  }

  // Estrutura (setor/cargo/líder). Só entra se o bloco de estrutura postou —
  // nenhum outro bloco da ficha manda esses campos.
  if (CAMPOS_ESTRUTURA.some((c) => formData.has(c))) {
    const erro = await validarEstrutura(empresaId, atual, formData, data);
    if (erro) return { ok: false, error: erro };
  }

  if (Object.keys(data).length === 0) {
    // Nenhum campo reconhecido veio no FormData. Hoje só acontece com um bloco
    // vazio de propósito; se um `name` de campo um dia divergir de CAMPOS,
    // é aqui que a tela mostraria "salvo" sem gravar nada — o log é a rede
    // de segurança contra esse silêncio.
    console.warn(`[rh-ficha] atualizarFicha(${colaboradorId}) sem nenhum campo reconhecido no FormData.`);
    return { ok: true };
  }

  if (typeof data.nome === "string" && data.nome.length < 2) {
    return { ok: false, error: "Informe o nome do colaborador." };
  }
  if (typeof data.cpf === "string" && data.cpf.length !== 11) {
    return { ok: false, error: "CPF deve ter 11 dígitos." };
  }
  if (typeof data.email === "string" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    return { ok: false, error: "E-mail inválido." };
  }
  if (typeof data.email === "string") {
    const erroEmail = await validarEmailColaboradorLivre(prisma, {
      empresaId,
      email: data.email,
      colaboradorIdExcluir: colaboradorId,
      cpfProprio: typeof data.cpf === "string" ? data.cpf : atual.cpf,
    });
    if (erroEmail) return { ok: false, error: erroEmail };
  }
  // Comparações de data SEMPRE por dia de calendário (inicioDoDiaUTC), nunca
  // por timestamp: o formulário posta meia-noite UTC, mas as importações
  // gravaram admissão/desligamento ao meio-dia UTC ("T12:00:00Z"). Comparar
  // getTime() fazia a data parecer alterada num salvar que só mexeu no motivo.
  if (
    data.dataDesligamento instanceof Date &&
    (data.dataAdmissao ?? atual.dataAdmissao) instanceof Date &&
    inicioDoDiaUTC(data.dataDesligamento) < inicioDoDiaUTC((data.dataAdmissao ?? atual.dataAdmissao) as Date)
  ) {
    return { ok: false, error: "O desligamento não pode ser anterior à admissão." };
  }

  // Motivo obrigatório só no MOMENTO do desligamento (data nova ou mudou) —
  // não em toda edição de quem já está desligado, senão corrigir um salário
  // de um ex-colaborador de 2024 fica bloqueado pelo motivo que ninguém
  // registrou na época. É essa distinção que faz 137 desligados sem motivo
  // (ver seção 3.1 do estudo de Gestão) não voltarem a se repetir daqui pra
  // frente sem travar o cadastro existente.
  const desligamentoMudou =
    data.dataDesligamento instanceof Date &&
    (!(atual.dataDesligamento instanceof Date) ||
      !mesmoDiaUTC(data.dataDesligamento, atual.dataDesligamento));
  if (desligamentoMudou) {
    const motivo = typeof data.motivoDesligamento === "string" ? data.motivoDesligamento : atual.motivoDesligamento;
    if (!motivo) return { ok: false, error: "Informe o motivo do desligamento." };
    // Causa gerencial: mesma régua do motivo (só no momento do desligamento),
    // dispensada na transferência no grupo — a pessoa não saiu.
    const causa = "causaDesligamento" in data ? data.causaDesligamento : atual.causaDesligamento;
    if (!ehTransferencia(motivo) && !causa) {
      return { ok: false, error: "Informe a causa do desligamento." };
    }
    const admissao = data.dataAdmissao instanceof Date ? data.dataAdmissao : atual.dataAdmissao;
    if (!(admissao instanceof Date)) {
      return { ok: false, error: "Informe a data de admissão antes de registrar o desligamento." };
    }
  }

  // Valor fora da lista nunca é gravado (server action é endpoint público);
  // vazio limpa. Transferência não tem causa — limpa junto.
  if ("causaDesligamento" in data && data.causaDesligamento !== null && !ehCausaOuSemRegistro(data.causaDesligamento)) {
    return { ok: false, error: "Causa do desligamento inválida." };
  }
  if ("motivoDesligamento" in data && ehTransferencia(data.motivoDesligamento as string | null)) {
    data.causaDesligamento = null;
  }

  // Motivo trocado no bloco "Vínculo": transferência acha o CNPJ de destino
  // (lib/transferencia.ts); qualquer outro motivo limpa o destino antigo.
  // Só procura quando o motivo MUDOU para transferência (ou ainda não tem
  // destino): o bloco reposta o motivo em todo salvar, e uma correção de
  // salário não pode travar porque a ficha nova foi encerrada depois.
  if ("motivoDesligamento" in data) {
    const motivoNovo = data.motivoDesligamento as string | null;
    if (
      ehTransferencia(motivoNovo) &&
      (motivoNovo !== atual.motivoDesligamento || !atual.transferidoParaEmpresaId)
    ) {
      const r = await destinoDaTransferencia(prisma, atual, await empresasDoGrupoDoUsuario(usuario.id));
      if (!r.ok) return { ok: false, error: r.error };
      data.transferidoParaEmpresaId = r.empresaId;
    } else if (!ehTransferencia(motivoNovo) && atual.transferidoParaEmpresaId) {
      data.transferidoParaEmpresaId = null;
    }
  }

  // Retrato da estrutura da época: só no PRIMEIRO registro da saída (a ficha
  // não tinha data). Corrigir a data de um desligamento já registrado não é o
  // momento da saída — retratar ali gravaria o setor de hoje como se fosse o
  // da época, que é o erro que o retrato existe para evitar.
  const registrandoSaida = desligamentoMudou && !(atual.dataDesligamento instanceof Date);

  // Tipo de contrato (OS 11/11/2026, item 11). Mudou? Valida, ajusta o fim do
  // prazo e registra a movimentação com data efetiva — na mesma transação da
  // ficha, para o histórico nunca contar uma mudança que não gravou.
  let mudancaContrato: { de: string | null; para: string | null; dataEfetiva: Date } | null = null;
  if ("tipoContrato" in data && data.tipoContrato !== atual.tipoContrato) {
    const novo = data.tipoContrato as string | null;
    if (novo !== null && !TIPOS_CONTRATO.some((t) => t.value === novo)) {
      return { ok: false, error: "Tipo de contrato inválido." };
    }
    const comPrazo = novo !== null && (CONTRATOS_POR_PRAZO as readonly string[]).includes(novo);
    if (comPrazo) {
      const fim = "dataFimContrato" in data ? data.dataFimContrato : atual.dataFimContrato;
      if (!(fim instanceof Date)) {
        return {
          ok: false,
          error: `Para ${tipoContratoLabel(novo!)}, informe o fim do contrato (prazo determinado).`,
        };
      }
    } else {
      // CLT por prazo indeterminado (e PJ/outros) não têm fim de prazo: o fim
      // velho do estágio/experiência seguiria gerando pendência de vencimento.
      data.dataFimContrato = null;
    }
    const efetiva = dataDoFormulario(formData.get("dataMudancaContrato")) ?? inicioDoDiaUTC(new Date());
    mudancaContrato = { de: atual.tipoContrato, para: novo, dataEfetiva: efetiva };
  }

  try {
    await prisma.$transaction(async (tx) => {
      await tx.colaborador.update({ where: { id: colaboradorId, empresaId }, data });
      if (registrandoSaida) await gravarRetratoDesligamento(tx, colaboradorId, usuario);
      if (mudancaContrato) {
        const m = mudancaContrato;
        await tx.movimentacao.create({
          data: {
            empresaId,
            colaboradorId,
            tipo: MOVIMENTACAO_MUDANCA_CONTRATO,
            dataEfetiva: m.dataEfetiva,
            motivo: `Tipo de contrato: ${m.de ? tipoContratoLabel(m.de) : "não informado"} → ${
              m.para ? tipoContratoLabel(m.para) : "não informado"
            }`,
            registradoPorId: usuario.id ?? null,
            registradoPorNome: usuario.name ?? null,
          },
        });
      }
    });
  } catch (e) {
    if (violouUnique(e, "Colaborador_empresaId_cpf_key")) {
      return { ok: false, error: "Já existe um colaborador com esse CPF nesta empresa." };
    }
    // Qualquer outro erro aqui virava a mesma mensagem de CPF duplicado —
    // uma falha real de escrita ficava disfarçada de erro de validação e
    // ninguém saberia diferenciar os dois casos no log.
    console.error(`[rh-ficha] falha ao gravar colaborador ${colaboradorId}:`, e);
    throw e;
  }

  const mudancas = diffCampos(atual as unknown as Record<string, unknown>, data);
  if (Object.keys(mudancas).length > 0) {
    await registrarAuditoria({
      empresaId,
      acao: "ATUALIZAR",
      entidade: "Colaborador",
      entidadeId: colaboradorId,
      resumo: `Ficha de ${atual.nome} atualizada (${Object.keys(mudancas).join(", ")}).`,
      detalhes: mudancas,
    });
  }

  revalidatePath(`/rh/${empresaId}/colaboradores/${colaboradorId}`);
  revalidatePath(`/rh/${empresaId}/colaboradores`);
  // Mudança de estrutura sai do cadastro e reaparece em três telas: o
  // organograma, os indicadores por setor e o bloco "Preenchimento da base" na
  // tela inicial. Sem revalidar, o RH corrige o setor e o contador continua
  // dizendo "2 sem setor definido".
  if (data.setorId !== undefined || data.posicaoId !== undefined || data.supervisorId !== undefined) {
    revalidatePath(`/rh/${empresaId}`);
    revalidatePath(`/rh/${empresaId}/organograma`);
    revalidatePath(`/rh/${empresaId}/indicadores`);
  }
  return { ok: true };
}
