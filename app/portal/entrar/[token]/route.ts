// Entrada do portal: troca o link de uso único, mandado pelo bot, por uma
// sessão em cookie.
//
// É uma rota (e não uma página) de propósito — precisa gravar o cookie e
// redirecionar, e o token some da barra de endereço logo em seguida.
//
// LINK ABERTO DUAS VEZES (O.S. 08/12/2026, item 5). Em 07/12/2026 a auditoria
// mostrou o João Marcelo com três links novos, cada um registrado como "Entrou
// no portal" — e ele vendo "esse link já foi usado" nos três. O navegador do
// Telegram carregava o endereço duas vezes: a primeira abertura gastava o
// token e criava a sessão; a segunda, a que ele via, achava o token gasto e
// APAGAVA o cookie da sessão recém-criada. Agora, sem mudar nada para quem
// abre uma vez só (continua um toque):
//   - a mesma abertura repetida até 2 minutos depois entra de novo
//     (lib/portal-auth.ts, SEGUNDOS_TOLERANCIA_REABERTURA);
//   - link recusado com sessão válida neste aparelho vai direto ao portal;
//   - link recusado nunca apaga a sessão.
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { consumirLinkDeAcesso, definirCookieDeSessao, lerSessaoPortal } from "@/lib/portal-auth";
import { registrarAuditoria } from "@/lib/audit";

export const runtime = "nodejs";

// Quem abre o link não é sempre a pessoa. Mensageiros e redes sociais buscam a
// URL para montar o card de preview, e navegadores às vezes pré-carregam — cada
// um desses acessos queimava o token de uso único antes de o colaborador tocar
// na tela. Estes acessos recebem 204 e não consomem nada. Um humano nunca chega
// aqui com essas marcas: navegador de verdade manda `sec-fetch-mode: navigate`.
function ehAcessoAutomatico(req: NextRequest): boolean {
  const ua = (req.headers.get("user-agent") ?? "").toLowerCase();
  const robos = [
    "telegrambot", "whatsapp", "facebookexternalhit", "slackbot", "discordbot",
    "twitterbot", "linkedinbot", "skypeuripreview", "bot", "crawler", "spider",
    "preview", "curl", "wget", "python-requests", "headless",
  ];
  if (robos.some((r) => ua.includes(r))) return true;

  // Prefetch/prerender do navegador — Chrome, Safari e Next mandam um destes.
  const proposito = [
    req.headers.get("purpose"),
    req.headers.get("x-purpose"),
    req.headers.get("sec-purpose"),
    req.headers.get("x-moz"),
    req.headers.get("next-router-prefetch"),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return proposito.includes("prefetch") || proposito.includes("preview") || proposito.includes("prerender");
}

/**
 * Link que não serve mais. Se ESTE navegador já tem sessão válida (o caso do
 * link aberto duas vezes, ou de reabrir uma mensagem antiga), segue direto
 * para o portal — a pessoa já está dentro. Sem sessão, a página que explica o
 * motivo. A sessão nunca é apagada aqui: link velho não derruba quem entrou.
 */
async function destinoDoLinkRecusado(req: NextRequest, motivo: string): Promise<NextResponse> {
  if (await lerSessaoPortal()) {
    return NextResponse.redirect(new URL("/portal", req.nextUrl.origin));
  }
  const destino = new URL("/portal/entrada-invalida", req.nextUrl.origin);
  destino.searchParams.set("motivo", motivo);
  return NextResponse.redirect(destino);
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;

  if (ehAcessoAutomatico(req)) {
    // 204 e nada mais: sem corpo não há o que pôr no card, e o token segue
    // válido esperando a pessoa.
    return new NextResponse(null, { status: 204 });
  }

  const resultado = await consumirLinkDeAcesso(token);
  if (!resultado.ok) return destinoDoLinkRecusado(req, resultado.motivo);

  await definirCookieDeSessao(resultado.sessaoToken, resultado.expiraEm);

  const colaborador = await prisma.colaborador.findUnique({
    where: { id: resultado.colaboradorId },
    select: { nome: true, empresaId: true },
  });
  await registrarAuditoria({
    empresaId: colaborador?.empresaId ?? null,
    acao: "CRIAR",
    entidade: "PortalSessao",
    entidadeId: resultado.colaboradorId,
    resumo: resultado.reabertura
      ? "Entrou no portal reabrindo o mesmo link do Telegram (até 2 min após a entrada)."
      : "Entrou no portal pelo link do Telegram.",
    ator: {
      id: resultado.colaboradorId,
      nome: colaborador?.nome ?? "Colaborador",
      papel: "COLABORADOR",
    },
  });

  return NextResponse.redirect(new URL("/portal", req.nextUrl.origin));
}
