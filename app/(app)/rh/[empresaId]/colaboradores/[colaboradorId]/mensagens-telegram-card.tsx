import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatarDataHoraBrasilia } from "@/lib/datas";

export type MensagemDoBot = { id: string; texto: string; entregue: boolean; erro: string | null; enviadaEm: Date };

/** O que o bot mandou a esta pessoa — para o RH saber o que ela recebeu. */
export function MensagensTelegramCard({ mensagens }: { mensagens: MensagemDoBot[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Mensagens do Telegram</CardTitle>
        <CardDescription>
          As últimas 100 mensagens que o bot enviou ao colaborador, desde a versão 1.233.0. Links de acesso
          aparecem como [link].
        </CardDescription>
      </CardHeader>
      <CardContent>
        {mensagens.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma mensagem registrada ainda.</p>
        ) : (
          <ul className="divide-y divide-border">
            {mensagens.map((m) => (
              <li key={m.id} className="py-3">
                <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="tabular-nums">{formatarDataHoraBrasilia(m.enviadaEm)}</span>
                  {!m.entregue && (
                    <Badge variant="destructive" title={m.erro ?? undefined}>
                      Não entregue
                    </Badge>
                  )}
                </p>
                <p className="mt-1 text-sm whitespace-pre-line">{m.texto}</p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
