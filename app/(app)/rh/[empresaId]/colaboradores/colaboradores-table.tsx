"use client";

import { useActionState, useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useFiltroEmpresas } from "../filtro-empresas";
import { toast } from "sonner";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Briefcase,
  Building2,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Mail,
  Pencil,
  Plus,
  Send,
  Users,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { BarraDeFiltros, CLASSE_RECORTE, Segmentado } from "@/components/padroes/barra-de-filtros";
import { BarraDeSelecao } from "@/components/padroes/barra-de-selecao";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { createColaborador, updateColaborador } from "@/lib/actions/rh-colaboradores";
import { AtivarDesativarButton } from "./ativar-desativar-button";
import { CobrarCadastroButton } from "./cobrar-cadastro-button";
import { AlertaDuplicados } from "./alerta-duplicados";
import type { ConflitoEmailExterno } from "@/lib/colaborador-email";
import { ConferirCpfs } from "./conferir-cpfs";
import { formatarCpf, mascararCpf } from "@/lib/cpf";
import { telefoneCasaBusca } from "@/lib/telefone";
import { ehBaldeSemEstrutura } from "@/lib/estrutura-pendente";
import type { ActionResult } from "@/lib/constants";
import { TIPOS_CONTRATO, CONTRATOS_POR_PRAZO } from "@/lib/constants-dp";
import { cn } from "@/lib/utils";
import { AjudaDaTela } from "@/components/ajuda-da-tela";

// Rótulos das lacunas — os mesmos textos do bloco na tela inicial, para quem
// clica reconhecer onde chegou.
const ROTULO_LACUNA: Record<string, string> = {
  salario: "sem salário na ficha",
  admissao: "sem data de admissão",
  setor: "sem setor definido",
  cargo: "sem cargo definido",
  cpf: "sem CPF",
  telegram: "sem Telegram vinculado",
  ferias: "sem nenhuma férias registrada",
  desligamento_data: "sem data de desligamento",
  desligamento_motivo: "sem motivo de desligamento",
  incompleto: "com cadastro incompleto",
  disciplinar: "com advertência ou suspensão sem assinatura colhida",
};

function temLacuna(
  c: {
    semSalario: boolean;
    semAdmissao: boolean;
    semFerias: boolean;
    cpf: string | null;
    telegramChatId: string | null;
    setor: { nome: string };
    posicao: { nome: string };
    semDataDesligamento?: boolean;
    semMotivoDesligamento?: boolean;
    semCadastroCompleto: boolean;
    comDisciplinarPendente: boolean;
  },
  chave: string,
): boolean {
  switch (chave) {
    case "salario": return c.semSalario;
    case "admissao": return c.semAdmissao;
    case "ferias": return c.semFerias;
    case "cpf": return !c.cpf;
    case "telegram": return !c.telegramChatId;
    // "Não definido" OU o arquivo "Demitidos" — a MESMA lista que conta a
    // lacuna na tela inicial e o cartão das Pendências. Olhar só "Não
    // definido" aqui fazia o cartão dizer "1 sem setor definido" e o clique
    // abrir a lista vazia (ativo esquecido em "Demitidos", 28/09/2026).
    case "setor": return ehBaldeSemEstrutura(c.setor.nome);
    case "cargo": return ehBaldeSemEstrutura(c.posicao.nome);
    // Só fazem sentido dentro de `?status=inativos` — todo ativo "não tem"
    // data/motivo de desligamento por definição, e sem o filtro de status a
    // lista inteira apareceria como lacuna.
    case "desligamento_data": return Boolean(c.semDataDesligamento);
    case "desligamento_motivo": return Boolean(c.semMotivoDesligamento);
    // Booleano montado no servidor (colaboradores/page.tsx) com a mesma função
    // que conta o cartão: `cadastroIncompleto` de lib/pendencias.ts. RG,
    // endereço e banco não chegam neste componente.
    case "incompleto": return c.semCadastroCompleto;
    // Destino do cartão "Disciplinar sem assinatura" (tela de Pendências): a
    // ocorrência mora no card Disciplinar da ficha, sem tela de lista própria,
    // e o cartão abria a lista COMPLETA de colaboradores — o número dizia "3"
    // e nada apontava quem eram os 3.
    case "disciplinar": return c.comDisciplinarPendente;
    // Chave desconhecida esconde todo mundo, em vez de mostrar todo mundo.
    // Era o contrário, e foi assim que um cartão novo apontando para uma chave
    // sem `case` foi parar em revisão parecendo funcionar: ele abria a lista
    // COMPLETA, e lista completa é indistinguível de "filtro que não filtra
    // nada". Lista vazia dói na hora, que é quando ainda dá para consertar.
    default: return false;
  }
}

type Setor = { id: string; nome: string; empresaId: string };
type Posicao = { id: string; nome: string; empresaId: string };
// Só o que esta tela realmente usa. A página monta este objeto com `select`
// explícito: nada de salário, dados bancários, PIX, RG ou endereço trafega até
// aqui — este componente roda no navegador, e tudo que chega nele vai junto no
// HTML, visível para quem abrir a página.
type Colaborador = {
  id: string;
  nome: string;
  cpf: string | null;
  email: string | null;
  telefone: string | null;
  telegramChatId: string | null;
  /** O Telegram recusou a última mensagem — bot bloqueado ou chat apagado. */
  telegramInvalidoEm?: Date | null;
  supervisorId: string | null;
  // O filtro ?lacuna= só precisa saber SE falta, não o valor. O salário fica no
  // servidor; vem apenas o booleano.
  semSalario: boolean;
  semAdmissao: boolean;
  semFerias: boolean;
  semDataDesligamento: boolean;
  semMotivoDesligamento: boolean;
  /** Encerrada por transferência para outro CNPJ do grupo. */
  transferido: boolean;
  semCadastroCompleto: boolean;
  comDisciplinarPendente: boolean;
  gerente: boolean;
  ativo: boolean;
  empresaId: string;
  setorId: string;
  setor: { nome: string };
  posicaoId: string;
  posicao: { nome: string };
};

const initialState: ActionResult = { ok: true };

// 20 linhas por página — melhor navegabilidade sem muito scroll.
const POR_PAGINA = 20;


type CampoOrdenavel = "nome" | "setor" | "posicao";

/** Cabeçalho que ordena ao ser clicado, com a seta indicando o sentido. */
function ColunaOrdenavel({
  campo,
  rotulo,
  ordem,
  aoOrdenar,
}: {
  campo: CampoOrdenavel;
  rotulo: string;
  ordem: { campo: CampoOrdenavel; desc: boolean };
  aoOrdenar: (c: CampoOrdenavel) => void;
}) {
  const ativa = ordem.campo === campo;
  return (
    // aria-sort vai no CABEÇALHO, não no botão: quem carrega o papel de
    // columnheader é o <th>. No botão o atributo é ignorado — o leitor de
    // tela anunciaria a coluna sem dizer que ela ordena.
    <TableHead aria-sort={ativa ? (ordem.desc ? "descending" : "ascending") : "none"}>
      <button
        type="button"
        onClick={() => aoOrdenar(campo)}
        className="inline-flex items-center gap-1 transition-colors hover:text-primary"
      >
        {rotulo}
        {ativa ? (
          ordem.desc ? (
            <ArrowDown className="size-3.5" />
          ) : (
            <ArrowUp className="size-3.5" />
          )
        ) : (
          <ArrowUpDown className="size-3.5 opacity-40" />
        )}
      </button>
    </TableHead>
  );
}

/**
 * CPF mascarado por padrão, revelado por gesto.
 *
 * O portal do colaborador já mascarava; esta listagem mostrava o número
 * inteiro — e é ela que abre com 208 pessoas de uma vez. Quem procura uma
 * pessoa não precisa ver o CPF de todas as outras no caminho.
 *
 * O estado é POR LINHA de propósito: revelar uma não revela as demais, então
 * a tela nunca volta a exibir a lista completa de números.
 */
function CelulaCpf({ cpf }: { cpf: string | null }) {
  const [revelado, setRevelado] = useState(false);

  if (!cpf) return <span className="text-muted-foreground">—</span>;

  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="tabular-nums">{revelado ? formatarCpf(cpf) : mascararCpf(cpf)}</span>
      <button
        type="button"
        onClick={() => setRevelado((v) => !v)}
        className="text-muted-foreground transition-colors hover:text-foreground"
        aria-label={revelado ? "Ocultar CPF" : "Revelar CPF"}
        title={revelado ? "Ocultar" : "Revelar para conferir com o documento"}
      >
        {revelado ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
      </button>
    </span>
  );
}

// A importação do Elleven trouxe setor literalmente chamado "Não definido".
// Ele não é um setor — é a ausência de um. Exibir como texto normal faz
// parecer cadastro completo; como etiqueta, fica claro que falta preencher.
const SETOR_AUSENTE = "não definido";

function CelulaSetor({ nome }: { nome: string }) {
  if (nome.trim().toLowerCase() === SETOR_AUSENTE) {
    return (
      <Badge variant="outline" className="text-muted-foreground font-normal">
        Setor pendente
      </Badge>
    );
  }
  return <>{nome}</>;
}

/**
 * Bolinha com as iniciais — funciona como avatar quando não há foto.
 *
 * Usa as duas primeiras letras do primeiro nome (ex: "Adriano Almino de
 * Oliveira" → AD). Cor de fundo vem de um hash do id pra cada pessoa cair
 * numa cor consistente entre reloads sem precisar persistir nada.
 */
function AvatarIniciais({ nome, id, ativo }: { nome: string; id: string; ativo: boolean }) {
  const partes = nome.trim().split(/\s+/);
  const iniciais = (partes[0]?.[0] ?? "") + (partes.length > 1 ? partes[partes.length - 1][0] : "");
  const codigo = [...id].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const cores = [
    "bg-card text-foreground",
    "bg-card text-success",
    "bg-card text-foreground",
    "bg-card text-muted-foreground",
    "bg-accent text-destructive",
    "bg-card text-foreground",
    "bg-card text-success",
    "bg-fuchsia-100 text-fuchsia-700",
  ];
  const cor = cores[codigo % cores.length];
  return (
    <Avatar size="sm" className={cn(ativo ? "" : "grayscale opacity-60", "")}>
      <AvatarFallback className={cn("text-[10px] font-semibold", cor)}>
        {iniciais.toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}

/** Chip de status com bolinha colorida — mais legível que badge sólido. */
function ChipStatus({ ativo, transferido = false }: { ativo: boolean; transferido?: boolean }) {
  return (
    <span
      title={transferido ? "Ficha encerrada: a pessoa foi para outro CNPJ do grupo" : undefined}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset",
        ativo
          ? "bg-card text-success ring-success"
          : transferido
            ? "bg-card text-primary ring-primary/40"
            : "bg-card text-muted-foreground ring-border",
      )}
    >
      <span
        className={cn(
          "size-1.5 rounded-full",
          ativo ? "bg-success" : transferido ? "bg-primary" : "bg-muted-foreground",
        )}
      />
      {ativo ? "Ativo" : transferido ? "Transferido" : "Inativo"}
    </span>
  );
}

/** KPI compacto pro cabeçalho — número grande, rótulo discreto. */
function Kpi({
  rotulo,
  valor,
  icone: Icone,
  tom,
}: {
  rotulo: string;
  valor: number | string;
  icone: React.ComponentType<{ className?: string }>;
  tom?: "primary" | "warning" | "muted";
}) {
  const cores =
    tom === "warning"
      ? "bg-card text-muted-foreground ring-border"
      : tom === "muted"
        ? "bg-card text-muted-foreground ring-border"
        : "bg-primary/10 text-primary ring-primary/20";
  return (
    <div className="flex items-center gap-3 rounded-lg border bg-card px-3 py-2.5 shadow-xs">
      <span
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-md ring-1 ring-inset",
          cores,
        )}
      >
        <Icone className="size-4" />
      </span>
      <div className="min-w-0 leading-tight">
        <p className="truncate text-xs text-muted-foreground">{rotulo}</p>
        <p className="text-lg font-semibold tabular-nums">{valor}</p>
      </div>
    </div>
  );
}

export function ColaboradoresTable({
  empresaId,
  empresasDoEscopo,
  colaboradores,
  conflitosEmailExternos = [],
  setores,
  posicoes,
  marcaPorEmpresa,
  desligadosAntigosOcultos = 0,
}: {
  empresaId: string;
  // Era `empresasDoUsuario` (tudo que a pessoa enxerga) até 10/08/2026; o
  // servidor agora manda só a MARCA do caminho, já cruzada com ?empresas=.
  empresasDoEscopo: string[];
  colaboradores: Colaborador[];
  conflitosEmailExternos?: ConflitoEmailExterno[];
  setores: Setor[];
  posicoes: Posicao[];
  marcaPorEmpresa: Record<string, string>;
  // Desligados há mais de um ano que o servidor deixou de fora (26/11/2026).
  // Zero quando a lista veio inteira (?desligados=todos, ?status=inativos ou
  // ?lacuna=).
  desligadosAntigosOcultos?: number;
}) {
  // Aplicar filtro de marcas/empresas selecionadas
  const empresasSelecionadas = useFiltroEmpresas(empresasDoEscopo);
  // Estado DERIVADO do filtro: useMemo, não useState + useEffect.
  // A forma anterior (setState dentro de effect) dispara render em cascata — o
  // lint barra, e com razão: foi essa mesma forma que congelou esta tela em
  // 31/07/2026, quando o retorno do hook mudava de identidade a cada render e
  // realimentava o efeito.
  const colaboradoresFiltrados = useMemo(
    () => colaboradores.filter((c) => empresasSelecionadas.includes(c.empresaId)),
    [colaboradores, empresasSelecionadas],
  );
  const setoresFiltrados = useMemo(
    () => setores.filter((s) => empresasSelecionadas.includes(s.empresaId)),
    [setores, empresasSelecionadas],
  );
  const posicoesFiltradas = useMemo(
    () => posicoes.filter((p) => empresasSelecionadas.includes(p.empresaId)),
    [posicoes, empresasSelecionadas],
  );

  // Listas do FORMULÁRIO de novo/editar: só a marca da empresa-alvo. O
  // catálogo de setores/cargos foi unificado por marca e o servidor valida
  // nesse escopo — oferecer outra marca aqui (um ADMIN enxerga todas) faria a
  // tela mostrar uma escolha que o Salvar recusa. Os filtros da TABELA acima
  // continuam com o recorte inteiro: filtrar pode cruzar marcas, salvar não.
  const listasDaMarca = (alvoEmpresaId: string) => {
    const marca = marcaPorEmpresa[alvoEmpresaId];
    return {
      setores: setores.filter((s) => marcaPorEmpresa[s.empresaId] === marca),
      posicoes: posicoes.filter((p) => marcaPorEmpresa[p.empresaId] === marca),
      lideres: colaboradores.filter((c) => marcaPorEmpresa[c.empresaId] === marca),
    };
  };
  const [createOpen, setCreateOpen] = useState(false);
  const [editColaborador, setEditColaborador] = useState<Colaborador | null>(null);
  const [busca, setBusca] = useState("");
  const [filtroSetor, setFiltroSetor] = useState("todos");
  const [filtroPosicao, setFiltroPosicao] = useState("todos");
  // ?status= vem do bloco "Lacunas dos desligados": sem ele, o filtro padrão
  // "ativos" esconderia a lista inteira que o link prometeu abrir — todo
  // desligado ficaria fora antes mesmo da lacuna entrar em jogo.
  const statusDaUrl = useSearchParams().get("status");
  const [filtroStatus, setFiltroStatus] = useState(
    statusDaUrl === "inativos" ? "inativos" : "ativos",
  );

  // ?lacuna= vem do bloco "Preenchimento da base" da tela inicial: o número
  // ali vira esta lista, já isolada em quem tem o campo vazio. Sem isto o
  // bloco apontava o problema e escondia quem era.
  const lacuna = useSearchParams().get("lacuna");
  const empresasNaUrl = useSearchParams().get("empresas");
  // Mesmo recorte de CNPJ, só pedindo os desligados antigos de volta — e, se
  // a pessoa já estava em "Inativos", volta nele (o ?status= é lido acima).
  const hrefComDesligadosAntigos = `/rh/${empresaId}/colaboradores?${new URLSearchParams({
    ...(empresasNaUrl ? { empresas: empresasNaUrl } : {}),
    ...(filtroStatus === "inativos" ? { status: "inativos" } : {}),
    desligados: "todos",
  }).toString()}`;
  const [ordem, setOrdem] = useState<{ campo: CampoOrdenavel; desc: boolean }>({
    campo: "nome",
    desc: false,
  });
  const [pagina, setPagina] = useState(1);

  const totais = useMemo(() => {
    const ativos = colaboradoresFiltrados.filter((c) => c.ativo).length;
    const telegram = colaboradoresFiltrados.filter((c) => c.ativo && c.telegramChatId && !c.telegramInvalidoEm).length;
    const semSetor = colaboradoresFiltrados.filter(
      (c) => c.ativo && ehBaldeSemEstrutura(c.setor.nome),
    ).length;
    return { total: colaboradoresFiltrados.length, ativos, telegram, semSetor };
  }, [colaboradoresFiltrados]);

  const casaComBusca = useCallback(
    (c: Colaborador) => {
      const termo = busca.trim().toLowerCase();
      if (!termo) return true;
      const termoDigitos = termo.replace(/\D/g, "");
      return (
        c.nome.toLowerCase().includes(termo) ||
        Boolean(termoDigitos && c.cpf?.includes(termoDigitos)) ||
        // Telefone entra na busca porque é a pergunta que o RH faz quando o bot
        // recusa um vínculo: "esse número está cadastrado em outra ficha?". O
        // alerta de duplicatas já respondia parte disso, mas só entre ativos —
        // e número velho costuma ficar preso exatamente numa ficha desligada.
        // Mínimo de 4 dígitos: "8" casaria com meia empresa.
        Boolean(termoDigitos.length >= 4 && telefoneCasaBusca(c.telefone, termoDigitos)) ||
        Boolean(c.email?.toLowerCase().includes(termo)) ||
        c.setor.nome.toLowerCase().includes(termo) ||
        c.posicao.nome.toLowerCase().includes(termo)
      );
    },
    [busca],
  );

  const filtrados = useMemo(() => {
    const lista = colaboradoresFiltrados.filter((c) => {
      if (filtroStatus === "ativos" && !c.ativo) return false;
      if (filtroStatus === "inativos" && c.ativo) return false;
      if (filtroSetor !== "todos" && c.setorId !== filtroSetor) return false;
      if (filtroPosicao !== "todos" && c.posicaoId !== filtroPosicao) return false;
      if (lacuna && !temLacuna(c, lacuna)) return false;
      return casaComBusca(c);
    });

    // localeCompare com "pt-BR": sem isso, "Ávila" cairia depois de "Zuza",
    // porque a ordenação padrão compara o código do caractere acentuado.
    const valor = (c: Colaborador) =>
      ordem.campo === "nome" ? c.nome : ordem.campo === "setor" ? c.setor.nome : c.posicao.nome;
    return [...lista].sort((a, b) => {
      const r = valor(a).localeCompare(valor(b), "pt-BR", { sensitivity: "base" });
      return ordem.desc ? -r : r;
    });
  }, [colaboradoresFiltrados, casaComBusca, filtroSetor, filtroPosicao, filtroStatus, ordem, lacuna]);

  // Quantos casam com a busca mas o filtro de status está escondendo.
  //
  // Silêncio é a pior resposta possível aqui: quem digita um telefone está
  // perguntando "esse número está em outra ficha?", e uma lista vazia por causa
  // do filtro padrão ("ativos") responde "não" quando a resposta é "sim, na
  // ficha de um desligado". O aviso só aparece quando existe alguém escondido.
  const escondidosPeloStatus = useMemo(() => {
    if (!busca.trim() || filtroStatus === "todos") return 0;
    return colaboradoresFiltrados.filter((c) => {
      if (filtroStatus === "ativos" ? c.ativo : !c.ativo) return false;
      if (filtroSetor !== "todos" && c.setorId !== filtroSetor) return false;
      if (filtroPosicao !== "todos" && c.posicaoId !== filtroPosicao) return false;
      if (lacuna && !temLacuna(c, lacuna)) return false;
      return casaComBusca(c);
    }).length;
  }, [colaboradoresFiltrados, casaComBusca, busca, filtroSetor, filtroPosicao, filtroStatus, lacuna]);

  const totalPaginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  // Mudar filtro pode encolher a lista para menos páginas do que a atual;
  // sem isso a tela ficaria vazia sem explicação.
  const paginaAtual = Math.min(pagina, totalPaginas);
  const visiveis = filtrados.slice((paginaAtual - 1) * POR_PAGINA, paginaAtual * POR_PAGINA);

  // Seleção para a cobrança de cadastro em lote. Guarda IDs, não índices: a
  // ordenação e a paginação reordenam a lista embaixo do usuário, e índice
  // sobrevivente de uma ordenação anterior selecionaria outra pessoa.
  //
  // A seleção NÃO é limpa ao trocar de página de propósito — montar um lote de
  // 30 pessoas que caem em três páginas é exatamente o caso de uso. Quem quiser
  // zerar tem o botão na barra.
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());

  const alternarUm = (id: string) =>
    setSelecionados((atual) => {
      const proximo = new Set(atual);
      if (!proximo.delete(id)) proximo.add(id);
      return proximo;
    });

  const todosVisiveisMarcados = visiveis.length > 0 && visiveis.every((c) => selecionados.has(c.id));

  const alternarTodosVisiveis = () =>
    setSelecionados((atual) => {
      const proximo = new Set(atual);
      // "Todos" é sempre "todos DESTA página", nunca a base inteira: marcar 800
      // pessoas com um clique e mandar mensagem para elas não pode ser um
      // acidente de meio segundo.
      if (todosVisiveisMarcados) visiveis.forEach((c) => proximo.delete(c.id));
      else visiveis.forEach((c) => proximo.add(c.id));
      return proximo;
    });

  // Aviso honesto na barra: quem não tem canal vai ser recusado no envio, e é
  // melhor dizer antes do clique do que depois, num toast de erro.
  const selecionadosSemCanal = colaboradores.filter(
    (c) => selecionados.has(c.id) && !c.telegramChatId && !c.email,
  ).length;

  const aoOrdenar = (campo: CampoOrdenavel) => {
    setOrdem((o) => (o.campo === campo ? { campo, desc: !o.desc } : { campo, desc: false }));
    setPagina(1);
  };
  const aoFiltrar = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPagina(1);
  };

  const temFiltro =
    busca.trim() !== "" ||
    filtroSetor !== "todos" ||
    filtroPosicao !== "todos" ||
    filtroStatus !== "ativos";

  function limparFiltros() {
    setBusca("");
    setFiltroSetor("todos");
    setFiltroPosicao("todos");
    setFiltroStatus("ativos");
    setPagina(1);
  }

  // Criação sempre grava na empresa da rota; edição, na empresa do próprio
  // colaborador (que pode ser de outra marca para quem enxerga o grupo todo).
  const listasCriacao = listasDaMarca(empresaId);
  const listasEdicao = editColaborador ? listasDaMarca(editColaborador.empresaId) : null;

  return (
    <div className="space-y-4">
      <AlertaDuplicados
        empresaId={empresaId}
        colaboradores={colaboradores}
        conflitosEmailExternos={conflitosEmailExternos}
      />
      <ConferirCpfs empresaId={empresaId} colaboradores={colaboradores} />

      {/* Cabeçalho com identidade visual e KPIs — responde "quantos são" e
          "tem pendência grave" sem precisar entrar na tabela. */}
      <div className="bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="flex items-center gap-2">
                <Users className="size-5 text-primary" />
                Equipe
              </h1>
              <AjudaDaTela modulo="colaboradores" />
            </div>
            {/* "no recorte atual", nunca "na empresa atual": aberta pelo menu,
                esta tela soma TUDO que o usuário enxerga (para ADMIN, o grupo
                inteiro) — dizer "empresa" fazia o KPI de Telegram parecer
                errado contra o painel da marca, quando só o universo mudou. */}
            <p className="text-sm text-muted-foreground">
              {totais.ativos} ativo{totais.ativos === 1 ? "" : "s"} de {totais.total} cadastrado
              {totais.total === 1 ? "" : "s"} no recorte atual (
              {empresasSelecionadas.length === 1
                ? "1 CNPJ"
                : `${empresasSelecionadas.length} CNPJs`}
              ).
            </p>
          </div>
          <Dialog open={createOpen} onOpenChange={setCreateOpen}>
            <DialogTrigger render={<Button />}>
              <Plus className="size-4" />
              Novo Colaborador
            </DialogTrigger>
            <DialogContent>
              <ColaboradorForm
                action={createColaborador.bind(null, empresaId)}
                title="Novo Colaborador"
                setores={listasCriacao.setores}
                posicoes={listasCriacao.posicoes}
                candidatosSupervisor={listasCriacao.lideres}
                onSuccess={() => setCreateOpen(false)}
              />
            </DialogContent>
          </Dialog>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
          <Kpi rotulo="Total cadastrados" valor={totais.total} icone={Users} />
          <Kpi rotulo="Ativos" valor={totais.ativos} icone={Briefcase} />
          <Kpi
            rotulo="Telegram vinculado"
            valor={`${totais.telegram}/${totais.ativos}`}
            icone={Send}
          />
          <Kpi
            rotulo="Setor pendente"
            valor={totais.semSetor}
            icone={Building2}
            tom={totais.semSetor > 0 ? "warning" : "muted"}
          />
        </div>
      </div>

      {/* Filtros numa faixa separada — barra de busca em destaque, secundários
          em selects compactos; tudo num bloco que se lê como "filtre aqui". */}
      {/* Chegou pelo bloco "Preenchimento da base": diz em que lista a pessoa
          caiu e como sair dela — sem isso o filtro fica invisível e a lista
          parece só estar faltando gente. */}
      {lacuna && (
        <div className="flex flex-wrap items-center justify-between gap-2 bg-accent px-3 py-2 text-sm text-accent-foreground">
          <span>
            Mostrando apenas quem está{" "}
            <strong>{ROTULO_LACUNA[lacuna] ?? lacuna}</strong> —{" "}
            <span className="tabular-nums">{filtrados.length}</span>{" "}
            {filtrados.length === 1 ? "pessoa" : "pessoas"}.
          </span>
          {/* Mantém o ?empresas= — "Ver todos" tira o filtro de LACUNA, não o
              recorte de CNPJ; sem isso o clique também trocava o universo
              (marca → tudo que o usuário enxerga) sem avisar. */}
          <Link
            href={
              empresasNaUrl
                ? `/rh/${empresaId}/colaboradores?empresas=${empresasNaUrl}`
                : `/rh/${empresaId}/colaboradores`
            }
            className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            Ver todos
          </Link>
        </div>
      )}

      <BarraDeFiltros
        busca={{
          valor: busca,
          aoMudar: (v) => {
            setBusca(v);
            setPagina(1);
          },
          placeholder: "Buscar por nome, CPF, telefone, e-mail, setor ou cargo",
        }}
        recortes={
          <>
            <select
              value={filtroSetor}
              onChange={(e) => aoFiltrar(setFiltroSetor)(e.target.value)}
              className={CLASSE_RECORTE}
              aria-label="Filtrar por setor"
            >
              <option value="todos">Setor: todos</option>
              {setoresFiltrados.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.nome}
                </option>
              ))}
            </select>
            <select
              value={filtroPosicao}
              onChange={(e) => aoFiltrar(setFiltroPosicao)(e.target.value)}
              className={CLASSE_RECORTE}
              aria-label="Filtrar por cargo"
            >
              <option value="todos">Cargo: todos</option>
              {posicoesFiltradas.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nome}
                </option>
              ))}
            </select>
          </>
        }
        estado={
          <Segmentado
            rotulo="Filtrar por situação"
            valor={filtroStatus}
            aoMudar={aoFiltrar(setFiltroStatus)}
            opcoes={[
              // "Ativos" é o padrão porque quem abre a tela quer o time de
              // hoje; desligado só interessa quando se procura por ele.
              { valor: "ativos", label: "Ativos" },
              { valor: "inativos", label: "Inativos" },
              { valor: "todos", label: "Todos" },
            ]}
          />
        }
        limpar={
          temFiltro && (
            <Button type="button" variant="ghost" onClick={limparFiltros}>
              <XCircle className="size-3.5" />
              Limpar
            </Button>
          )
        }
        contagem={`${filtrados.length} ${filtrados.length === 1 ? "resultado" : "resultados"}`}
        abaixo={
          <>
            {desligadosAntigosOcultos > 0 && (filtroStatus !== "ativos" || busca.trim() !== "") && (
              <p className="text-xs text-muted-foreground">
                {desligadosAntigosOcultos} desligado{desligadosAntigosOcultos > 1 ? "s" : ""} há mais
                de um ano não {desligadosAntigosOcultos > 1 ? "foram carregados" : "foi carregado"}.{" "}
                <Link
                  href={hrefComDesligadosAntigos}
                  className="underline underline-offset-2 hover:text-foreground"
                >
                  Carregar também
                </Link>
              </p>
            )}
            {escondidosPeloStatus > 0 && (
              <p className="text-xs text-muted-foreground">
                Mais {escondidosPeloStatus} ficha{escondidosPeloStatus > 1 ? "s" : ""} casa
                {escondidosPeloStatus > 1 ? "m" : ""} com essa busca em{" "}
                {filtroStatus === "ativos" ? "desligados" : "ativos"}.{" "}
                <button
                  type="button"
                  onClick={() => aoFiltrar(setFiltroStatus)("todos")}
                  className="underline underline-offset-2 hover:text-foreground"
                >
                  Mostrar ativos e inativos
                </button>
              </p>
            )}
          </>
        }
      />

      {/* Só aparece com alguém marcado — uma barra permanente vazia vira
          ruído em cima da tabela. */}
      <BarraDeSelecao
        quantidade={selecionados.size}
        ressalva={
          selecionadosSemCanal > 0
            ? `${selecionadosSemCanal} sem Telegram nem e-mail, que não recebem`
            : undefined
        }
        aoLimpar={() => setSelecionados(new Set())}
        acoes={
          <CobrarCadastroButton
            empresaId={empresaId}
            colaboradorIds={[...selecionados]}
            rotulo={`Cobrar cadastro (${selecionados.size})`}
            onEnviado={() => setSelecionados(new Set())}
          />
        }
      />

      <div>
        <Table compacta>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-10">
                <Checkbox
                  aria-label="Selecionar todos os visíveis"
                  checked={todosVisiveisMarcados}
                  onCheckedChange={alternarTodosVisiveis}
                />
              </TableHead>
              <ColunaOrdenavel campo="nome" rotulo="Colaborador" ordem={ordem} aoOrdenar={aoOrdenar} />
              <TableHead>CPF</TableHead>
              <TableHead>E-mail</TableHead>
              <ColunaOrdenavel campo="setor" rotulo="Setor" ordem={ordem} aoOrdenar={aoOrdenar} />
              <ColunaOrdenavel campo="posicao" rotulo="Cargo" ordem={ordem} aoOrdenar={aoOrdenar} />
              <TableHead className="text-center">Telegram</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-24 text-right">Ações</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visiveis.length === 0 && (
              <TableRow>
                <TableCell colSpan={9} className="py-12 text-center">
                  <div className="mx-auto flex max-w-sm flex-col items-center gap-2">
                    <Users className="size-6 text-muted-foreground" />
                    <p className="font-extrabold">Nenhum colaborador encontrado</p>
                    <p className="text-sm text-muted-foreground">
                      {colaboradores.length === 0
                        ? "Cadastre o primeiro, ou suba a planilha em Configuração → Importações."
                        : "Nenhum resultado com esses filtros. Tente limpar a busca ou trocar setor e cargo."}
                    </p>
                    {temFiltro && (
                      <Button type="button" variant="outline" size="sm" onClick={limparFiltros}>
                        Limpar filtros
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            )}
            {visiveis.map((c) => (
              <TableRow key={c.id} className="group">
                <TableCell className="py-2">
                  <Checkbox
                    aria-label={`Selecionar ${c.nome}`}
                    checked={selecionados.has(c.id)}
                    onCheckedChange={() => alternarUm(c.id)}
                  />
                </TableCell>
                <TableCell className="py-2">
                  <Link
                    // A lista traz colaboradores de TODAS as marcas visíveis ao
                    // usuário, mas a ficha é escopada à empresa da rota. Usar o
                    // empresaId da URL aqui dava 404 em quem é de outra empresa.
                    href={`/rh/${c.empresaId}/colaboradores/${c.id}`}
                    className="flex items-center gap-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded-md"
                  >
                    <AvatarIniciais nome={c.nome} id={c.id} ativo={c.ativo} />
                    <div className="min-w-0 leading-tight">
                      <p
                        className={cn(
                          "truncate font-medium group-hover:text-primary",
                          !c.ativo && "text-muted-foreground",
                        )}
                      >
                        {c.nome}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {c.posicao.nome}
                      </p>
                    </div>
                  </Link>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <CelulaCpf cpf={c.cpf} />
                </TableCell>
                <TableCell className="max-w-56 truncate text-muted-foreground" title={c.email ?? undefined}>
                  {c.email ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Mail className="size-3 shrink-0 opacity-60" />
                      <span className="truncate">{c.email}</span>
                    </span>
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell>
                  <CelulaSetor nome={c.setor.nome} />
                </TableCell>
                <TableCell className="text-muted-foreground">{c.posicao.nome}</TableCell>
                <TableCell className="text-center">
                  {c.telegramChatId && c.telegramInvalidoEm ? (
                    <span
                      className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive"
                      title="O Telegram recusou a última mensagem: a pessoa bloqueou o bot ou apagou a conta. Peça para enviar /start ao bot."
                    >
                      <Send className="size-3" />
                      Bloqueado
                    </span>
                  ) : c.telegramChatId ? (
                    <span
                      className="inline-flex items-center gap-1 rounded-full bg-card px-2 py-0.5 text-xs font-medium text-foreground ring-1 ring-inset ring-border"
                      title="Vinculará ao Telegram"
                    >
                      <Send className="size-3" />
                      Sim
                    </span>
                  ) : (
                    <span className="text-muted-foreground" title="Sem chat do Telegram">
                      —
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  {/* Só rótulo. Até 28/07/2026 este badge era um botão que
                      ativava/desativava a pessoa no primeiro clique, sem dizer
                      que era clicável e sem confirmar — quem passava por aqui
                      não achava a ação, e quem achava por acidente desativava
                      alguém sem querer. A ação foi para a coluna de ações. */}
                  <ChipStatus ativo={c.ativo} transferido={c.transferido} />
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex justify-end gap-0.5">
                    <Button variant="ghost" size="icon" onClick={() => setEditColaborador(c)} title="Editar">
                      <Pencil className="size-4" />
                    </Button>
                    {/* Mesma razão do link acima: a ação tem de ir para a
                        empresa do colaborador, não para a da rota. */}
                    <AtivarDesativarButton empresaId={c.empresaId} id={c.id} ativo={c.ativo} />
                    {/* Sem lixeira aqui desde a v1.182.1: excluir a ficha
                        mora no menu "Ações" da ficha
                        (excluir-colaborador-button.tsx). Ao lado do lápis,
                        em toda linha, era o comando mais destrutivo da tela
                        e o mais fácil de acertar sem querer. */}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* A contagem aparece SEMPRE, mesmo numa página só: é ela que responde
          "quantas pessoas esse filtro achou?" — a pergunta que a tela existe
          para responder. Os botões só aparecem quando há mais de uma página. */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-sm">
        <p className="text-muted-foreground tabular-nums">
          {filtrados.length === 0
            ? "Nenhum resultado"
            : filtrados.length === 1
              ? "1 colaborador"
              : `${filtrados.length} colaboradores`}
          {filtrados.length !== colaboradores.length && ` de ${colaboradores.length}`}
        </p>

        {totalPaginas > 1 && (
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPagina(paginaAtual - 1)}
              disabled={paginaAtual === 1}
            >
              <ChevronLeft className="size-4" />
              Anterior
            </Button>
            <span className="text-muted-foreground tabular-nums">
              {paginaAtual} de {totalPaginas}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPagina(paginaAtual + 1)}
              disabled={paginaAtual === totalPaginas}
            >
              Próxima
              <ChevronRight className="size-4" />
            </Button>
          </div>
        )}
      </div>

      <Dialog open={!!editColaborador} onOpenChange={(open) => !open && setEditColaborador(null)}>
        <DialogContent>
          {editColaborador && listasEdicao && (
            <ColaboradorForm
              action={updateColaborador.bind(null, editColaborador.empresaId, editColaborador.id)}
              title="Editar Colaborador"
              setores={listasEdicao.setores}
              posicoes={listasEdicao.posicoes}
              candidatosSupervisor={listasEdicao.lideres}
              defaultValues={editColaborador}
              onSuccess={() => setEditColaborador(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ColaboradorForm({
  action,
  title,
  setores,
  posicoes,
  candidatosSupervisor,
  defaultValues,
  onSuccess,
}: {
  action: (prev: ActionResult, formData: FormData) => Promise<ActionResult>;
  title: string;
  setores: Setor[];
  posicoes: Posicao[];
  candidatosSupervisor: Colaborador[];
  defaultValues?: Colaborador;
  onSuccess: () => void;
}) {
  const [setorId, setSetorId] = useState(defaultValues?.setorId ?? "");
  const [posicaoId, setPosicaoId] = useState(defaultValues?.posicaoId ?? "");
  const [supervisorId, setSupervisorId] = useState(defaultValues?.supervisorId ?? "");
  const [gerente, setGerente] = useState(defaultValues?.gerente ?? false);
  const [ativo, setAtivo] = useState(defaultValues?.ativo ?? true);
  // Só na criação — editar tipo/prazo de contrato de quem já existe continua
  // pelo bloco "Vínculo" da ficha, que já tem os dois campos. Duplicar aqui
  // faria o campo aparecer no dialog de edição sem `updateColaborador` gravar
  // nada, e o RH acharia que salvou.
  const [tipoContrato, setTipoContrato] = useState("");
  const [dataFimContrato, setDataFimContrato] = useState("");
  const contratoComPrazo = CONTRATOS_POR_PRAZO.includes(
    tipoContrato as (typeof CONTRATOS_POR_PRAZO)[number],
  );

  // Ativos, sem a própria pessoa (na edição) e sem quem já reporta a ela —
  // reportar ao próprio subordinado criaria um ciclo de dois na hora; o resto
  // dos ciclos mais longos a action pega no servidor (criariCiclo).
  const opcoesLider = candidatosSupervisor.filter(
    (c) => c.ativo && c.id !== defaultValues?.id && c.supervisorId !== defaultValues?.id,
  );

  const [state, formAction, isPending] = useActionState(async (prev: ActionResult, fd: FormData) => {
    fd.set("gerente", gerente ? "true" : "false");
    fd.set("ativo", ativo ? "true" : "false");
    if (!defaultValues) {
      if (!tipoContrato) return { ok: false, error: "Selecione o tipo de contrato." };
      if (contratoComPrazo && !dataFimContrato) {
        return { ok: false, error: "Informe a data de fim do contrato." };
      }
      fd.set("tipoContrato", tipoContrato);
      if (dataFimContrato) fd.set("dataFimContrato", dataFimContrato);
    }
    const result = await action(prev, fd);
    if (result.ok) {
      toast.success("Colaborador salvo com sucesso.");
      onSuccess();
    }
    return result;
  }, initialState);

  return (
    <form action={formAction} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor="nome">Nome</Label>
        <Input id="nome" name="nome" defaultValue={defaultValues?.nome ?? ""} required autoFocus />
      </div>
      <div className="space-y-2">
        <Label htmlFor="cpf">CPF (opcional)</Label>
        <Input id="cpf" name="cpf" defaultValue={defaultValues?.cpf ?? ""} placeholder="Somente números" maxLength={14} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="email">E-mail (opcional)</Label>
        <Input id="email" name="email" type="email" defaultValue={defaultValues?.email ?? ""} />
      </div>
      <div className="space-y-2">
        <Label>Setor</Label>
        <Select
          value={setorId}
          onValueChange={(v) => setSetorId(v ?? "")}
          name="setorId"
          items={Object.fromEntries(setores.map((s) => [s.id, s.nome]))}
        >
          <SelectTrigger className="w-full">
            <SelectValue placeholder="Selecione o setor" />
          </SelectTrigger>
          <SelectContent>
            {setores.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.nome}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label>Posição</Label>
        <Select
          value={posicaoId}
          onValueChange={(v) => setPosicaoId(v ?? "")}
          name="posicaoId"
          items={Object.fromEntries(posicoes.map((p) => [p.id, p.nome]))}
        >
          <SelectTrigger className="w-full">
            <SelectValue placeholder="Selecione a posição" />
          </SelectTrigger>
          <SelectContent>
            {posicoes.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.nome}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label>Reporta a (opcional)</Label>
        <Select
          value={supervisorId}
          onValueChange={(v) => setSupervisorId(v ?? "")}
          name="supervisorId"
          items={Object.fromEntries(opcoesLider.map((c) => [c.id, c.nome]))}
        >
          <SelectTrigger className="w-full">
            <SelectValue placeholder="Sem líder" />
          </SelectTrigger>
          <SelectContent>
            {opcoesLider.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.nome}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">É o que monta o Organograma — some sozinho quando o líder muda.</p>
      </div>
      {!defaultValues && (
        <div className="space-y-2">
          <Label>Tipo de contrato</Label>
          <Select
            value={tipoContrato}
            onValueChange={(v) => {
              setTipoContrato(v ?? "");
              if (v && !CONTRATOS_POR_PRAZO.includes(v as (typeof CONTRATOS_POR_PRAZO)[number])) {
                setDataFimContrato("");
              }
            }}
            items={Object.fromEntries(TIPOS_CONTRATO.map((t) => [t.value, t.label]))}
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder="Selecione o tipo de contrato" />
            </SelectTrigger>
            <SelectContent>
              {TIPOS_CONTRATO.map((t) => (
                <SelectItem key={t.value} value={t.value}>
                  {t.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {contratoComPrazo && (
            <div className="space-y-2 pt-1">
              <Label htmlFor="dataFimContrato">Data de fim do contrato</Label>
              <Input
                id="dataFimContrato"
                type="date"
                value={dataFimContrato}
                onChange={(e) => setDataFimContrato(e.target.value)}
                required
              />
              <p className="text-xs text-muted-foreground">
                Passado o prazo sem rescindir ou renovar, o contrato vira indeterminado (CLT art.
                445 e 451) — aviso prévio e 40% do FGTS que a empresa não esperava.
              </p>
            </div>
          )}
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor="telegramChatId">Chat ID do Telegram (opcional)</Label>
        <Input
          id="telegramChatId"
          name="telegramChatId"
          defaultValue={defaultValues?.telegramChatId ?? ""}
          placeholder="Ex: 123456789"
        />
        <p className="text-xs text-muted-foreground">
          Preenchido automaticamente quando o colaborador vincula o Telegram no bot. Não é o
          número de telefone — telefone aqui não funciona. Para vincular sem esperar o
          colaborador, use na ficha <b>Ações › Link de vínculo do Telegram</b> e mande o link
          para ele tocar. Só edite este campo em caso de exceção.
        </p>
      </div>
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <Checkbox id="gerente" checked={gerente} onCheckedChange={(v) => setGerente(v === true)} />
          <Label htmlFor="gerente" className="font-normal">
            É gerente — avalia a equipe
          </Label>
        </div>
        <p className="text-xs text-muted-foreground">
          Quem estiver marcado monta a própria lista de avaliados no portal, durante o ciclo de
          avaliação. É diferente de &quot;Reporta a&quot;: aqui quem avalia é o gerente, que costuma
          ter mais gente do que o organograma mostra.
        </p>
      </div>
      {/* Editando quem está ativo, desmarcar aqui desligaria sem motivo, sem
          causa e sem o retrato da época — updateColaborador recusa. O caminho
          é o botão Desativar, que pede os dois. */}
      {defaultValues?.id && defaultValues.ativo ? (
        <p className="text-xs text-muted-foreground">
          Para desligar, use o botão Desativar na lista ou na ficha — ele registra o motivo e a causa da saída.
        </p>
      ) : (
        <div className="flex items-center gap-2">
          <Checkbox id="ativo" checked={ativo} onCheckedChange={(v) => setAtivo(v === true)} />
          <Label htmlFor="ativo" className="font-normal">
            Colaborador ativo
          </Label>
        </div>
      )}
      {!state.ok && (
        <Alert variant="destructive">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button type="submit" disabled={isPending}>
          {isPending ? "Salvando..." : "Salvar"}
        </Button>
      </DialogFooter>
    </form>
  );
}