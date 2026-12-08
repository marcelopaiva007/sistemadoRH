// Busca de endereço pelo CEP (O.S. 08/12/2026, item 8).
//
// Quem consulta é o navegador, direto no ViaCEP (gratuito, sem chave, com
// CORS liberado) — o servidor do FASTMAI não entra no caminho, e o CEP é o
// único dado que sai. Falha do ViaCEP nunca bloqueia nada: o endereço
// continua sendo digitável à mão, como sempre foi.
//
// Módulo puro (sem React, sem Prisma): o formato da resposta e o CEP válido
// são regras que valem para a ficha do RH e para o portal do colaborador.

/** Só os dígitos, e só se forem os 8 de um CEP. */
export function cepValido(valor: string | null | undefined): string | null {
  const d = (valor ?? "").replace(/\D/g, "");
  return d.length === 8 ? d : null;
}

/** "58000000" → "58000-000". Valor fora do formato volta como veio. */
export function formatarCep(valor: string | null | undefined): string {
  const d = cepValido(valor);
  return d ? `${d.slice(0, 5)}-${d.slice(5)}` : (valor ?? "");
}

export type EnderecoDoCep = {
  logradouro: string;
  bairro: string;
  cidade: string;
  uf: string;
};

/**
 * Converte a resposta do ViaCEP. `null` para CEP inexistente (`{"erro": true}`)
 * ou resposta fora do formato — nunca lança.
 */
export function enderecoDaRespostaViaCep(json: unknown): EnderecoDoCep | null {
  if (!json || typeof json !== "object") return null;
  const r = json as Record<string, unknown>;
  if (r.erro === true || r.erro === "true") return null;
  const texto = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const endereco = {
    logradouro: texto(r.logradouro),
    bairro: texto(r.bairro),
    cidade: texto(r.localidade),
    uf: texto(r.uf).toUpperCase().slice(0, 2),
  };
  // Sem cidade e UF a resposta não serve para nada.
  if (!endereco.cidade || !endereco.uf) return null;
  return endereco;
}

/** Consulta o ViaCEP. `null` em qualquer falha (rede, tempo, CEP inexistente). */
export async function buscarEnderecoPorCep(cep: string, tempoLimiteMs = 6000): Promise<EnderecoDoCep | null> {
  const d = cepValido(cep);
  if (!d) return null;
  const controle = new AbortController();
  const timer = setTimeout(() => controle.abort(), tempoLimiteMs);
  try {
    const resposta = await fetch(`https://viacep.com.br/ws/${d}/json/`, { signal: controle.signal });
    if (!resposta.ok) return null;
    return enderecoDaRespostaViaCep(await resposta.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
