"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  Bell,
  Camera,
  Download,
  FileCheck,
  History,
  Inbox,
  Lock,
  Mail,
  RotateCcw,
  Send,
  ShieldAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Indicador } from "@/components/indicador";
import { CabecalhoDePagina } from "@/components/padroes/cabecalho-de-pagina";
import { FaixaDeIndicadores } from "@/components/padroes/faixa-de-indicadores";
import { cn } from "@/lib/utils";
import {
  cobrarPendentesTelegramAction,
  enviarContrachequesAction,
  previaEnvioContrachequesAction,
  type PreviaEnvio,
  invalidarAssinaturaContrachequeAction,
  reenviarEmailContrachequeAction,
} from "@/lib/actions/rh-contracheques";
import { SITUACAO_LABEL, type Situacao } from "@/lib/contracheques/situacao";
import {
  TAMANHO_MINIMO_MOTIVO_INVALIDACAO,
  acoesDisponiveisParaRecibo,
  rotuloAcaoReenvio,
} from "@/lib/contracheques/invalidacao";
import { montarCsvContracheques } from "@/lib/contracheques/exportar";
import { classeSelect } from "../colaboradores/[colaboradorId]/campos";

export type ItemInvalidacao = {
  id: string;
  motivo: string;
  invalidadoPorNome: string;
  invalidadoEm: string;
  confirmadoEmOriginal: string;
  confirmadoIp: string | null;
  fotoArquivoId: string | null;
  comprovanteArquivoId: string | null;
};

export type LinhaContracheque = {
  documentoId: string;
  empresaId: string;
  arquivoId: string | null;
  pessoa: string;
  cpf: string;
  colaboradorId: string;
  desligado: boolean;
  empresa: string;
  cnpj: string;
  setor: string;
  temTelegram: boolean;
  /** Chat gravado, mas o Telegram recusou a última mensagem (bot bloqueado, chat apagado). */
  telegramBloqueado: boolean;
  telegramMotivo: string | null;
  /** O e-mail do aviso está na fila do teto diário e sai sozinho. */
  emailNaFila: boolean;
  /** O e-mail do link já saiu — só então dá para cobrar no Telegram. */
  emailSaiu: boolean;
  temEmail: boolean;
  email: string | null;
  folha: string;
  situacao: Situacao;
  enviadoEm: string | null;
  canal: string | null;
  envioErro: string | null;
  envios: number;
  cienciaTelegramEm: string | null;
  vistoEm: string | null;
  confirmadoEm: string | null;
  confirmadoIp: string | null;
  hashDocumento: string | null;
  fotoArquivoId: string | null;
  comprovanteArquivoId: string | null;
  lembretesEnviados: number;
  bloqueado: boolean;
  invalidacoes: ItemInvalidacao[];
};

const COR: Record<Situacao, string> = {
  NAO_ENVIADO: "bg-muted text-muted-foreground",
  SEM_CANAL: "bg-destructive/10 text-destructive",
  ENVIADO: "bg-sky-500/10 text-sky-700 dark:text-sky-400",
  CIENTE: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
  ABERTO: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-400",
  CONFIRMADO: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  ATRASADO: "bg-orange-500/10 text-orange-700 dark:text-orange-400",
  BLOQUEADO: "bg-red-500/10 text-red-700 dark:text-red-400",
  NA_FILA: "bg-violet-500/10 text-violet-700 dark:text-violet-400",
};

// Filtros que não são uma Situação do recibo, mas um estado do contato.
type Filtro = Situacao | "TODOS" | "TELEGRAM_BLOQUEADO";

const FILTROS: { valor: Filtro; rotulo: string }[] = [
  { valor: "TODOS", rotulo: "Todos" },
  { valor: "NAO_ENVIADO", rotulo: "Não enviados" },
  { valor: "CIENTE", rotulo: "Cientes no bot" },
  { valor: "ABERTO", rotulo: "Abertos na tela" },
  { valor: "CONFIRMADO", rotulo: "Assinados" },
  { valor: "ATRASADO", rotulo: "Atrasados (>5 dias)" },
  // "Bloqueados" junta o link travado por 5 erros E o Telegram bloqueado —
  // pedido da OS (item 4, reforçado em 19/11): é a lista de quem o RH precisa
  // cobrar. O chip "Telegram bloqueado" separa só o segundo caso.
  { valor: "BLOQUEADO", rotulo: "Bloqueados" },
  { valor: "SEM_CANAL", rotulo: "E-mail não saiu" },
  { valor: "NA_FILA", rotulo: "Na fila do e-mail" },
  { valor: "TELEGRAM_BLOQUEADO", rotulo: "Telegram bloqueado" },
];

const mesAno = (chave: string) => `${chave.slice(5, 7)}/${chave.slice(0, 4)}`;

export function ContrachequesView({
  empresaId,
  competencias,
  competencia,
  linhas,
  limiteAtingido = null,
  naFilaEmail = 0,
  usoEmail = null,
}: {
  empresaId: string;
  competencias: { chave: string; total: number }[];
  competencia: string | null;
  linhas: LinhaContracheque[];
  /** Preenchido quando a competência tem mais contracheques que o teto da tela — ver page.tsx. */
  limiteAtingido?: { mostrados: number; total: number } | null;
  /** Contracheques (de qualquer competência do escopo) esperando o e-mail na fila do teto diário. */
  naFilaEmail?: number;
  /** E-mails já gastos hoje no sistema inteiro (O.S. 08/12/2026, item 7). */
  usoEmail?: { enviados: number; limite: number; restantes: number; porOrigem: { rotulo: string; total: number }[] } | null;
}) {
  const router = useRouter();
  const busca = useSearchParams();
  const [filtro, setFiltro] = useState<Filtro>("TODOS");
  // Primeiro envio escolhendo quem recebe (OS 11/11/2026, item 2): marcados na
  // tabela, só entre os ainda não enviados. Vazio = o botão manda a todos.
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [soPendentes, setSoPendentes] = useState(false);
  const [setorFiltro, setSetorFiltro] = useState("TODOS");
  const [enviando, iniciar] = useTransition();
  const [emEnvio, setEmEnvio] = useState<string | null>(null);

  const [historicoInvalidacao, setHistoricoInvalidacao] = useState<LinhaContracheque | null>(null);
  const [linhaParaInvalidar, setLinhaParaInvalidar] = useState<LinhaContracheque | null>(null);
  const [motivoInvalidacao, setMotivoInvalidacao] = useState("");
  const [reenviarAposInvalidar, setReenviarAposInvalidar] = useState(true);
  const [salvandoInvalidacao, setSalvandoInvalidacao] = useState(false);

  // Setores únicos
  const setores = useMemo(() => {
    const s = new Set(linhas.map((l) => l.setor).filter((x) => x && x !== "—"));
    return ["TODOS", ...Array.from(s).sort()];
  }, [linhas]);

  // Contadores
  const conta = (s: Situacao) => linhas.filter((l) => l.situacao === s).length;
  const cientes = linhas.filter((l) => l.cienciaTelegramEm !== null).length;
  const abertos = linhas.filter((l) => l.vistoEm !== null).length;
  const assinados = conta("CONFIRMADO");
  const pendentes = linhas.filter((l) => l.situacao !== "CONFIRMADO");
  const comProblema = linhas.filter((l) => !l.temEmail || !l.temTelegram || l.bloqueado).length;

  // Percentual assinado por CNPJ
  const taxaPorCnpj = useMemo(() => {
    const agrupado: Record<string, { nome: string; total: number; assinados: number }> = {};
    for (const l of linhas) {
      const item = (agrupado[l.cnpj] ??= { nome: l.empresa, total: 0, assinados: 0 });
      item.total++;
      if (l.situacao === "CONFIRMADO") item.assinados++;
    }
    return Object.entries(agrupado).map(([cnpj, v]) => ({
      cnpj,
      nome: v.nome,
      taxa: v.total > 0 ? Math.round((v.assinados / v.total) * 100) : 0,
      total: v.total,
      assinados: v.assinados,
    }));
  }, [linhas]);

  // Filtragem da lista
  const visiveis = useMemo(() => {
    return linhas.filter((l) => {
      if (soPendentes && l.situacao === "CONFIRMADO") return false;
      if (filtro === "TELEGRAM_BLOQUEADO") {
        if (!l.telegramBloqueado) return false;
      } else if (filtro === "BLOQUEADO") {
        if (l.situacao !== "BLOQUEADO" && !l.telegramBloqueado) return false;
      } else if (filtro !== "TODOS" && l.situacao !== filtro) return false;
      if (setorFiltro !== "TODOS" && l.setor !== setorFiltro) return false;
      return true;
    });
  }, [linhas, filtro, soPendentes, setorFiltro]);

  const naoEnviados = linhas.filter((l) => l.situacao === "NAO_ENVIADO");
  // Só vale o que ainda está na lista de não enviados — trocar de competência
  // ou enviar não deixa marcação velha mandando para quem já recebeu.
  const idsNaoEnviados = new Set(naoEnviados.map((l) => l.documentoId));
  const marcados = [...selecionados].filter((id) => idsNaoEnviados.has(id));
  const alvoEnvio = marcados.length > 0 ? marcados : naoEnviados.map((l) => l.documentoId);
  const alternarSelecao = (id: string, marcado: boolean) =>
    setSelecionados((atual) => {
      const novo = new Set(atual);
      if (marcado) novo.add(id);
      else novo.delete(id);
      return novo;
    });

  const trocarCompetencia = (chave: string) => {
    const p = new URLSearchParams(busca.toString());
    p.set("competencia", chave);
    router.push(`?${p.toString()}`);
  };

  // O que vai acontecer com este envio, para o RH confirmar (O.S. 31/12/2026).
  const [previa, setPrevia] = useState<PreviaEnvio | null>(null);
  const [conferindo, setConferindo] = useState(false);
  const conferirEnvio = async () => {
    setConferindo(true);
    const r = await previaEnvioContrachequesAction(empresaId, alvoEnvio);
    setConferindo(false);
    if (r.ok) setPrevia(r.previa);
    else toast.error(r.error);
  };

  // Disparo em lote inicial
  const enviar = (ids: string[], marca: string) => {
    if (!competencia || ids.length === 0) return;
    setEmEnvio(marca);
    iniciar(async () => {
      const r = await enviarContrachequesAction(empresaId, competencia, ids);
      setEmEnvio(null);
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      const partes = [`${r.avisados} avisado(s)`];
      if (r.jaEnviados) partes.push(`${r.jaEnviados} já tinham sido avisados (não foram de novo)`);
      if (r.naFila) partes.push(`${r.naFila} na fila do teto diário — e-mail e Telegram saem juntos, sozinhos`);
      if (r.semCanal) partes.push(`${r.semCanal} não saíram (sem e-mail ou recusado)`);
      if (r.jaConfirmados) partes.push(`${r.jaConfirmados} já tinham assinado`);
      if (r.falhas) partes.push(`${r.falhas} com falha`);
      (r.semCanal || r.falhas || r.naFila ? toast.warning : toast.success)(partes.join(" · "));
      setSelecionados(new Set());
      router.refresh();
    });
  };

  // Cobrança no Telegram em lote
  const cobrarTodosPendentes = () => {
    if (!competencia) return;
    const pendentesComTelegram = visiveis.filter((l) => l.situacao !== "CONFIRMADO" && l.temTelegram && l.emailSaiu);
    if (pendentesComTelegram.length === 0) {
      toast.info("Ninguém para cobrar: precisa ter o e-mail já enviado e o Telegram vinculado.");
      return;
    }

    if (
      !confirm(
        `Disparar mensagem de lembrete no Telegram para ${pendentesComTelegram.length} pessoa(s) pendente(s) desta competência?`
      )
    )
      return;

    setEmEnvio("cobranca-lote");
    iniciar(async () => {
      const r = await cobrarPendentesTelegramAction(
        empresaId,
        competencia,
        pendentesComTelegram.map((l) => l.documentoId)
      );
      setEmEnvio(null);
      if (r.ok) {
        toast.success(`Lembrete enviado para ${r.cobrados} colaborador(es) no Telegram.`);
        router.refresh();
      } else {
        toast.error(r.error);
      }
    });
  };

  // Reenviar individual (zera bloqueio e emite novo token)
  const reenviarIndividual = (documentoId: string) => {
    setEmEnvio(documentoId);
    iniciar(async () => {
      const r = await reenviarEmailContrachequeAction(empresaId, documentoId);
      setEmEnvio(null);
      if (r.ok && r.naFila) {
        toast.warning("Teto diário de e-mails atingido: o e-mail entrou na fila e sai sozinho no próximo dia com saldo.");
        router.refresh();
      } else if (r.ok) {
        toast.success("E-mail enviado com link de assinatura. Bloqueio zerado.");
        router.refresh();
      } else {
        toast.error(r.error);
      }
    });
  };

  // Invalidação de assinatura
  const confirmarInvalidacao = async () => {
    if (!linhaParaInvalidar) return;
    const motivoLimpo = motivoInvalidacao.trim();
    if (motivoLimpo.length < TAMANHO_MINIMO_MOTIVO_INVALIDACAO) {
      toast.error(`O motivo deve ter pelo menos ${TAMANHO_MINIMO_MOTIVO_INVALIDACAO} caracteres.`);
      return;
    }

    setSalvandoInvalidacao(true);
    try {
      const r = await invalidarAssinaturaContrachequeAction(
        empresaId,
        linhaParaInvalidar.documentoId,
        {
          motivo: motivoLimpo,
          reenviarAgora: reenviarAposInvalidar,
        }
      );

      if (!r.ok) {
        toast.error(r.error);
        return;
      }

      toast.success("Assinatura invalidada com sucesso.");
      if (r.reenviado) {
        toast.info("Novo link de assinatura enviado ao colaborador.");
      } else if (r.erroReenvio) {
        toast.warning(`Assinatura invalidada, mas não foi possível reenviar: ${r.erroReenvio}`);
      }

      setLinhaParaInvalidar(null);
      setMotivoInvalidacao("");
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Erro ao invalidar assinatura.");
    } finally {
      setSalvandoInvalidacao(false);
    }
  };

  // Cobrar individual no Telegram
  const cobrarIndividual = (documentoId: string) => {
    if (!competencia) return;
    setEmEnvio(documentoId);
    iniciar(async () => {
      const r = await cobrarPendentesTelegramAction(empresaId, competencia, [documentoId]);
      setEmEnvio(null);
      if (r.ok) {
        toast.success("Lembrete enviado no Telegram.");
        router.refresh();
      } else {
        toast.error(r.error);
      }
    });
  };

  // Exportar CSV
  const exportarCsv = () => {
    const dados = visiveis.map((l) => ({
      colaboradorNome: l.pessoa,
      colaboradorCpf: l.cpf,
      empresaNome: l.empresa,
      cnpj: l.cnpj,
      setor: l.setor,
      email: l.email ?? "—",
      temTelegram: l.temTelegram ? "Sim" : "Não",
      folha: l.folha,
      situacao: SITUACAO_LABEL[l.situacao] ?? l.situacao,
      enviadoEm: l.enviadoEm ?? "—",
      cienciaEm: l.cienciaTelegramEm ?? "—",
      vistoEm: l.vistoEm ?? "—",
      confirmadoEm: l.confirmadoEm ?? "—",
      ip: l.confirmadoIp ?? "—",
      hash: l.hashDocumento ?? "—",
      lembretesEnviados: l.lembretesEnviados,
    }));

    const csvConteudo = montarCsvContracheques(dados);
    const blob = new Blob([csvConteudo], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", `contracheques-${competencia ?? "competencia"}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success("Relatório CSV baixado com sucesso.");
  };

  return (
    <div className="space-y-6">
      <CabecalhoDePagina
        titulo="Contracheques com Assinatura Eletrônica"
        resumo={
          <>
            Envie o contracheque mensal por e-mail com link exclusivo de assinatura. O colaborador autentica informando seu CPF,
            confere o PDF, tira a selfie e assina. O Telegram avisa e cobra até que o status seja concluído.
          </>
        }
      />

      {competencias.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          <Inbox className="mx-auto mb-2 size-8" aria-hidden />
          Nenhum contracheque no Dossiê ainda. Solte o arquivo do contador na{" "}
          <Link href={`/rh/${empresaId}/caixa-documentos`} className="font-semibold underline">
            Caixa de documentos
          </Link>{" "}
          — cada contracheque vai para a ficha da pessoa e aparece aqui.
        </div>
      ) : (
        <>
          {/* 26/11/2026: antes o corte era mudo — a lista parava na pessoa
              1.000 e o RH achava que via a competência inteira. */}
          {limiteAtingido && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
              Esta competência tem {limiteAtingido.total} contracheques e a tela mostra os primeiros{" "}
              {limiteAtingido.mostrados} (por nome). Use o filtro de marca/CNPJ no topo para ver o restante — os
              totais e o envio desta tela valem só para os que aparecem.
            </div>
          )}

          {/* Barra de Ações do Topo */}
          <div className="flex flex-wrap items-end justify-between gap-3 bg-muted/20 p-3 rounded-lg border">
            <div className="flex flex-wrap items-end gap-3">
              <label className="space-y-1 text-sm">
                <span className="block text-xs font-medium text-muted-foreground">Competência</span>
                <select
                  className={cn(classeSelect, "w-40")}
                  value={competencia ?? ""}
                  onChange={(e) => trocarCompetencia(e.target.value)}
                >
                  {competencias.map((c) => (
                    <option key={c.chave} value={c.chave}>
                      {mesAno(c.chave)} ({c.total})
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-sm">
                <span className="block text-xs font-medium text-muted-foreground">Setor</span>
                <select
                  className={cn(classeSelect, "w-44")}
                  value={setorFiltro}
                  onChange={(e) => setSetorFiltro(e.target.value)}
                >
                  {setores.map((s) => (
                    <option key={s} value={s}>
                      {s === "TODOS" ? "Todos os setores" : s}
                    </option>
                  ))}
                </select>
              </label>

              <Button
                disabled={alvoEnvio.length === 0 || enviando || conferindo}
                onClick={conferirEnvio}
              >
                <Send className="size-4 mr-1.5" aria-hidden />
                {emEnvio === "todos"
                  ? "Enviando..."
                  : naoEnviados.length === 0
                  ? "Todos enviados"
                  : marcados.length > 0
                  ? `Enviar aos ${marcados.length} marcados`
                  : `Enviar a ${naoEnviados.length} pendentes`}
              </Button>
              {marcados.length > 0 && (
                <Button variant="ghost" size="sm" onClick={() => setSelecionados(new Set())} className="text-xs">
                  Limpar marcação
                </Button>
              )}

              <Button
                variant="outline"
                disabled={enviando || pendentes.length === 0}
                onClick={cobrarTodosPendentes}
                className="gap-1.5"
              >
                <Bell className="size-4 text-amber-600" aria-hidden />
                Cobrar pendentes no Telegram
              </Button>
            </div>

            <div>
              <Button variant="secondary" size="sm" onClick={exportarCsv} className="gap-1.5">
                <Download className="size-4" /> Exportar CSV
              </Button>
            </div>
          </div>

          {/* Saldo de e-mails do dia (O.S. 08/12/2026, item 7). O teto é do
              sistema inteiro — todas as marcas e logins, e todo tipo de
              e-mail —, então contar só os contracheques da tela engana. */}
          {usoEmail && (
            <div
              className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${
                usoEmail.restantes === 0
                  ? "border-red-200 bg-red-50 text-red-900"
                  : usoEmail.restantes < 20
                    ? "border-amber-200 bg-amber-50 text-amber-900"
                    : "border-zinc-200 bg-zinc-50 text-zinc-800"
              }`}
            >
              <Mail className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                <b>
                  E-mails hoje: {usoEmail.enviados} de {usoEmail.limite} — sobram {usoEmail.restantes}.
                </b>{" "}
                Conta todos os e-mails do sistema, de todas as marcas e logins
                {usoEmail.porOrigem.length > 0 &&
                  ` (${usoEmail.porOrigem
                    .slice(0, 4)
                    .map((o) => `${o.rotulo}: ${o.total}`)
                    .join(" · ")})`}
                .{" "}
                {usoEmail.restantes === 0
                  ? "Hoje não sai mais e-mail: o que você enviar entra na fila e sai sozinho amanhã cedo, com o Telegram junto."
                  : "O que passar do saldo entra na fila e sai sozinho, com o Telegram junto."}
              </span>
            </div>
          )}

          {/* Fila do teto diário de e-mail (OS 11/11/2026, item 1) */}
          {naFilaEmail > 0 && (
            <div className="flex items-start gap-2 rounded-md border border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-900">
              <Mail className="mt-0.5 size-4 shrink-0 text-violet-600" aria-hidden />
              <span>
                <b>{naFilaEmail} contracheque(s) na fila do e-mail.</b> O teto diário de e-mails foi atingido; eles saem
                sozinhos, do mais antigo para o mais novo, assim que houver saldo (a partir das 07h do próximo dia).
                Não é preciso reenviar.
              </span>
            </div>
          )}

          {/* Faixa de 6 Indicadores */}
          <FaixaDeIndicadores colunas={6}>
            <Indicador
              rotulo="Enviados"
              valor={linhas.length - naoEnviados.length}
              complemento={`${linhas.length} no total`}
            />
            <Indicador
              rotulo="Cientes no Telegram"
              valor={cientes}
              complemento={linhas.length ? `${Math.round((cientes / linhas.length) * 100)}% cientes` : "—"}
            />
            <Indicador
              rotulo="Abertos na Tela"
              valor={abertos}
              complemento="leram o documento"
            />
            <Indicador
              rotulo="Assinados com Foto"
              valor={assinados}
              complemento={linhas.length ? `${Math.round((assinados / linhas.length) * 100)}% concluído` : "—"}
              estado={assinados === linhas.length && linhas.length > 0 ? "padrao" : "atencao"}
            />
            <Indicador
              rotulo="Pendentes"
              valor={pendentes.length}
              complemento={`${conta("ATRASADO")} em atraso`}
              estado={conta("ATRASADO") > 0 ? "alerta" : "padrao"}
            />
            <Indicador
              rotulo="Com Problema"
              valor={comProblema}
              complemento="sem e-mail/Telegram/bloq"
              estado={comProblema > 0 ? "alerta" : "padrao"}
            />
          </FaixaDeIndicadores>

          {/* Discriminativo por CNPJ */}
          {taxaPorCnpj.length > 1 && (
            <div className="flex flex-wrap gap-2 text-xs bg-slate-50 p-2.5 rounded border text-slate-600">
              <span className="font-semibold text-slate-800">Adesão por Empresa:</span>
              {taxaPorCnpj.map((t) => (
                <span key={t.cnpj} className="inline-flex items-center gap-1 bg-white px-2 py-0.5 rounded border">
                  <span>{t.nome}:</span>
                  <b className={t.taxa >= 80 ? "text-emerald-600" : "text-amber-600"}>
                    {t.taxa}% ({t.assinados}/{t.total})
                  </b>
                </span>
              ))}
            </div>
          )}

          {/* Filtros em Pills e Toggle Só Pendentes */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrar por situação">
              {FILTROS.map((f) => {
                const totalFiltro =
                  f.valor === "TODOS"
                    ? linhas.length
                    : f.valor === "SEM_CANAL"
                    ? linhas.filter((l) => !l.temEmail || !l.temTelegram).length
                    : f.valor === "TELEGRAM_BLOQUEADO"
                    ? linhas.filter((l) => l.telegramBloqueado).length
                    : f.valor === "BLOQUEADO"
                    ? linhas.filter((l) => l.situacao === "BLOQUEADO" || l.telegramBloqueado).length
                    : conta(f.valor);

                return (
                  <Button
                    key={f.valor}
                    size="sm"
                    variant={filtro === f.valor ? "default" : "outline"}
                    onClick={() => setFiltro(f.valor)}
                    className="text-xs h-7"
                  >
                    {f.rotulo}
                    <span className="ml-1 opacity-75">({totalFiltro})</span>
                  </Button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <Checkbox
                id="soPendentes"
                checked={soPendentes}
                onCheckedChange={(c) => setSoPendentes(c === true)}
              />
              <label htmlFor="soPendentes" className="text-xs font-medium cursor-pointer text-slate-700">
                Apenas pendentes de assinatura
              </label>
            </div>
          </div>

          {/* Tabela de Colaboradores */}
          <div className="overflow-x-auto rounded-md border bg-white">
            <Table compacta>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8">
                    <span className="sr-only">Marcar para o primeiro envio</span>
                  </TableHead>
                  <TableHead>Colaborador</TableHead>
                  <TableHead>Contato</TableHead>
                  <TableHead>Situação</TableHead>
                  <TableHead>Trilha de Datas</TableHead>
                  <TableHead>Cobranças</TableHead>
                  <TableHead className="text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visiveis.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                      Nenhum colaborador encontrado com os filtros selecionados.
                    </TableCell>
                  </TableRow>
                )}
                {visiveis.map((l) => {
                  const { podeInvalidar, podeReenviar } = acoesDisponiveisParaRecibo({
                    situacao: l.situacao,
                    temEmail: l.temEmail,
                  });
                  const rotuloEnvio = rotuloAcaoReenvio(Boolean(l.enviadoEm));

                  return (
                  <TableRow key={l.documentoId}>
                    {/* Marcação para o primeiro envio — só quem ainda não recebeu */}
                    <TableCell>
                      {l.situacao === "NAO_ENVIADO" && (
                        <Checkbox
                          aria-label={`Marcar ${l.pessoa} para o envio`}
                          checked={selecionados.has(l.documentoId)}
                          onCheckedChange={(c) => alternarSelecao(l.documentoId, c === true)}
                        />
                      )}
                    </TableCell>
                    {/* Colaborador */}
                    <TableCell className="text-sm">
                      <Link
                        href={`/rh/${l.empresaId}/colaboradores/${l.colaboradorId}?tab=dossie`}
                        className="font-medium hover:underline text-slate-900"
                      >
                        {l.pessoa}
                      </Link>
                      {l.desligado && (
                        <span
                          className="ml-1 text-xs text-destructive"
                          title="Desligado: o aviso vai só por e-mail (link de assinatura com CPF). Telegram e portal não são usados para quem saiu."
                        >
                          (desligado · aviso só por e-mail)
                        </span>
                      )}
                      <span className="block text-xs text-muted-foreground">
                        CPF: {l.cpf} · {l.empresa} ({l.setor})
                      </span>
                    </TableCell>

                    {/* Contato */}
                    <TableCell className="text-xs space-y-1">
                      <div className="flex items-center gap-1 text-slate-700">
                        <Mail className="size-3 text-slate-400" />
                        <span>{l.email ?? <span className="text-destructive font-medium">Sem e-mail</span>}</span>
                      </div>
                      <div>
                        {l.telegramBloqueado ? (
                          <Badge
                            variant="outline"
                            className="text-xs bg-red-50 text-red-700 border-red-200"
                            title={l.telegramMotivo ?? "O Telegram recusou a última mensagem"}
                          >
                            Telegram bloqueado
                          </Badge>
                        ) : l.temTelegram ? (
                          <Badge variant="outline" className="text-xs bg-sky-50 text-sky-700 border-sky-200">
                            Telegram ativo
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-xs text-muted-foreground bg-slate-100">
                            Sem Telegram
                          </Badge>
                        )}
                      </div>
                    </TableCell>

                    {/* Situação */}
                    <TableCell className="text-xs">
                      <Badge variant="secondary" className={cn("font-medium", COR[l.situacao])}>
                        {SITUACAO_LABEL[l.situacao]}
                      </Badge>
                      {!l.temEmail && l.situacao !== "CONFIRMADO" && (
                        <span className="mt-1 block text-xs font-medium text-destructive">
                          Sem e-mail — cadastrar antes de enviar
                        </span>
                      )}
                      {l.bloqueado && (
                        <span className="mt-1 flex items-center gap-1 text-xs text-red-600 font-medium">
                          <Lock className="size-3" /> Bloqueado (5 erros)
                        </span>
                      )}
                      {l.envioErro && l.temEmail && l.situacao !== "CONFIRMADO" && (
                        <span className="mt-1 block text-xs text-destructive">{l.envioErro}</span>
                      )}
                      {l.invalidacoes && l.invalidacoes.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setHistoricoInvalidacao(l)}
                          className="mt-1 flex items-center gap-1 text-xs font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-1.5 py-0.5 rounded cursor-pointer transition-colors"
                          title="Ver histórico de assinaturas invalidadas"
                        >
                          <History className="size-3 text-amber-600" />
                          Invalidado ({l.invalidacoes.length})
                        </button>
                      )}
                    </TableCell>

                    {/* Trilha de Datas */}
                    <TableCell className="text-xs text-muted-foreground space-y-0.5">
                      {l.enviadoEm && <div>Enviado: {l.enviadoEm}</div>}
                      {l.cienciaTelegramEm && <div className="text-amber-700">Ciente: {l.cienciaTelegramEm}</div>}
                      {l.confirmadoEm ? (
                        <div className="text-emerald-700 font-medium">Assinado: {l.confirmadoEm}</div>
                      ) : l.vistoEm ? (
                        <div className="text-indigo-600">Abriu: {l.vistoEm}</div>
                      ) : (
                        "—"
                      )}
                    </TableCell>

                    {/* Cobranças */}
                    <TableCell className="text-xs text-muted-foreground">
                      {l.lembretesEnviados > 0 ? (
                        <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                          <Bell className="size-3 text-amber-500" /> {l.lembretesEnviados} cobrança(s)
                        </span>
                      ) : (
                        "0"
                      )}
                    </TableCell>

                    {/* Ações */}
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        {podeInvalidar ? (
                          <>
                            {l.comprovanteArquivoId ? (
                              <a
                                href={`/api/rh/${l.empresaId}/arquivos/${l.comprovanteArquivoId}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded border border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 font-medium"
                              >
                                <FileCheck className="size-3.5 text-emerald-600" /> Ver comprovante
                              </a>
                            ) : l.fotoArquivoId ? (
                              <a
                                href={`/api/rh/${l.empresaId}/arquivos/${l.fotoArquivoId}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border text-slate-700 hover:bg-slate-50"
                              >
                                <Camera className="size-3.5" /> Ver foto
                              </a>
                            ) : null}

                            <Button
                              size="sm"
                              variant="outline"
                              disabled={enviando || salvandoInvalidacao}
                              onClick={() => {
                                setLinhaParaInvalidar(l);
                                setMotivoInvalidacao("");
                                setReenviarAposInvalidar(true);
                              }}
                              className="text-xs h-8 px-2 text-rose-700 hover:text-rose-800 hover:bg-rose-50 border-rose-200"
                              title="Invalidar recibo e reenviar ao e-mail atual"
                            >
                              <RotateCcw className="size-3.5 mr-1" /> Invalidar recibo
                            </Button>
                          </>
                        ) : (
                          <>
                            {l.temTelegram && l.emailSaiu && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={enviando || salvandoInvalidacao}
                                onClick={() => cobrarIndividual(l.documentoId)}
                                className="text-xs h-8 px-2"
                                title="Enviar lembrete pelo Telegram agora"
                              >
                                <Bell className="size-3.5 mr-1 text-amber-600" /> Cobrar
                              </Button>
                            )}

                            {podeReenviar && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={enviando || salvandoInvalidacao}
                                onClick={() => reenviarIndividual(l.documentoId)}
                                className="text-xs h-8 px-2 font-medium"
                                title={l.bloqueado ? "Desbloquear e reenviar link" : `${rotuloEnvio} e-mail`}
                              >
                                {l.bloqueado ? (
                                  <span className="text-red-700 flex items-center gap-1">
                                    <Lock className="size-3" /> Desbloquear
                                  </span>
                                ) : (
                                  <>
                                    <Send className="size-3 mr-1" /> {rotuloEnvio}
                                  </>
                                )}
                              </Button>
                            )}
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </>
      )}

      {/* Modal de Histórico Forense de Invalidações */}
      <Dialog
        open={!!historicoInvalidacao}
        onOpenChange={(open) => !open && setHistoricoInvalidacao(null)}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <History className="size-5 text-amber-600" />
              Histórico Forense de Invalidações
            </DialogTitle>
            <DialogDescription>
              Assinaturas anteriores de <b>{historicoInvalidacao?.pessoa}</b> ({historicoInvalidacao?.folha})
              que foram invalidadas pela gestão do RH. Evidências originais mantidas imutáveis.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3.5 max-h-[60vh] overflow-y-auto pr-1 py-1">
            {historicoInvalidacao?.invalidacoes.map((inv, idx) => (
              <div key={inv.id} className="rounded-lg border bg-slate-50/80 p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between text-muted-foreground border-b pb-1.5">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-800">
                      Registro #{historicoInvalidacao.invalidacoes.length - idx}
                    </span>
                    <Badge variant="destructive" className="text-xs uppercase">
                      Invalidado
                    </Badge>
                  </div>
                  <span>Invalidado em: {inv.invalidadoEm}</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-slate-700">
                  <div>
                    <span className="text-muted-foreground">Responsável RH:</span>{" "}
                    <span className="font-medium text-slate-900">{inv.invalidadoPorNome}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Assinatura original:</span>{" "}
                    <span className="font-medium text-slate-900">{inv.confirmadoEmOriginal}</span>
                  </div>
                  {inv.confirmadoIp && (
                    <div className="sm:col-span-2">
                      <span className="text-muted-foreground">IP da confirmação original:</span>{" "}
                      <span className="font-mono text-xs text-slate-800">{inv.confirmadoIp}</span>
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <span className="text-muted-foreground font-medium">Motivo informado:</span>
                  <p className="bg-white p-2.5 rounded border text-slate-800 text-xs whitespace-pre-wrap break-words font-mono">
                    {inv.motivo}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1 border-t">
                  {inv.comprovanteArquivoId ? (
                    <a
                      href={`/api/rh/${historicoInvalidacao.empresaId}/arquivos/${inv.comprovanteArquivoId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded border border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 font-medium"
                    >
                      <FileCheck className="size-3.5 text-emerald-600" /> Ver comprovante PDF preservado (invalidado)
                    </a>
                  ) : null}
                  {inv.fotoArquivoId ? (
                    <a
                      href={`/api/rh/${historicoInvalidacao.empresaId}/arquivos/${inv.fotoArquivoId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded border text-slate-700 bg-white hover:bg-slate-50"
                    >
                      <Camera className="size-3.5" /> Ver selfie preservada
                    </a>
                  ) : null}
                </div>
              </div>
            ))}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setHistoricoInvalidacao(null)}>
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal de Invalidação de Assinatura */}
      <Dialog
        open={!!linhaParaInvalidar}
        onOpenChange={(open) => {
          if (!open && !salvandoInvalidacao) {
            setLinhaParaInvalidar(null);
            setMotivoInvalidacao("");
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-700">
              <RotateCcw className="size-5" />
              Invalidar Recibo e Reenviar
            </DialogTitle>
            <DialogDescription>
              Você está invalidando a assinatura de <b>{linhaParaInvalidar?.pessoa}</b> ({linhaParaInvalidar?.folha}).
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
              <p className="font-semibold flex items-center gap-1.5">
                <ShieldAlert className="size-4 text-amber-700" />
                Evidência preservada para auditoria
              </p>
              <p>
                A foto da selfie, dados do dispositivo e comprovante PDF anteriores serão mantidos no histórico
                forense do contracheque e registrados na trilha LGPD. O recibo voltará ao status pendente com um novo token seguro.
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="motivoInvalidacao" className="block text-xs font-semibold text-slate-700">
                Motivo da invalidação <span className="text-destructive">*</span>
                <span className="font-normal text-muted-foreground ml-1">
                  (mínimo {TAMANHO_MINIMO_MOTIVO_INVALIDACAO} caracteres)
                </span>
              </label>
              <Textarea
                id="motivoInvalidacao"
                rows={3}
                value={motivoInvalidacao}
                onChange={(e) => setMotivoInvalidacao(e.target.value)}
                placeholder="Ex: Foto ilegível / assinatura em aparelho de terceiro sem identificação do colaborador..."
                className="text-xs resize-none"
                disabled={salvandoInvalidacao}
              />
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>{motivoInvalidacao.trim().length}/{TAMANHO_MINIMO_MOTIVO_INVALIDACAO} caracteres mínimos</span>
                {motivoInvalidacao.trim().length < TAMANHO_MINIMO_MOTIVO_INVALIDACAO && (
                  <span className="text-amber-700">Preencha o motivo com detalhes</span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <Checkbox
                id="reenviarAposInvalidar"
                checked={reenviarAposInvalidar}
                onCheckedChange={(c) => setReenviarAposInvalidar(c === true)}
                disabled={salvandoInvalidacao}
              />
              <label
                htmlFor="reenviarAposInvalidar"
                className="text-xs font-medium cursor-pointer text-slate-800"
              >
                Reenviar notificação com novo link de assinatura agora
              </label>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => {
                setLinhaParaInvalidar(null);
                setMotivoInvalidacao("");
              }}
              disabled={salvandoInvalidacao}
            >
              Cancelar
            </Button>
            <Button
              variant="destructive"
              onClick={confirmarInvalidacao}
              disabled={salvandoInvalidacao || motivoInvalidacao.trim().length < TAMANHO_MINIMO_MOTIVO_INVALIDACAO}
            >
              {salvandoInvalidacao ? "Invalidando..." : "Confirmar Invalidação"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!previa} onOpenChange={(aberto) => !aberto && setPrevia(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Enviar contracheques de {competencia ? mesAno(competencia) : ""}</DialogTitle>
            <DialogDescription>
              O e-mail leva o link de assinatura. O aviso no Telegram só sai depois que o e-mail sair.
            </DialogDescription>
          </DialogHeader>
          {previa && (
            <ul className="space-y-2 text-sm">
              <li>
                <b>{previa.saemHoje} saem agora</b> — o saldo de hoje é de {previa.saldo} e-mail(s).
              </li>
              {previa.vaoParaFila > 0 && (
                <li>
                  <b>{previa.vaoParaFila} vão para a fila</b> e saem sozinhos no próximo dia com saldo,
                  e-mail e Telegram juntos.
                </li>
              )}
              {previa.semEmail.length > 0 && (
                <li className="text-destructive">
                  <b>{previa.semEmail.length} não saem</b>, sem e-mail na ficha:{" "}
                  {previa.semEmail.join(", ")}.
                </li>
              )}
            </ul>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPrevia(null)}>
              Cancelar
            </Button>
            <Button
              disabled={!previa || previa.saemHoje + previa.vaoParaFila === 0}
              onClick={() => {
                setPrevia(null);
                enviar(alvoEnvio, "todos");
              }}
            >
              Confirmar envio
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
