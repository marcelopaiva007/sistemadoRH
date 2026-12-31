// Condutor da casa × motorista externo (v1.233.0).
//
// `Condutor` nasceu como extensão do colaborador. Prestador, vigia e motorista
// de terceiro também dirigem carro do grupo, e o cadastro não tinha onde
// guardá-los: ficavam em "observação". Externo é o Condutor SEM colaborador —
// por não ter ficha, não entra em contagem de gente, folha, ponto nem férias.
// O nome sai SEMPRE por aqui, para nenhuma tela supor que há ficha.

/** Trecho de `select` que `nomeDoCondutor` precisa. */
export const SELECT_NOME_CONDUTOR = {
  nomeExterno: true,
  colaborador: { select: { nome: true } },
} as const;

/** Em uso: colaborador ativo ou externo não inativado. */
export const WHERE_CONDUTOR_ATIVO = {
  OR: [{ colaborador: { ativo: true } }, { colaboradorId: null, ativo: true }],
};

export type CondutorComNome = {
  nomeExterno: string | null;
  colaborador: { nome: string } | null;
};

export const nomeDoCondutor = (c: CondutorComNome): string => c.colaborador?.nome ?? c.nomeExterno ?? "—";

export const ehExterno = (c: { colaborador: unknown | null }): boolean => c.colaborador === null;

/** Para listas de escolha: o externo aparece dito como tal. */
export const rotuloDoCondutor = (c: CondutorComNome): string =>
  ehExterno(c) ? `${nomeDoCondutor(c)} (externo)` : nomeDoCondutor(c);

export const porNome = (a: CondutorComNome, b: CondutorComNome) =>
  nomeDoCondutor(a).localeCompare(nomeDoCondutor(b), "pt-BR");
