// Regularização em lote dos desligamentos ANTIGOS (v1.223.0) — a parte pura.
//
// Pedido do CEO (13/12/2026): "essas fichas antigas, a gente não vai ter
// esses dados mais, porque não tinha sistema na época — responda essas fichas
// para concluir essa etapa". Em 26/11/2026 eram 127 saídas incompletas: 70 no
// setor "Demitidos" (sem setor e sem causa) e 57 só sem causa.
//
// Regra: só desligamento ANTERIOR a PRIMEIRO_DESLIGAMENTO_COBRADO (16/08/2026
// — o mesmo corte que o CEO já usa para o checklist de saída: antes dele é
// passivo histórico da importação). Saída posterior continua pendência do RH
// e do gestor, porque a causa ainda é conhecida por alguém.
//
// Nada é inventado:
//   - CAUSA vazia → a que o motivo legal já entrega sem dúvida (pedido de
//     demissão = pedido do colaborador; fim de contrato = fim de contrato;
//     aposentadoria/falecimento = outros — a mesma `causaSugerida` que a tela
//     usa para pré-selecionar); fora disso, "Sem registro (anterior ao
//     sistema)", que aparece nos gráficos como fatia própria.
//   - SETOR "Demitidos"/"Não definido" → deduzido pelo CARGO só quando a
//     resposta é clara: pelo menos 2 pessoas com o mesmo cargo e 60% ou mais
//     delas no mesmo setor (primeiro no mesmo CNPJ, depois no grupo). Sem
//     maioria clara, a ficha continua em "Não definido" nas contas e sai da
//     lista de pendências.
//   - Cada ficha guarda o que foi feito e por quê (`regularizacaoHistorica`).
import { causaDesligamentoLabel, causaSugerida, CAUSA_SEM_REGISTRO, motivoDesligamentoLabel } from "@/lib/constants-dp";
import { ehSetorSemSetor } from "@/lib/retrato-desligamento";
import { ehTransferencia } from "@/lib/transferencia";

export const MIN_PESSOAS_NO_CARGO = 2;

/**
 * Cargos que não são função nenhuma: a importação de 2026 pôs quem já tinha
 * saído no cargo "Demitidos" (além do setor "Demitidos"). Deduzir setor por
 * esse "cargo" é ruído — achava "maioria" entre outras pessoas igualmente sem
 * função (bug da v1.223.0, pego na prévia de 13/12/2026 antes de qualquer
 * gravação). Ficha com cargo assim não tem setor deduzido, e quem tem cargo
 * assim não vota.
 */
export function ehCargoSemCargo(nome: string): boolean {
  return ehSetorSemSetor(nome);
}
export const MIN_PARTICIPACAO_DO_SETOR = 0.6;

export type FichaParaRegularizar = {
  id: string;
  empresaId: string;
  nome: string;
  dataDesligamento: Date;
  motivoDesligamento: string | null;
  causaDesligamento: string | null;
  setorId: string;
  /** O setor em que a ficha CONTA (retrato da época quando houver — `setorParaContas`). */
  setorNome: string;
  posicaoNome: string;
  jaRegularizada: boolean;
};

/** Quem tem setor de verdade — a base da dedução pelo cargo. */
export type ReferenciaDeCargo = { id: string; empresaId: string; posicaoNome: string; setorId: string; setorNome: string };

export type SetorDaEmpresa = { id: string; empresaId: string; nome: string };

export type AcaoDeRegularizacao = {
  id: string;
  empresaId: string;
  nome: string;
  dataDesligamento: Date;
  /** Causa a gravar (null = a ficha já tinha causa). */
  causaNova: string | null;
  causaRotulo: string | null;
  /** Setor a gravar (null = não mexe no setor). */
  setorNovo: { id: string; nome: string } | null;
  /** Estava sem setor e não deu para deduzir: continua "Não definido". */
  setorSemDeducao: boolean;
  /** O que fica gravado na ficha. */
  descricao: string;
};

export type PlanoDeRegularizacao = {
  acoes: AcaoDeRegularizacao[];
  causaPeloMotivo: number;
  causaSemRegistro: number;
  setorDeduzido: number;
  setorSemDeducao: number;
};

const norm = (t: string) =>
  t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

function maioria<T extends { chave: string }>(itens: T[]): { vencedor: T; votos: number; total: number } | null {
  if (itens.length < MIN_PESSOAS_NO_CARGO) return null;
  const contagem = new Map<string, { item: T; n: number }>();
  for (const i of itens) {
    const c = contagem.get(i.chave) ?? { item: i, n: 0 };
    c.n++;
    contagem.set(i.chave, c);
  }
  const [top] = [...contagem.values()].sort((a, b) => b.n - a.n || a.item.chave.localeCompare(b.item.chave));
  if (top.n / itens.length < MIN_PARTICIPACAO_DO_SETOR) return null;
  return { vencedor: top.item, votos: top.n, total: itens.length };
}

/** O setor pelo cargo: primeiro no mesmo CNPJ; sem resposta clara, no grupo (e o setor de mesmo nome tem de existir no CNPJ da ficha). */
export function setorPeloCargo(
  f: Pick<FichaParaRegularizar, "id" | "empresaId" | "posicaoNome">,
  referencias: ReferenciaDeCargo[],
  setores: SetorDaEmpresa[],
): { id: string; nome: string; explicacao: string } | null {
  if (ehCargoSemCargo(f.posicaoNome)) return null;
  const cargo = norm(f.posicaoNome);
  const mesmos = referencias.filter(
    (r) => r.id !== f.id && !ehCargoSemCargo(r.posicaoNome) && norm(r.posicaoNome) === cargo && !ehSetorSemSetor(r.setorNome),
  );

  const doCnpj = maioria(mesmos.filter((r) => r.empresaId === f.empresaId).map((r) => ({ ...r, chave: r.setorId })));
  if (doCnpj) {
    return {
      id: doCnpj.vencedor.setorId,
      nome: doCnpj.vencedor.setorNome,
      explicacao: `${doCnpj.votos} de ${doCnpj.total} pessoas com o cargo ${f.posicaoNome} no mesmo CNPJ estão em ${doCnpj.vencedor.setorNome}`,
    };
  }
  const doGrupo = maioria(mesmos.map((r) => ({ ...r, chave: norm(r.setorNome) })));
  if (doGrupo) {
    const alvo = setores.find((s) => s.empresaId === f.empresaId && norm(s.nome) === doGrupo.vencedor.chave);
    if (alvo) {
      return {
        id: alvo.id,
        nome: alvo.nome,
        explicacao: `${doGrupo.votos} de ${doGrupo.total} pessoas com o cargo ${f.posicaoNome} no grupo estão em ${doGrupo.vencedor.setorNome}`,
      };
    }
  }
  return null;
}

export function planejarRegularizacao(
  fichas: FichaParaRegularizar[],
  referencias: ReferenciaDeCargo[],
  setores: SetorDaEmpresa[],
  corte: Date,
): PlanoDeRegularizacao {
  const acoes: AcaoDeRegularizacao[] = [];
  for (const f of fichas) {
    if (f.jaRegularizada || f.dataDesligamento >= corte || ehTransferencia(f.motivoDesligamento)) continue;
    const semCausa = !f.causaDesligamento;
    const semSetor = ehSetorSemSetor(f.setorNome);
    if (!semCausa && !semSetor) continue;

    const partes: string[] = [];
    let causaNova: string | null = null;
    if (semCausa) {
      const peloMotivo = causaSugerida(f.motivoDesligamento);
      causaNova = peloMotivo || CAUSA_SEM_REGISTRO;
      partes.push(
        peloMotivo
          ? `causa "${causaDesligamentoLabel(peloMotivo)}" pelo motivo legal (${motivoDesligamentoLabel(f.motivoDesligamento)})`
          : `causa "${causaDesligamentoLabel(CAUSA_SEM_REGISTRO)}"`,
      );
    }
    let setorNovo: AcaoDeRegularizacao["setorNovo"] = null;
    let setorSemDeducao = false;
    if (semSetor) {
      const deduzido = setorPeloCargo(f, referencias, setores);
      if (deduzido) {
        setorNovo = { id: deduzido.id, nome: deduzido.nome };
        partes.push(`setor ${deduzido.nome} deduzido pelo cargo (${deduzido.explicacao})`);
      } else {
        setorSemDeducao = true;
        partes.push(
          ehCargoSemCargo(f.posicaoNome)
            ? "setor sem registro — a ficha também não tem cargo registrado"
            : `setor sem registro — sem maioria clara entre quem tem o cargo ${f.posicaoNome}`,
        );
      }
    }
    acoes.push({
      id: f.id,
      empresaId: f.empresaId,
      nome: f.nome,
      dataDesligamento: f.dataDesligamento,
      causaNova,
      causaRotulo: causaNova ? causaDesligamentoLabel(causaNova) : null,
      setorNovo,
      setorSemDeducao,
      descricao: `Desligamento anterior ao sistema, regularizado em lote: ${partes.join("; ")}.`,
    });
  }
  acoes.sort((a, b) => b.dataDesligamento.getTime() - a.dataDesligamento.getTime() || a.nome.localeCompare(b.nome, "pt-BR"));
  return {
    acoes,
    causaPeloMotivo: acoes.filter((a) => a.causaNova && a.causaNova !== CAUSA_SEM_REGISTRO).length,
    causaSemRegistro: acoes.filter((a) => a.causaNova === CAUSA_SEM_REGISTRO).length,
    setorDeduzido: acoes.filter((a) => a.setorNovo).length,
    setorSemDeducao: acoes.filter((a) => a.setorSemDeducao).length,
  };
}
