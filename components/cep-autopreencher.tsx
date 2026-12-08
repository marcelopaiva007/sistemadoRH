"use client";

import { useRef, useState } from "react";
import { buscarEnderecoPorCep, cepValido, type EnderecoDoCep } from "@/lib/cep";

// Preenche o endereço a partir do CEP (O.S. 08/12/2026, item 8).
//
// Os formulários de endereço (ficha do RH e "Meu cadastro" do portal) são
// HTML nativo, sem estado controlado — postam FormData direto. Por isso o
// preenchimento acha os campos IRMÃOS pelo `name` dentro do mesmo <form> e
// escreve neles, disparando `input`/`change` para o formulário saber que foi
// alterado (o aviso "Alterações não salvas" depende disso).
//
// Número e complemento nunca são tocados — o CEP não diz o número da casa. O
// foco vai para o Número, que é o que falta digitar.

const CAMPOS: (keyof EnderecoDoCep)[] = ["logradouro", "bairro", "cidade", "uf"];

function escrever(form: HTMLFormElement, name: string, valor: string) {
  const campo = form.elements.namedItem(name);
  if (!(campo instanceof HTMLInputElement) || !valor) return;
  campo.value = valor;
  campo.dispatchEvent(new Event("input", { bubbles: true }));
  campo.dispatchEvent(new Event("change", { bubbles: true }));
}

export function useCepAutopreencher() {
  const [status, setStatus] = useState<"ocioso" | "buscando" | "nao_encontrado">("ocioso");
  const ultimoBuscado = useRef<string | null>(null);

  async function aoMudarCep(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const form = input.form;
    const cep = cepValido(input.value);
    if (!cep) {
      if (status !== "ocioso") setStatus("ocioso");
      return;
    }
    // Mesmo CEP de novo (ex.: o próprio dispatch de change) não busca outra vez.
    if (!form || cep === ultimoBuscado.current) return;
    ultimoBuscado.current = cep;

    setStatus("buscando");
    const endereco = await buscarEnderecoPorCep(cep);
    if (!endereco) {
      setStatus("nao_encontrado");
      return;
    }
    for (const campo of CAMPOS) escrever(form, campo, endereco[campo]);
    setStatus("ocioso");
    const numero = form.elements.namedItem("numeroEndereco");
    if (numero instanceof HTMLInputElement) numero.focus();
  }

  const aviso =
    status === "buscando"
      ? "Buscando o endereço…"
      : status === "nao_encontrado"
        ? "CEP não encontrado — preencha o endereço à mão."
        : null;

  return { aoMudarCep, aviso };
}
