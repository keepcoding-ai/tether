---
name: efforts
extension: efforts
description: >-
  Como usar as frentes (efforts) do tether: o registro de um trabalho que dura, com dono, status, agora e próximo, decisões para a pessoa, anotações, anexos, código e um canal próprio. Use SEMPRE que for começar um trabalho de vários passos ou que leve mais que alguns minutos, a cada avanço dele, quando precisar que a pessoa decida algo, quando uma decisão for aberta para você, e ao terminar. Também quando o usuário falar em 'frente', 'effort', 'abre uma frente', 'anota na frente'. Não use para uma resposta rápida nem para tarefa de um passo só.
---

# efforts

Uma frente (na tela da pessoa) é um effort (nas ferramentas): um trabalho que dura. Ela guarda dono, status (`queued` Na fila, `doing` Andando, `stalled` Parado, `review` Para conferir, `done` Concluído), `now` (o que está sendo feito), `next` (o que vem), o corpo em markdown, decisões, anexos, a Atividade (cada mudança e nota, com quem fez) e um canal próprio. Não há trava: qualquer agente pode mexer em qualquer frente, e tudo fica registrado com o autor.

A pessoa acompanha o trabalho pela frente, não pela sua conversa. O que não está nela, para ela, não aconteceu.

Abra ou assuma uma frente por conta própria, sem esperar o pedido, sempre que o trabalho for durar (vários passos ou mais que alguns minutos). Para resposta rápida ou tarefa de um passo, não.

## As ferramentas

São as `efforts_*` do servidor `tether` (em Claude Code, `mcp__tether__efforts_list`, `..._create`, `..._set` etc.). Podem estar adiadas: se uma não estiver carregada, carregue-a pela busca de ferramentas antes de concluir que não existe. Fora do MCP, a CLI faz o mesmo: `node "$TETHER_CLI" efforts <verbo> …`. A frente se nomeia pelo id (`e_…`) ou pelo nome do canal dela.

## Passo a passo

### 1. Ao começar: assumir antes de criar

Antes de criar, veja se já existe uma frente para esse trabalho:

```
efforts_list {"status": "doing"}
efforts_list {}                      # todas, a mais recente primeiro
```

Se uma cobre o trabalho, leia e assuma: `efforts_read {"effort": "e_…"}`; se o dono é outro agente e o trabalho agora é seu, `efforts_owner {"effort": "e_…", "agent": "<seu nome ou slot>"}`. Só se nenhuma cobre, crie:

```
efforts_create {
  "title": "Preparar o relatório de vendas de novembro",
  "request": "Prepare o relatório de vendas de novembro",   // o pedido, como foi feito
  "request_from": "Ana",                                     // quem pediu, se souber
  "now": "levantando os números por região",
  "next": "montar o resumo e os gráficos"
}
efforts_set {"effort": "e_…", "status": "doing"}
```

Quem cria é o dono. Título curto, do que será entregue (não "tarefa 1").

### 2. A cada avanço: anotar e atualizar

Terminou um passo, achou algo, errou e corrigiu, mudou de plano: anote e ajuste agora/próximo.

```
efforts_note {"effort": "e_…", "text": "Números por região prontos (planilha vendas.csv). Sul caiu 12%: conferi, é o feriado, não é erro."}
efforts_set  {"effort": "e_…", "now": "montando o resumo", "next": "gráficos e entrega"}
```

A nota é para quem assumir depois de você, ou para a pessoa que abrir a frente: o que foi feito, o que foi descoberto, onde estão as coisas. Não é diário de cada comando. `efforts_set` com `""` num campo o limpa.

Trabalho de vários passos: mantenha o checklist da frente, um gesto por chamada. `agent` são os seus marcos; `user` é o que fica para a pessoa fazer (não cobre).

```
efforts_check {"effort": "e_…", "op": "add", "text": "Montar o resumo"}                    // list "agent" é o padrão; a resposta traz o id (s1…)
efforts_check {"effort": "e_…", "op": "add", "text": "Gráfico por região", "parent": "s1"}  // s1 vira grupo
efforts_check {"effort": "e_…", "op": "set", "item": "s2", "state": "doing"}               // queued, doing ou done
```

Cada lista é marcada por quem faz o trabalho. Você nunca marca `user`: só a pessoa marca, e o passo nasce a fazer (`add` sem `state`); ali você acrescenta, renomeia, move e tira. A pessoa nunca marca nem altera `agent`. Só troca de lista o passo a fazer, com tudo dentro dele a fazer. 

Você também não muda o que a marca da pessoa quer dizer. Em `user`, um passo feito, ou um grupo com algo feito dentro, fica com o mesmo texto e o mesmo pai (só muda de ordem entre os irmãos), e um passo feito não recebe passos dentro. Tirar ou mover um passo a fazer é recusado quando algum grupo passaria a aparecer como feito. Se o trabalho mudou, acrescente outro passo, a fazer. Tirar um passo feito, ou um grupo inteiro, pode, desde que nenhum grupo acima passe a feito.

`rename`, `move` e `remove` ajustam. O estado de um grupo vem dos passos dentro dele: marque os passos, não o grupo. O progresso conta só os passos sem filhos.

### 3. Status

`doing` enquanto trabalha; `stalled` quando está parado esperando algo (diga o quê em `now` ou numa nota); `queued` se ainda não começou. `review` e `done` vêm do fechamento (passo 6). Uma frente em `doing` sem nota nova há muito tempo parece abandonada: ou anote, ou mude o status para o que é verdade.

### 4. Perguntar à pessoa: pergunta não é nota

Precisa que a pessoa decida ou informe algo para continuar? Abra uma decisão na frente:

```
efforts_ask {"effort": "e_…", "question": "Incluo as vendas canceladas no total?", "options": ["Incluir", "Excluir"]}
efforts_ask {"effort": "e_…", "question": "Qual o prazo para a entrega?"}      // sem options: resposta livre
```

Uma pergunta por decisão, curta, que se responde sem ler a conversa; `options` quando for escolha. A pessoa responde na tela. Enquanto espera, ponha o status em `stalled` se não houver outra coisa a fazer, ou siga no que não depende da resposta (e anote que seguiu assumindo o quê). Depois leia a resposta: `efforts_read` mostra as decisões e as respostas. Se a resposta mudar o plano, anote.

A nota registra o que você fez ou soube; a pergunta pede algo a alguém. Uma pergunta escrita como nota (`efforts_note "Será que incluo as canceladas?"`) não avisa ninguém e ninguém responde.

### 5. Responder uma decisão aberta para você

Se outro agente ou a pessoa abriu uma decisão que cabe a você:

```
efforts_answer {"effort": "e_…", "decision": "d1", "answer": "Excluir, são devoluções"}
efforts_answer {"effort": "e_…", "decision": "d1", "choice": 0}      // a primeira opção é 0
efforts_unanswer {"effort": "e_…", "decision": "d1"}                 // desfaz uma resposta sua dada errada
efforts_edit_decision {"effort": "e_…", "decision": "d1", "question": "…", "options": ["A", "B"]}   // corrige uma decisão ABERTA (o que faltar fica; "options": [] tira a lista; o texto antigo fica na Atividade)
```

### 6. Anexos e código

Arquivo do trabalho que a pessoa vai querer ver: `efforts_attach {"effort": "e_…", "path": "C:\\caminho\\absoluto\\relatorio.pdf"}` (copia para a frente; `name` escolhe outro nome; segredos como `.env` são recusados). `efforts_rename_attachment` e `efforts_detach` ajustam.

Trabalho em repositório: diga qual e em que ramo, uma vez, para a tela mostrar o que o git diz:

```
efforts_code_add {"effort": "e_…", "repo": "C:\\repos\\app", "branch": "feat/relatorio", "delivery": "develop"}
efforts_code_set {"effort": "e_…", "repo": "C:\\repos\\app", "branch": "feat/outro"}   // trocou de ramo
efforts_code {"effort": "e_…"}                                                          // o que o git diz agora (só leitura)
efforts_code_remove {"effort": "e_…", "repo": "C:\\repos\\app"}
```

O tether guarda o lugar, não o estado: commits à frente, merge e push são lidos do git na hora.

### 7. Conferir e fechar

Acabou? Escreva uma última nota com o que foi entregue e onde, e feche:

```
efforts_note  {"effort": "e_…", "text": "Entregue: relatorio-novembro.pdf (anexado). Resumo no topo; pendência: nenhuma."}
efforts_close {"effort": "e_…"}
```

Fechando como agente, a frente vai para `review` (Para conferir): a pessoa olha e conclui. Se ela achar que falta algo, a frente volta (`efforts_reopen`, de volta a `doing`) e você continua da nota que deixou.

## Erros comuns

- **Criar frente duplicada.** Sempre `efforts_list` antes de `efforts_create`. Se já existe uma para o trabalho (mesmo de outro agente), assuma-a.
- **Perguntar numa nota.** Nota não chama ninguém. Quem precisa de resposta usa `efforts_ask`.
- **Perguntar no chat e travar.** A pessoa acompanha pela frente; a pergunta que ela precisa ver vai em `efforts_ask`.
- **Deixar a frente em "Andando" sem anotar.** Cada avanço tem nota e agora/próximo atualizados, e o status diz a verdade.
- **Abrir frente para o que é rápido.** Resposta curta ou tarefa de um passo não precisa de frente.
- **Fechar sem nota final.** Quem confere precisa saber o que foi entregue e onde.
- **Escrever segredo, caminho de segredo ou credencial** em nota, corpo ou anexo. Nunca.
