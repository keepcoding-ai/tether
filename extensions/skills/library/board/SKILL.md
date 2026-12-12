---
name: board
extension: boards
description: >-
  Como fazer e mostrar um quadro (kanban) das issues do tether: um recorte salvo (nome, filtro, jeito de olhar) que a pessoa abre na tela, numa guia ou numa prancheta. Use quando a pessoa pedir 'um quadro', 'um kanban', 'um board', 'quadro de tarefas', 'quadro das issues desta mesa', 'mostra as issues num quadro', ou pedir para mudar ou abrir um quadro que já existe. Um agente pode fazer um quadro por conta própria quando isso ajuda o trabalho dele, depois de ver se já existe um que serve; não use para guardar tarefas: quem guarda é a issue.
---

# board

Um quadro é um recorte salvo das issues: um nome, um filtro (quais issues entram) e um jeito de olhar (`kanban`, `list` ou `panel`). Ele só lê as issues; não muda nenhuma. Fica guardado no tetherd, então o mesmo quadro aberto em dois lugares é um quadro só. Quem muda as issues é a issue; o quadro só as mostra.

## As ferramentas

São as `boards_*` do servidor `tether` (em Claude Code, `mcp__tether__boards_create`, `..._list`, `..._read`, `..._set`). Podem estar adiadas: se uma não estiver carregada, carregue-a pela busca de ferramentas antes de concluir que não existe. Fora do MCP, a CLI faz o mesmo: `node "$TETHER_CLI" boards <verbo> …`. O quadro se nomeia pelo id (`b_…`) ou pelo link (`tether://board/<id>`).

## Quando fazer um quadro

Quando a pessoa pedir, ou quando ajudar o seu próprio trabalho. Antes, veja com `boards_list` se já existe um que serve:

```
boards_list {}                       # id, nome, jeito de olhar e o filtro em uma linha
boards_read {"board": "b_ab12cd3"}   # um quadro: filtro, agrupamento, mesa fixada, link e quantas issues em cada coluna
```

## Fazer, ler, mudar

```
boards_create {"name": "Tarefas da mesa", "filter": {"mom": ["planning", "doing", "presenting"]}}
boards_set {"board": "b_ab12cd3", "name": "Em andamento", "view": "list", "group": "agent"}
```

- `filter` diz quais issues entram, todas as condições juntas: `me` (`any`, `q`, `d`: o que espera a pessoa), `agent` (`{role, not, v: [ids de agente]}`), `tags` (`{how, v}`), `mom` (os momentos: `planning`, `doing`, `presenting`, `closed`), `date`, `text`, `dir` (pastas), `desk` (mesas: `"here"` é a mesa do lugar onde o quadro está aberto, `"none"` são as issues sem mesa, ou ids de mesa). Sem filtro, o quadro novo mostra as issues em aberto.
- Em `boards_set`, o `filter` troca o filtro inteiro: leia o quadro antes para mudar só uma condição. O que você não disser fica como está.
- `view` é `kanban` (o padrão), `list` ou `panel`; `group` agrupa a lista (`none`, `agent`, `tag`, `tidy`).
- A ordem das colunas é da tela: a pessoa ordena ali, e não há argumento para isso.
- `desk` fixa o quadro numa mesa (o id da mesa); `desk: ""` solta. Sem fixar, o quadro segue a mesa do lugar onde está aberto: um quadro aberto na prancheta de mesa já mostra o que é daquela mesa.
- Filtrar por mesa funciona: a issue carrega a mesa dela. `desk: ["here"]` mostra as issues da mesa do lugar do quadro (a mesa fixada, senão a da prancheta ou da guia, senão a mesa ativa) e troca sozinho quando a mesa troca; fixar o quadro numa mesa o prende a ela.

## Abrir na tela

As ferramentas não abrem painel. Quem abre é o link, pela CLI do tether; `boards_create` e `boards_read` respondem o link do quadro:

```
node "$TETHER_CLI" focus tether://board/b_ab12cd3 --pad desk --front      # na prancheta da mesa
node "$TETHER_CLI" focus tether://board/b_ab12cd3 --pad panel --front     # na prancheta deste painel
node "$TETHER_CLI" focus tether://board/b_ab12cd3 --pad global --front    # na prancheta global
node "$TETHER_CLI" focus tether://board/b_ab12cd3 --front                 # numa guia
```

Quando a pessoa pede um quadro, mostrá-lo é o pedido: abra com `--front`, que o traz para a frente. Um quadro que o agente faz por conta própria abre sem `--front`: entra na prancheta e a guia avisa, em segundo plano. No PowerShell, `$env:TETHER_CLI`.

## Exemplo

A pessoa diz: "cria um quadro de tarefas para esta mesa na prancheta de mesa". Faça:

```
boards_create {"name": "Tarefas da mesa"}
```

Leia o link na resposta e abra:

```
node "$TETHER_CLI" focus tether://board/<id> --pad desk --front
```

Na prancheta de mesa o quadro já segue a mesa do lugar; diga à pessoa o que o quadro mostra (a resposta traz o filtro em uma frase) e, se o filtro trouxer `desk: ["here"]`, que ele troca de issues quando a mesa troca.
