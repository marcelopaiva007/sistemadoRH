// Resumo mensal de alertas do RH — um único e-mail por pessoa por mês.
//
// Pedido do CEO em 13/12/2026: os alertas chegavam um e-mail por situação,
// todo dia às 10h, repetindo a mesma frase (ex.: "3 desligamentos no setor
// Vendas" por 16 dias seguidos). Virou ruído — a maioria ficava sem ler ou ia
// para a lixeira. Agora:
//   - a detecção continua DIÁRIA (lib/alertas.ts) e alimenta a Central de
//     Sinais, onde fica o acompanhamento do dia a dia;
//   - o e-mail sai UMA vez por mês, juntando os três tipos (desligamentos
//     concentrados, plano de ação vencido, taxa de resposta baixa), com quem
//     saiu, gestor, causa e link para a tela;
//   - cada pessoa recebe só o que é das empresas/setores dela, num e-mail só.
//
// Quando sai: na primeira rodada do cron entre os dias 1 e 7 do mês (janela de
// folga para o caso de o SMTP ou o teto diário falharem no dia 1). Controle
// de "já saiu este mês" pela tabela EmailEnviado, chave
// `alerta:resumo-mensal:AAAA-MM:<email>` — o dedupe do sendEmail é só do dia,
// por isso a checagem do mês fica aqui.
//
// Remetente neutro ("Sistema do RH"): o sistema é produto FASTMAI e vai para
// outros clientes — não pode sair com nome de marca de cliente.
//
// Desde a v1.221.0 (13/12/2026), quem dirige (ADMIN e DIRETORIA) recebe neste
// mesmo e-mail o RELATÓRIO GERENCIAL do mês (lib/relatorio-gerencial-mensal.ts)
// antes dos alertas — mesmo em mês sem alerta nenhum. E os alertas de quem
// dirige passam a respeitar o escopo dela: diretoria presa a uma marca não
// recebe mais alerta de CNPJ de outra marca.
import { prisma } from "@/lib/prisma";
import { sendEmail, normalizarEmail, hojeBrasiliaYmd } from "@/lib/email";
import type { ItemAlerta, TipoItemAlerta } from "@/lib/alertas";
import { montarPanorama, registrarPlanoDoRelatorio, renderizarPanorama, type Panorama } from "@/lib/relatorio-gerencial-mensal";
import { hojeUTC } from "@/lib/datas";

/** Quem dirige e o que enxerga — montado pela rota (depende de lib/rh-auth-guard). */
export type Dirigente = { email: string; nome: string; escopo: string[] };

const DIA_LIMITE_DO_ENVIO = 7;
const REMETENTE = "Sistema do RH";

const MESES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

const SECOES: { tipo: TipoItemAlerta; titulo: string; tela: string; rotuloLink: string }[] = [
  { tipo: "AL10", titulo: "Desligamentos concentrados (3 ou mais no mesmo setor em 90 dias)", tela: "desligamentos", rotuloLink: "Abrir Desligamentos" },
  { tipo: "AL09", titulo: "Planos de ação vencidos", tela: "sinais", rotuloLink: "Abrir Central de Sinais" },
  { tipo: "AL08", titulo: "Taxa de resposta baixa em pesquisa aberta", tela: "sinais", rotuloLink: "Abrir Central de Sinais" },
];

export type ResultadoResumoMensal = {
  pulado?: string;
  destinatarios: number;
  enviados: number;
  jaEnviadosNoMes: number;
  erros: number;
  relatoriosGerenciais: number;
  acoesRegistradas: number;
};

function escapar(t: string): string {
  return t
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function linkDaTela(empresaId: string, tela: string): string | null {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  return base ? `${base}/rh/${empresaId}/${tela}` : null;
}

/** Agrupa os itens por pessoa (e-mail normalizado), sem repetir o mesmo item. */
export function agruparPorDestinatario(itens: ItemAlerta[]): Map<string, { nome: string; itens: ItemAlerta[] }> {
  const porPessoa = new Map<string, { nome: string; itens: ItemAlerta[] }>();
  for (const item of itens) {
    for (const d of item.destinatarios) {
      if (!d.email) continue;
      const email = normalizarEmail(d.email);
      const atual = porPessoa.get(email) ?? { nome: d.nome, itens: [] };
      // A mesma pessoa pode aparecer como diretoria E gestor do setor.
      if (!atual.itens.includes(item)) atual.itens.push(item);
      porPessoa.set(email, atual);
    }
  }
  return porPessoa;
}

/** Monta assunto, texto e HTML do resumo de uma pessoa. Puro — testável sem banco. */
export function montarResumo(
  nome: string,
  itens: ItemAlerta[],
  ano: number,
  mes: number,
  panorama: { dados: Panorama; html: string; texto: string } | null = null,
) {
  const rotuloMes = `${MESES[mes - 1]}/${ano}`;
  const assunto = panorama
    ? `[RH] Relatório gerencial de RH — ${panorama.dados.mesRotulo}${panorama.dados.pontosDeAtencao.length ? ` (${panorama.dados.pontosDeAtencao.length} pontos de atenção)` : ""}`
    : `[RH] Resumo mensal de alertas — ${rotuloMes} (${itens.length} ${itens.length === 1 ? "item" : "itens"})`;

  const texto: string[] = [`Olá, ${nome}.`, ""];
  const html: string[] = [
    `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;max-width:760px">`,
    `<p>Olá, ${escapar(nome)}.</p>`,
  ];
  if (panorama) {
    html.push(panorama.html);
    texto.push(panorama.texto, "");
    if (itens.length) {
      html.push(`<h2 style="font-size:17px;margin:28px 0 4px">Alertas em aberto hoje (${itens.length})</h2>`);
      texto.push(`ALERTAS EM ABERTO HOJE (${itens.length})`);
    }
  } else {
    texto.push(`Resumo dos alertas do RH em ${rotuloMes}:`);
    html.push(`<p>Resumo dos alertas do RH em <strong>${escapar(rotuloMes)}</strong>. O acompanhamento do dia a dia fica na Central de Sinais do sistema.</p>`);
  }

  for (const secao of SECOES) {
    const daSecao = itens.filter((i) => i.tipo === secao.tipo);
    if (daSecao.length === 0) continue;
    texto.push("", `== ${secao.titulo} (${daSecao.length}) ==`);
    html.push(`<h3 style="margin:24px 0 8px;font-size:15px;border-bottom:1px solid #ddd;padding-bottom:4px">${escapar(secao.titulo)} (${daSecao.length})</h3>`);

    // Agrupado por empresa: o link leva à tela daquela empresa.
    const porEmpresa = new Map<string, ItemAlerta[]>();
    for (const i of daSecao) porEmpresa.set(i.empresaId, [...(porEmpresa.get(i.empresaId) ?? []), i]);

    for (const [empresaId, doGrupo] of porEmpresa) {
      const empresaNome = doGrupo[0].empresaNome;
      const link = linkDaTela(empresaId, secao.tela);
      texto.push("", empresaNome);
      html.push(`<p style="margin:12px 0 4px"><strong>${escapar(empresaNome)}</strong></p><ul style="margin:0 0 8px;padding-left:20px">`);
      for (const item of doGrupo) {
        texto.push(`- ${item.titulo}`);
        for (const d of item.detalhes) texto.push(`    • ${d}`);
        html.push(`<li style="margin-bottom:6px">${escapar(item.titulo)}`);
        if (item.detalhes.length) {
          html.push(`<ul style="margin:4px 0;padding-left:18px;color:#444">`);
          for (const d of item.detalhes) html.push(`<li>${escapar(d)}</li>`);
          html.push(`</ul>`);
        }
        html.push(`</li>`);
      }
      html.push(`</ul>`);
      if (link) {
        texto.push(`  ${secao.rotuloLink}: ${link}`);
        html.push(`<p style="margin:0 0 12px"><a href="${escapar(link)}">${escapar(secao.rotuloLink)} →</a></p>`);
      }
    }
  }

  texto.push("", "Este e-mail sai uma vez por mês, no início do mês.");
  html.push(`<p style="margin-top:24px;color:#777;font-size:12px">Este e-mail sai uma vez por mês, no início do mês. Sem situações em aberto, não há e-mail.</p></div>`);

  return { assunto, texto: texto.join("\n"), html: html.join("") };
}

/**
 * Envia o e-mail do mês para quem ainda não recebeu. `forcar` ignora a janela
 * dos dias 1–7 (disparo manual), mas nunca manda duas vezes no mesmo mês.
 * `carregarDirigentes` (da rota) só é chamado depois da checagem da janela —
 * fora dela, nada pesado roda.
 */
export async function enviarResumoMensalDeAlertas(
  itens: ItemAlerta[],
  opts: { forcar?: boolean; carregarDirigentes?: () => Promise<Dirigente[]> } = {},
): Promise<ResultadoResumoMensal> {
  const [ano, mes, dia] = hojeBrasiliaYmd().split("-").map(Number);
  const base = { destinatarios: 0, enviados: 0, jaEnviadosNoMes: 0, erros: 0, relatoriosGerenciais: 0, acoesRegistradas: 0 };

  if (!opts.forcar && dia > DIA_LIMITE_DO_ENVIO) {
    return { ...base, pulado: `resumo mensal só sai entre os dias 1 e ${DIA_LIMITE_DO_ENVIO}` };
  }

  const dirigentes = new Map<string, Dirigente>();
  for (const d of (await opts.carregarDirigentes?.()) ?? []) {
    if (d.escopo.length) dirigentes.set(normalizarEmail(d.email), d);
  }

  const porPessoa = agruparPorDestinatario(itens);
  for (const [email, d] of dirigentes) {
    const atual = porPessoa.get(email);
    // Quem dirige só vê alerta do que enxerga no sistema.
    const doEscopo = (atual?.itens ?? []).filter((i) => d.escopo.includes(i.empresaId));
    porPessoa.set(email, { nome: atual?.nome ?? d.nome, itens: doEscopo });
  }
  if (porPessoa.size === 0) return { ...base, pulado: "ninguém para receber" };

  const competencia = `${ano}-${String(mes).padStart(2, "0")}`;
  const resultado = { ...base, destinatarios: porPessoa.size };
  const panoramas = new Map<string, Promise<Panorama | null>>();
  const hoje = hojeUTC();

  for (const [email, { nome, itens: daPessoa }] of porPessoa) {
    const chave = `alerta:resumo-mensal:${competencia}:${email}`;
    const jaSaiu = await prisma.emailEnviado.findFirst({ where: { chave, ok: true }, select: { id: true } });
    if (jaSaiu) {
      resultado.jaEnviadosNoMes++;
      continue;
    }

    let panorama: { dados: Panorama; html: string; texto: string } | null = null;
    const dirigente = dirigentes.get(email);
    if (dirigente) {
      const k = [...dirigente.escopo].sort().join(",");
      if (!panoramas.has(k)) {
        const escopo = dirigente.escopo;
        // Monta e grava o plano uma vez por escopo; a gravação é idempotente
        // (chaveOrigem única), então rodar de novo no mês não duplica nada.
        panoramas.set(
          k,
          montarPanorama(escopo, hoje).then(async (dados) => {
            if (dados) {
              try {
                resultado.acoesRegistradas += await registrarPlanoDoRelatorio(escopo, dados);
              } catch (e) {
                console.error("[resumo-mensal] falha ao registrar o plano de ação:", e);
              }
            }
            return dados;
          }),
        );
      }
      try {
        const dados = await panoramas.get(k)!;
        if (dados) {
          const link = linkDaTela(dirigente.escopo[0], "desligamentos");
          panorama = { dados, ...renderizarPanorama(dados, link) };
          resultado.relatoriosGerenciais++;
        }
      } catch (e) {
        // Sem panorama, o e-mail ainda sai com os alertas — falha no relatório não pode calar o alerta.
        console.error("[resumo-mensal] falha ao montar o relatório gerencial:", e);
      }
    }
    if (!panorama && daPessoa.length === 0) continue;

    const { assunto, texto, html } = montarResumo(nome, daPessoa, ano, mes, panorama);
    const envio = await sendEmail({
      to: email,
      subject: assunto,
      text: texto,
      html,
      fromName: REMETENTE,
      origem: "ALERTA_RH",
      chave,
    });
    if (envio.ok) resultado.enviados++;
    else resultado.erros++;
  }

  return resultado;
}
