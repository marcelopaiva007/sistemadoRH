"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { NavLateral } from "@/components/padroes/nav-lateral";

// Os grupos são os mesmos 5 blocos do artefato de escopo apresentado à
// diretoria — a tela reflete o plano, em vez de uma lista plana que só cresce
// a cada módulo novo. "Configuração" fica por último, separado: é o que se
// ajusta de vez em quando, não o que se usa todo dia.
type ItemDoMenu = {
  /** Caminho depois de `/rh/<empresaId>/`. Pode ter mais de um pedaço
   *  ("ponto/historico") — as telas do Ponto são sub-rotas desde v1.170.0. */
  slug: string;
  label: string;
  /** Só acende com o caminho EXATO. Necessário na raiz de um módulo que tem
   *  sub-rotas: sem isto, "Presença em tempo real" (`ponto`) ficaria aceso
   *  junto com qualquer tela de dentro do Ponto, porque é prefixo de todas. */
  exato?: boolean;
};

type GrupoDoMenu = { titulo: string; itens: ItemDoMenu[] };

const GRUPOS: GrupoDoMenu[] = [
  {
    titulo: "Ciclo de vida",
    itens: [
      { slug: "colaboradores", label: "Colaboradores" },
      { slug: "organograma", label: "Organograma" },
      { slug: "vagas", label: "Vagas" },
      { slug: "candidatos", label: "Talentos" },
      { slug: "integracoes", label: "Integrações" },
      // "Desligamentos" saiu daqui para "Gestão" em v1.215.0: virou a área do
      // assunto inteiro (meta, custo, setores, gestores) e a lista operacional
      // de saídas é uma aba dela.
    ],
  },
  {
    // O Ponto saiu de dentro de "Departamento pessoal" em v1.170.0 e virou
    // grupo. Motivo: ele deixou de ser UMA tela. Eram sete abas dentro de uma
    // página só — e aba não tem endereço, não entra na busca global, não vira
    // favorito e não se manda por link. Quem precisava do histórico de uma
    // batida tinha que saber que existia uma aba chamada assim; a lateral
    // dizia apenas "Ponto Eletrônico". Cada aba virou tela com caminho
    // próprio, e o menu passou a listá-las.
    titulo: "Ponto eletrônico",
    itens: [
      // A raiz do módulo é prefixo de todas as outras — daí o `exato`.
      { slug: "ponto", label: "Presença em tempo real", exato: true },
      // "Liberação & PIN" e não "Colaboradores": o menu já tem uma entrada com
      // esse nome (a ficha de todo mundo, em Ciclo de vida), e duas iguais
      // obrigariam a clicar para descobrir qual é qual. O rótulo diz o que a
      // tela faz — liberar quem bate ponto e gerar o PIN do app.
      { slug: "ponto/colaboradores", label: "Liberação & PIN" },
      { slug: "ponto/historico", label: "Histórico de marcações" },
      { slug: "ponto/tratamento", label: "Tratamento (PTRP)" },
      // "Jornadas & escalas" com o nome inteiro: "Escalas" sozinho colidiria
      // com a tela de Escalas do Departamento pessoal, logo abaixo, que é
      // outra coisa (a escala publicada do mês).
      { slug: "ponto/jornadas", label: "Jornadas & escalas" },
      { slug: "ponto/relatorios", label: "Relatórios & fiscal (AFD)" },
      { slug: "ponto/configuracoes", label: "Configurações do ponto" },
    ],
  },
  {
    titulo: "Departamento pessoal",
    itens: [
      { slug: "aprovacoes", label: "Aprovações" },
      // A Caixa de documentos saiu daqui em v1.227.1 (pedido do CEO,
      // 14/12/2026): virou item solto logo abaixo do Dashboard — ver
      // `abaixoDoTopo` no fim do arquivo.
      { slug: "contracheques", label: "Contracheques" },
      { slug: "mensagens", label: "Mensagens" },
      { slug: "informativos", label: "Informativos" },
      { slug: "avisos-gestor", label: "Avisos ao gestor" },
      { slug: "vencimentos", label: "Vencimentos" },
      { slug: "ferias", label: "Férias" },
      { slug: "escalas", label: "Escalas" },
      { slug: "beneficios", label: "Benefícios" },
      // Ao lado de Benefícios porque o caso que a criou é o cartão de
      // benefícios — mas a tela serve para notebook, uniforme e crachá igual.
      { slug: "entregas", label: "Entregas" },
      { slug: "folha", label: "Folha" },
      // 26/11/2026. Ao lado da Folha porque é a mesma conversa com o
      // escritório contábil: o prazo legal de cada evento (admissão,
      // desligamento, CAT, afastamento), o CSV e a marcação de enviado.
      { slug: "esocial", label: "Prazos eSocial" },
    ],
  },
  {
    titulo: "Desempenho & desenvolvimento",
    itens: [
      { slug: "avaliacoes", label: "Avaliações" },
      { slug: "metas", label: "Metas & PDI" },
      { slug: "treinamentos", label: "Treinamentos" },
      { slug: "reconhecimento", label: "Reconhecimento" },
      { slug: "pesquisas", label: "Pesquisas" },
      // "Planos de ação" saiu daqui para "Gestão": ele deixou de ser o destino
      // do que sai de uma avaliação e virou o destino de tudo — anomalia de
      // desligamento, span sobrecarregado, férias vencidas. Enquanto morava em
      // "Desempenho", quem chegava pelo Placar ou pela Liderança não achava
      // onde registrar a decisão.
    ],
  },
  {
    titulo: "Saúde & segurança",
    itens: [
      { slug: "conformidade", label: "Conformidade" },
      // ASO vencido saiu das Pendências em 28/09/2026 e virou relatório: é
      // fila de regularização que o RH puxa quando vai agendar exames, não
      // tarefa do dia.
      { slug: "aso", label: "Relatório de ASO" },
      { slug: "acidentes", label: "Acidentes / CAT" },
    ],
  },
  {
    titulo: "Gestão",
    itens: [
      // "Dashboard" e "Painel de clima" eram dois nomes genéricos ao lado do
      // slug `dashboard`, que é OUTRA tela — ninguém acertava qual link abria
      // o quê. Agora cada rótulo diz o recorte: o executivo é do grupo, o de
      // NR-01 é de risco psicossocial.
      { slug: "painel", label: "Painel executivo" },
      { slug: "placar", label: "Placar do grupo" },
      // O zoom seguinte ao Placar: o grupo → o CNPJ → o SETOR. Mesmo motor da
      // seção "Números do setor" que o gestor vê em /rh/meu-setor.
      { slug: "painel-setor", label: "Painel do setor" },
      // A área do assunto (v1.215.0, pedido do CEO): placar da meta anual,
      // custo, setores, gestores e — numa aba — a lista operacional de saídas,
      // que antes morava sozinha em Ciclo de vida.
      { slug: "desligamentos", label: "Desligamentos" },
      // O que o radar de desvio e os detectores de lib/alertas.ts encontram
      // vira cartão aqui, com dono e prazo — sem isso, alerta é ruído que o
      // time aprende a ignorar em um mês.
      { slug: "sinais", label: "Central de Sinais" },
      { slug: "lideranca", label: "Malha de liderança" },
      // A leitura de UMA equipe, pessoa a pessoa (a Malha acima é a estrutura
      // inteira). Tem seletor de setor porque não existe papel de gestor de
      // setor no sistema — o gestor real vê o próprio recorte pelo portal.
      { slug: "time", label: "Meu time" },
      // A tela NÃO mostra clima: escolher uma pesquisa de clima nela não
      // renderiza nada, só devolve um link para Pesquisas. O nome antigo
      // ("Painel de clima") prometia o que ela não entrega — e clima e risco
      // psicossocial são instrumentos diferentes, com obrigação legal
      // diferente. O rótulo passa a ser o da norma.
      { slug: "dashboard", label: "Risco psicossocial (NR-01)" },
      { slug: "planos-acao", label: "Planos de ação" },
      { slug: "relatorios", label: "Relatórios" },
      { slug: "assistente", label: "Assistente" },
    ],
  },
  {
    titulo: "Configuração",
    itens: [
      // "Visão geral" é o hub: um cartão por área com o status real (canal
      // ligado?, horário ajustado?) — o mapa de tudo que se configura.
      { slug: "configuracoes", label: "Visão geral" },
      { slug: "setores", label: "Setores" },
      { slug: "posicoes", label: "Cargos" },
      // Estrutura é a única entrada aqui que configura o GRUPO, não a empresa
      // aberta. Fica neste grupo mesmo assim porque é onde se procura por ela.
      { slug: "estrutura", label: "Marcas & CNPJs" },
      { slug: "canais", label: "Canais de envio" },
      { slug: "lembretes", label: "Lembretes" },
      { slug: "tipos-beneficio", label: "Tipos de benefício" },
      { slug: "catalogos", label: "Catálogos" },
    ],
  },
  {
    // Importações e Auditoria moravam em "Configuração", mas não configuram
    // nada: uma é ferramenta de carga de dados, a outra é trilha de leitura.
    // Separadas para "Configuração" dizer só o que de fato se ajusta.
    titulo: "Administração",
    itens: [
      { slug: "importacoes", label: "Importações" },
      { slug: "auditoria", label: "Auditoria" },
      // "Papéis e permissões" saiu daqui em 26/08/2026: o cadastro de acesso é
      // ÚNICO e dos dois sistemas. Desde a v1.188.0 mora na área de
      // administração (/admin, só MASTER). A rota antiga redireciona para
      // /admin/perfis.
    ],
  },
];

/**
 * slug → rótulo do módulo, derivado dos MESMOS GRUPOS que desenham o menu.
 *
 * A trilha (components/trilha.tsx) lê daqui em vez de manter uma segunda
 * lista: nomear o módulo em dois lugares garante que um dia o menu diga
 * "Talentos" e a trilha diga "Candidatos" — o slug é o mesmo, o usuário é que
 * fica sem saber se está na mesma tela.
 */
/** As telas do módulo, para a busca global (components/busca-global.tsx). */
// A Caixa de documentos é item solto (fora dos grupos) desde v1.227.1 — entra
// à mão aqui e na trilha para continuar achável na busca.
const CAIXA_DOCUMENTOS = { slug: "caixa-documentos", label: "Caixa de documentos" };

export const TELAS_RH = [
  { ...CAIXA_DOCUMENTOS, grupo: "Início" },
  ...GRUPOS.flatMap((g) => g.itens.map((i) => ({ slug: i.slug, label: i.label, grupo: g.titulo }))),
];

export const ROTULO_DO_MODULO: Record<string, string> = {
  [CAIXA_DOCUMENTOS.slug]: CAIXA_DOCUMENTOS.label,
  ...Object.fromEntries(GRUPOS.flatMap(g => g.itens.map(i => [i.slug, i.label]))),
  // A trilha (components/trilha.tsx) resolve o módulo pelo PRIMEIRO pedaço do
  // caminho, e o módulo em `/ponto/...` é o Ponto inteiro — não a primeira
  // tela dele. Sem este ajuste, a trilha de qualquer tela de ponto diria
  // "Presença em tempo real", que é o rótulo do item de slug `ponto`.
  ponto: "Ponto Eletrônico",
};

// O layout monta este menu DUAS vezes — a lateral do computador e a barra do
// celular (a que não cabe fica só escondida por CSS, mas monta igual). Cada
// cópia buscava os contadores por conta própria: o dobro de chamadas, cada
// uma passando por login e escopo no servidor. A segunda cópia agora pega
// carona na busca da primeira — a mesma resposta, se pedida em até 1 s (as duas cópias montam no
// mesmo instante; mais que isso atrasaria o badge que cai quando o RH
// responde uma mensagem e troca de tela).
const CARONA_MS = 1_000;
const buscasRecentes = new Map<string, { quando: number; resposta: Promise<unknown> }>();

function buscarComCarona<T>(url: string): Promise<T | null> {
  const agora = Date.now();
  const recente = buscasRecentes.get(url);
  if (recente && agora - recente.quando < CARONA_MS) return recente.resposta as Promise<T | null>;
  const resposta = fetch(url)
    .then((r) => (r.ok ? (r.json() as Promise<T>) : null))
    .catch(() => null);
  buscasRecentes.set(url, { quando: agora, resposta });
  return resposta;
}

export function RHEmpresaNav({ empresaId }: { empresaId: string }) {
  const pathname = usePathname();
  const base = `/rh/${empresaId}`;

  // Badge de "Mensagens": quantas do Fale com o RH ainda estão sem resposta.
  // Busca da API (não vem de prop do layout: o layout não re-renderiza a cada
  // navegação, e o número congelaria no primeiro carregamento). Reconsulta a
  // cada troca de tela — quem responde uma mensagem e navega vê o badge cair
  // na hora — e a cada minuto parado, para mensagem nova aparecer sem F5.
  const [mensagensAbertas, setMensagensAbertas] = useState(0);
  useEffect(() => {
    let ativo = true;
    const buscar = async () => {
      const dados = await buscarComCarona<{ abertas?: number }>(
        `/api/rh/${empresaId}/mensagens-abertas`,
      );
      // Rede falhou (`null`): mantém o último número conhecido em vez de
      // zerar — um badge que pisca para 0 a cada oscilação diria "tudo
      // respondido" sem ser verdade.
      if (ativo && dados) setMensagensAbertas(dados.abertas ?? 0);
    };
    buscar();
    const intervalo = setInterval(buscar, 60_000);
    return () => {
      ativo = false;
      clearInterval(intervalo);
    };
  }, [empresaId, pathname]);

  // Contador de "Pendências" no topo da lateral (v1.155.0): UMA busca por CNPJ
  // aberto, sem polling e sem depender da rota — são ~27 consultas agrupadas
  // (lib/pendencias.ts), e a tela de Pendências continua sendo a verdade.
  const [totalPendencias, setTotalPendencias] = useState<number | null>(null);
  useEffect(() => {
    let ativo = true;
    buscarComCarona<{ total?: number }>(`/api/rh/${empresaId}/pendencias-total`).then((d) => {
      if (ativo && d && typeof d.total === "number") setTotalPendencias(d.total);
    });
    return () => {
      ativo = false;
    };
  }, [empresaId]);

  const grupos = GRUPOS.map((grupo) => ({
    titulo: grupo.titulo,
    itens: grupo.itens.map((item) => ({
      href: `${base}/${item.slug}`,
      label: item.label,
      exato: item.exato,
      badge:
        item.slug === "mensagens" && mensagensAbertas > 0 ? (
          // Contador, não pontinho: o RH decide se abre agora pela quantidade.
          // Vermelho porque há uma pessoa esperando do outro lado — mesma
          // régua do grupo DECIDIR das pendências. O `title` declara o
          // escopo: este número é de TODAS as empresas que o usuário enxerga
          // (o mesmo da tela que abre ao clicar), enquanto o contador de
          // Pendências acima soma só o CNPJ aberto — os dois podem diferir
          // sem estar errados.
          <span
            title={`${mensagensAbertas} sem resposta em todas as empresas que você enxerga — o contador de Pendências soma só este CNPJ.`}
            className="ml-auto shrink-0 bg-primary px-1.5 py-0.5 text-[10px] leading-none font-bold tabular-nums text-primary-foreground"
          >
            {mensagensAbertas}
          </span>
        ) : undefined,
    })),
  }));

  return (
    <NavLateral
      topo={{ href: base, label: "Pendências", exato: true, contador: totalPendencias }}
      // Dashboard (v1.227.0, pedido do CEO): logo abaixo de Pendências, com o
      // mesmo peso — é a leitura de um minuto, não mais uma tela de Gestão.
      // Caixa de documentos (v1.227.1, pedido do CEO em 14/12/2026): item
      // solto logo abaixo do Dashboard, fora de Departamento pessoal — é por
      // onde se incluem os documentos (contracheques, ASOs, atestados) que a
      // IA encaminha. A fila "Para conferir" também conta em Pendências.
      abaixoDoTopo={[
        { href: `${base}/dashboard-geral`, label: "Dashboard" },
        { href: `${base}/${CAIXA_DOCUMENTOS.slug}`, label: CAIXA_DOCUMENTOS.label },
      ]}
      grupos={grupos}
    />
  );
}
