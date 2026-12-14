# O "pronto" do tether de bolso, item a item

Cada item do pronto do app web (`remote/web`) e o teste que o prova. Os e2e passam pelo relay de verdade, com o cliente web
de verdade num Chromium e um tetherd de bancada; os unitários cobrem as regras puras. Celular = 390 px, tablet = 1024 px.

Rodar (sem nenhuma variável `TETHER_*`): `node --import ./test/svg-hook.mjs --test --test-concurrency=1 <arquivo>`.

| # | Pronto | 390 px | 1024 px |
|---|--------|--------|---------|
| 1 | Abre o app e vê os chats (Diretos e canais) e os itens; nada da Regência | `test/e2e/remote.web-bolso.test.ts` › "390 px: parear, proteger e destrancar; a casa abre em Conversas, com o Direto do agente e o canal, sem nada da Regência" e "390 px: Itens lista o que o catálogo declara, …"; Frentes: `remote.web-items.test.ts` › "390 px: uma frente responde a decisão com um toque"; Notas, Prévias, Processos: `remote.web-notes.test.ts` › "390 px: parear e destrancar; Itens tem Notas, Prévias e Processos, e Substituições não" | `remote.web-bolso.test.ts` › "1024 px: duas colunas, a lista à esquerda e o Direto, o item ou o canal aberto à direita" (Conversas e a lista de Itens) |
| 2 | Abre o Direto e vê o que o agente está fazendo, contado por ele | `remote.web-bolso.test.ts` › "390 px: o Direto abre na tela inteira com os eventos da conversa, e uma fala nova do agente chega sozinha" | `remote.web-bolso.test.ts` › "1024 px: duas colunas, …" (o mesmo Direto à direita) |
| 3 | Escreve no Direto, o agente recebe, e o terminal dele no PC mostra a mesma conversa | `remote.web-bolso.test.ts` › "390 px: escrever no Direto chega ao agente e ao terminal dele no PC; …" (transcript do agente e a tela do painel, `read-screen`, que mostra o texto literal enviado) | `remote.web-bolso.test.ts` › "1024 px: escrever no Direto ao lado da lista chega ao agente e ao terminal dele; o cartão responde com um toque" |
| 4 | Responde com um toque quando o agente pergunta ou pede permissão | `remote.web-bolso.test.ts` › "390 px: escrever no Direto …; a pergunta dele vira um cartão e um toque responde" (a escolha chega à tela do agente) | `remote.web-bolso.test.ts` › "1024 px: escrever no Direto ao lado da lista …; o cartão responde com um toque" |
| 5 | Abre uma issue ou um quadro e mexe nele | `remote.web-items.test.ts` › "390 px: a issue abre sozinha na tela; responder a pergunta, editar o título, fechar e reabrir chegam à máquina" e "390 px: um quadro mostra as colunas; o ato num cartão fecha a issue, …" | `remote.web-items.test.ts` › "1024 px: a lista do item à esquerda e a coisa aberta à direita" |
| 6 | No tablet é o mesmo app, aproveitando a tela maior | — | `remote.web-bolso.test.ts`, `remote.web-items.test.ts`, `remote.web-notes.test.ts` › os testes "1024 px: …" (duas colunas); regra `layoutOf` em `test/unit/remote.web-bolso.test.ts` › "one screen at a time under 768 px, two columns from there on" |
| 7 | Uma feature nova declara pelo inventário do núcleo se vai ao app e como; o app a mostra sem ninguém mexer nele | `test/unit/remote.web-bolso.test.ts` › "pronto 7: a new feature declares `remote: 'item'` in its manifest and \"Itens\" shows it, …"; e2e `remote.web-bolso.test.ts` › "390 px: Itens lista o que o catálogo declara, até uma feature que o app web não conhece; …" (a feature de bancada "Planilhas" abre a tela genérica) | `remote.web-bolso.test.ts` › "1024 px: duas colunas, …" (Planilhas na lista e na tela genérica) |

## A tela genérica

Uma linha de Itens para a qual o app não tem tela própria abre a tela genérica: o ícone e o nome que a declaração trouxe,
e a frase "Abre no tether do computador". Nomes e ícones vêm só do catálogo (`chats.catalog`); o app não guarda tabela de
nomes. Aparelhos (`remote.devices`) abre a tela genérica.

## A base

`test/e2e/remote.skeleton.test.ts` prova o caminho do aparelho: parear, voltar com o bilhete guardado direto em Conversas,
offline e de volta sozinho, e revogar na máquina devolve à tela de pareamento.
