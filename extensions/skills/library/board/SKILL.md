---
name: board
extension: boards
description: >-
  Como fazer e mostrar um quadro (kanban) das issues do tether: um recorte salvo (nome, filtro, jeito de olhar) que a pessoa abre na tela, numa guia ou numa prancheta. Use quando a pessoa pedir 'um quadro', 'um kanban', 'um board', 'quadro de tarefas', 'quadro das issues desta mesa', 'mostra as issues num quadro', ou pedir para mudar ou abrir um quadro que já existe. Um agente pode fazer um quadro por conta própria quando isso ajuda o trabalho dele, depois de ver se já existe um que serve; não use para guardar tarefas: quem guarda é a issue.
---

# board

Um quadro é um recorte salvo das issues: um nome, um filtro (quais issues entram) e um jeito de olhar (`kanban`, `list` ou `panel`). Ele só lê as issues; não muda nenhuma. Fica guardado no tetherd, então o mesmo quadro aberto em dois lugares é um quadro só. Quem muda as issues é a issue; o quadro só as mostra.

## As ferramentas

São as `boards_*` do servidor `tether` (em Claude Code, `mcp__tether__boards_create`, `..._list`, `..._read`, `..._set`, `..._order`, `..._hand`). Podem estar adiadas: se uma não estiver carregada, carregue-a pela busca de ferramentas antes de concluir que não existe. Fora do MCP, a CLI faz o mesmo: `node "$TETHER_CLI" boards <verbo> …`. O quadro se nomeia pelo id (`b_…`) ou pelo link (`tether://board/<id>`).

## Quando fazer um quadro

Quando a pessoa pedir, ou quando ajudar o seu próprio trabalho. Antes, veja com `boards_list` se já existe um que serve:

```
boards_list {}                       # id, nome, jeito de olhar e o filtro em uma linha
boards_read {"board": "b_ab12cd3"}   # um quadro: filtro, agrupamento, mesa fixada, link e quantas issues em cada coluna
```

## Fazer, ler, mudar

```
boards_create {"name": "Tarefas da mesa", "filter": {"mom": ["planning", "impeded", "doing", "presenting"]}}
boards_set {"board": "b_ab12cd3", "name": "Em andamento", "view": "list", "group": "agent"}
```

- `filter` diz quais issues entram, todas as condições juntas: `me` (`any`, `q`, `d`: o que espera a pessoa), `agent` (`{role, not, v: [ids de agente]}`), `tags` (`{how, v}`), `mom` (os momentos: `planning`, `impeded`, `doing`, `presenting`, `closed`), `date`, `text`, `dir` (pastas), `desk` (mesas: `"here"` é a mesa do lugar onde o quadro está aberto, `"none"` são as issues sem mesa, ou ids de mesa). Sem filtro, o quadro novo mostra as issues da mesa em que você está (ou da mesa a que o fixa), e as em aberto quando não há mesa.
- Em `boards_set`, o `filter` troca o filtro inteiro: leia o quadro antes para mudar só uma condição. O que você não disser fica como está.
- `view` é `kanban` (o padrão), `list` ou `panel`; `group` agrupa a lista (`none`, `agent`, `tag`, `tidy`).
- `narrow` diz como um kanban estreito mostra as colunas: `horizontal` (o padrão, trilhos finos), `vertical` (sanfona, uma coluna aberta) ou `tabs` (guias).
- A ordem das colunas é da tela: a pessoa ordena ali, e não há argumento para isso.
- `desk` fixa o quadro numa mesa (o id da mesa); `desk: ""` solta. Sem fixar, o quadro segue a mesa do lugar onde está aberto: um quadro aberto na prancheta de mesa já mostra o que é daquela mesa.
- Filtrar por mesa funciona: a issue carrega a mesa dela. `desk: ["here"]` mostra as issues da mesa do lugar do quadro (a mesa fixada, senão a da prancheta ou da guia, senão a mesa ativa) e troca sozinho quando a mesa troca; fixar o quadro numa mesa o prende a ela.

## A lista, por fala

A pessoa digita para você, ou numa sala, e cada frase faz o mesmo que o gesto dela e responde em uma linha dizendo o que foi feito. O quadro é o último em que ela mexeu na tela (deixe `board` de fora; a resposta diz qual foi). Se não houve nenhum, pergunte qual.

```
boards_order {"ids": ["#12", "#7"]}               # "põe o som do terminal em primeiro": ache a issue em issues_list e ponha o número
boards_set   {"group": "agent"}                    # "agrupa por agente" (none, agent, tag, tidy)
boards_hand  {"agent": "knot", "all": true}        # "knot, faz essa lista"
boards_hand  {"agent": "knot"}                     # "knot, faz essas, nesta ordem": essas = o que ela escolheu na tela
boards_read  {}                                    # "quantas já foram?": a linha "Entrega: Com knot: 2 de 7 já foram"
```

- Na tela do quadro a tag se chama "etiqueta" (a pessoa vê e pode dizer "etiqueta"); "põe a tag" também vale como frase dela. Os argumentos continuam `tags` e `tag`.
- "Põe a tag teclado nessas": `boards_read {}` mostra a linha "Escolhidas: #12, #7" (as que a pessoa escolheu na tela). Para cada uma, leia a issue (`issues_read`) e chame `issues_set {"issue": "#12", "tags": [...as que ela já tem, "teclado"]}`: `tags` troca todas, então leve as antigas junto. Sem a linha, nada está escolhido: pergunte quais. "Escolhidas: 34 (peça para ela confirmar)": pergunte antes.
- Entregar passa para o agente só as issues sem dono ou ainda em planejamento. As que já andam com outro ficam com ele e entram na entrega do mesmo jeito: a resposta diz quantas passam e quantas ficam. O agente que recebe é avisado uma vez, com a lista em ordem.
- Quem tem uma lista entregue é avisado de novo quando a ordem muda, uma vez, 2 s depois do último movimento, e só se a ordem terminou diferente. O aviso diz a nova ordem e que o que você já tem em mãos não se interrompe: termine o que está fazendo e siga a nova ordem.
- "Essas" é o que a pessoa escolheu na tela. Se não há nada escolhido, a ferramenta responde isso: pergunte a ela quais. Com mais de 20, pergunte também antes de entregar.
- "Vamos passar uma por uma" é da tela: a pessoa abre pelo botão do quadro (Uma por uma). Não há ferramenta para isso; diga a ela onde clicar.
- "Desfaz" não é por fala: diga que o desfazer está na própria nota da tela.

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
