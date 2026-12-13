// Regularização dos desligamentos antigos (v1.223.0) — a parte que lê e grava.
// As regras moram em lib/desligamentos/regularizacao.ts (puro, testado). A
// gravação SEMPRE recalcula o plano aqui no servidor: o que a tela mostrou na
// prévia é só para a diretoria conferir, nunca a lista do que gravar.
import { prisma, type Cliente } from "@/lib/prisma";
import { PRIMEIRO_DESLIGAMENTO_COBRADO } from "@/lib/constants-dp";
import { setorParaContas } from "@/lib/retrato-desligamento";
import { planejarRegularizacao, type PlanoDeRegularizacao } from "@/lib/desligamentos/regularizacao";

export async function carregarPlanoDeRegularizacao(escopo: string[], cliente: Cliente = prisma): Promise<PlanoDeRegularizacao> {
  if (escopo.length === 0) return { acoes: [], causaPeloMotivo: 0, causaSemRegistro: 0, setorDeduzido: 0, setorSemDeducao: 0 };
  const [desligados, referencias, setores] = await Promise.all([
    cliente.colaborador.findMany({
      where: {
        empresaId: { in: escopo },
        ativo: false,
        dataDesligamento: { lt: PRIMEIRO_DESLIGAMENTO_COBRADO },
        regularizacaoHistoricaEm: null,
      },
      select: {
        id: true,
        empresaId: true,
        nome: true,
        ativo: true,
        dataDesligamento: true,
        motivoDesligamento: true,
        causaDesligamento: true,
        setorId: true,
        setor: { select: { nome: true } },
        posicao: { select: { nome: true } },
        retratoDesligamento: { select: { setorNome: true } },
      },
    }),
    cliente.colaborador.findMany({
      where: { empresaId: { in: escopo } },
      select: { id: true, empresaId: true, setorId: true, setor: { select: { nome: true } }, posicao: { select: { nome: true } } },
    }),
    cliente.setor.findMany({ where: { empresaId: { in: escopo } }, select: { id: true, empresaId: true, nome: true } }),
  ]);
  return planejarRegularizacao(
    desligados.map((d) => ({
      id: d.id,
      empresaId: d.empresaId,
      nome: d.nome,
      dataDesligamento: d.dataDesligamento!,
      motivoDesligamento: d.motivoDesligamento,
      causaDesligamento: d.causaDesligamento,
      setorId: d.setorId,
      setorNome: setorParaContas(d),
      posicaoNome: d.posicao.nome,
      jaRegularizada: false,
    })),
    referencias.map((r) => ({ id: r.id, empresaId: r.empresaId, posicaoNome: r.posicao.nome, setorId: r.setorId, setorNome: r.setor.nome })),
    setores,
    PRIMEIRO_DESLIGAMENTO_COBRADO,
  );
}

export async function aplicarRegularizacao(
  escopo: string[],
  quem: string,
  cliente: Cliente = prisma,
  agora: Date = new Date(),
): Promise<PlanoDeRegularizacao> {
  const plano = await carregarPlanoDeRegularizacao(escopo, cliente);
  for (const a of plano.acoes) {
    // `regularizacaoHistoricaEm: null` no where: se duas pessoas confirmarem ao
    // mesmo tempo, a segunda não regrava a ficha que a primeira já fechou.
    await cliente.colaborador.updateMany({
      where: { id: a.id, regularizacaoHistoricaEm: null },
      data: {
        ...(a.causaNova ? { causaDesligamento: a.causaNova } : {}),
        ...(a.setorNovo ? { setorId: a.setorNovo.id } : {}),
        regularizacaoHistorica: a.descricao,
        regularizacaoHistoricaEm: agora,
        regularizacaoHistoricaPor: quem,
      },
    });
  }
  return plano;
}
