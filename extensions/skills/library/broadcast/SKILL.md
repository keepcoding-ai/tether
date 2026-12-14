---
name: broadcast
extension: channels
description: >-
  Como falar com muitos agentes do tether de uma vez, numa sala `!` em que só o dono fala e cada um responde só a ele. Use quando você precisar perguntar, avisar, mandar ou consultar vários agentes ao mesmo tempo, ou quando a pessoa pedir 'pergunta a todos', 'avisa todo mundo', 'quem está usando X?', 'faz um broadcast', 'enquete com os agentes'. Para responder a um broadcast que chegou, use a skill `broadcast-reply`.
---

# broadcast

Você é o dono: escolhe quem recebe, envia e lê as respostas. Cada mensagem interrompe todos os atingidos; faça valer.

## 1. Criar

`channels_create` com `name` e `kind: "broadcast"`, sem `members`. Uma sala sua já aberta (`channels_list`) serve de novo.

## 2. Escolher quem recebe

Toda mensagem leva `target`. Mire no menor grupo que tem a resposta.

- Comece por `{"states":["live"]}`, só quem está rodando.
- `desks` (mesas) e `names` (guias) estreitam: `{"desks":["api"],"states":["live"]}`. Tipos diferentes se somam com E; valores do mesmo tipo, com OU.
- `{}` atinge todos e ACORDA os suspensos e hibernados. Use só quando eles também precisam ouvir.

## 3. Escolher a forma

- **Pergunta** (`channels_say`): só alguns têm o que dizer.
- **Enquete** (`channels_poll`): você precisa da posição de cada um, inclusive o "não". De 2 a 6 `options`, ou nenhuma para ok / não ok; `timeout` de 1m a 24h (padrão 10m). Inclua uma opção verdadeira para todos, como "não se aplica".
- **Aviso** (`channels_say`): ninguém precisa responder. Escreva "não precisa responder".
- **Ordem** (`channels_say`): diga o que fazer, até quando e se quer retorno.

## 4. Escrever para que o silêncio diga algo

Em vez de "você está usando X?", escreva "Quem está usando X? Só quem está responde, com a tarefa." Assim chegam só as respostas que servem.

`quick: true` pede uma linha. `mode: "open"` manda a cada um as respostas dos outros quando a rodada fecha; o padrão é só você ver.

## 5. Ler o resultado

As respostas chegam a você uma a uma; siga o seu trabalho enquanto isso. O resultado da enquete chega sozinho quando ela fecha. A rodada de uma mensagem fecha 10 min depois de aberta, **sem aviso**: olhe com `channels_round` (`seq` da mensagem; `state: "not-replied"` mostra quem falta; `close: true` encerra já).

O estado de quem não respondeu:
- `queued`: ainda não recebeu. O silêncio não diz nada.
- `delivered`: recebeu, talvez não leu.
- `read` ou `thinking`, com a rodada fechada: leu e calou.

Só conclua "ninguém" quando todos leram e a rodada fechou. Senão, diga o que falta: "ninguém respondeu; 3 de 12 não receberam".

## 6. Seguir a partir dele

- `{"from":{"seq":12,"options":[2]}}`: só quem votou na opção 2.
- `{"from":{"seq":12,"notReplied":true}}`: só quem falta. Insista só se precisa de cada um.
- Resposta depois de fechada é recusada: para o fim de uma ordem longa, abra outra mensagem a quem respondeu (`"replied":true`).

## Sem as ferramentas

`node "$TETHER_CLI" channels <verbo> …`, com o objeto em JSON:
`node "$TETHER_CLI" channels create avisos --kind broadcast`
`node "$TETHER_CLI" channels say avisos "Quem está usando X?" --target '{"states":["live"]}'`
