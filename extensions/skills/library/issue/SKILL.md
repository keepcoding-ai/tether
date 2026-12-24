---
name: issue
extension: issues
description: >-
  Como manter uma issue do tether: o assunto que você e a pessoa tocam juntos, com dono, perguntas para ela, o seu plano, o que é dela fazer e os entregáveis, que ela aprova ou devolve. Use quando a pessoa pedir para abrir uma issue ou falar em 'issue', 'abre uma issue', 'anota na issue'; quando já houver uma issue aberta para o trabalho que você faz (veja com `issues_list`); a cada avanço dele; quando precisar que a pessoa decida algo; quando receber um aviso do tether sobre uma issue; e ao entregar. Não abra issue por conta própria para uma resposta rápida nem para tarefa de um passo só.
---

# issue

Uma issue é um assunto que você e a pessoa resolvem juntos. Ela guarda dono (`owner`), para quem é (`to`, a pessoa por padrão), a descrição (que começa pela visão de quem pediu) e quatro listas: perguntas (`q1`…), o plano do agente (`p1`…), o que é da pessoa fazer (`y1`…) e os entregáveis, que ela aprova ou devolve (`d1`…), e também o que a issue usa na máquina (`u1`…, seção 10). Cada verificação da passlist de um entregável também tem id (`c7`…). A Atividade registra quem fez o quê. Não há trava entre agentes; a fase (planejando, impedida, andando, apresentando, encerrada) vem dos itens, ninguém a escreve.

- Apresentando: todos os entregáveis estão prontos e nada está pendente.
- Andando: há um passo em `doing` ou uma entrega devolvida.
- Impedida: a issue já começou e nada a faz andar (nem passo em `doing`, nem entrega devolvida). Ela mostra de quem é a vez e por quê.
- Planejando: ainda não começou. Começa no primeiro passo em `doing` (ou já marcado `blocked` ou `done`) ou na primeira entrega.
- Issue suspensa ou hibernada nunca está andando: ninguém a toca.

Marque `doing` só no que está sendo tocado agora, e tire a marca quando parar. Uma issue que já começou não volta sozinha para o planejamento; só `issues_set {"issue": 12, "started": false}` a leva de volta, com nenhum passo em `doing`, e isso encerra os impedimentos dela.

A pessoa abre a issue para saber de tudo sem lhe perguntar. O que não está nela, para ela, não aconteceu: a issue nunca fica atrás da conversa.

Se você é o dono desta issue, carregue antes a skill `conduct-issue`: é lá que está quem o dono é e como ele age (o regente da issue). Esta skill é o manual das ferramentas.

## As ferramentas

São as `issues_*` do servidor `tether` (em Claude Code, `mcp__tether__issues_list`, `..._read`, `..._plan` etc.). Podem estar adiadas: se uma não estiver carregada, carregue-a pela busca de ferramentas antes de concluir que não existe. Fora do MCP, a CLI faz o mesmo: `node "$TETHER_CLI" issues <verbo> …`. Ao falar com a pessoa, cite a issue como `#16`; `#nome` é canal. A issue se nomeia pelo número (`12`, `#12`), pelo id (`i_…`) ou pelo link (`tether://issue/<id>?item=p3`); `issues_link` dá o endereço.

## 1. Quando abrir, quando assumir

Abra uma issue só quando a pessoa pedir. Se já existe uma para o trabalho, mantenha essa:

```
issues_list {"text": "relatório"}              # abertas, a mais recente primeiro; "closed": true inclui as fechadas
issues_list {"workflow": "<id do fluxo>", "closed": true}   # só as que seguem esse fluxo compartilhado
issues_read {"issue": 12}                      # leitura curta; veja o passo 2
issues_set  {"issue": 12, "owner": "<seu nome ou slot>"}   # se o trabalho agora é seu
```

**Recebeu uma issue?** Leia-a. Se a visão não está escrita, descubra-a antes de escrever entregáveis: na conversa de onde a issue veio, ou perguntando com `issues_ask`. Com a visão, escreva os entregáveis que a tornam material e depois, com `issues_plan`, o plano que os constrói: é por ele que a pessoa vê o que você entendeu. Pergunte o que trava e toque o resto, marcando cada passo.

Só se nenhuma cobre, e a pessoa pediu:

```
issues_create {
  "title": "Achar o cliente na hora do pedido",
  "vision": "Ana atende o telefone já sabendo quem é o cliente.\n\n- v1: Busca. O cliente aparece pelo nome ou pelo telefone.\n- v2: Histórico. O último pedido dele está à vista.",
  "description": "O pedido, como foi feito, e o que a pessoa espera receber.",
  "plan": "Busca\n  Por nome\n  Por telefone\nÚltimo pedido na ficha",
  "deliverables": [{"text": "Busca de clientes", "description": "O campo no balcão que abre a ficha do cliente com o último pedido", "passlist": ["parte do nome já encontra o cliente", "o telefone encontra o cliente com ou sem traço", "a ficha mostra o último pedido"], "topics": ["v1", "v2"]}]
}
```

O dono é você (`owner`) e a issue é para a pessoa (`to`), a menos que você diga outra coisa. Título curto, do que será entregue.

**A visão** é de quem está em `to`, nas palavras dessa pessoa: uma frase que diz o todo e os tópicos (`v1`, `v2`…), cada um um fato afirmado no presente. O molde e as regras estão na skill `vision`. `issues_read` a traz inteira e diz qual tópico ainda está sem entrega e qual entrega está fora dela.

```
issues_set  {"issue": 12, "vision": "<a frase que diz o todo>\n\n- v1: <Rótulo>. …\n- v2: <Rótulo>. …", "why": "ela pediu no canal para ver também por vendedor"}
issues_item {"issue": 12, "ids": ["d2"], "topics": ["v1", "v2"]}      # a que a entrega serve; [] desliga
issues_read {"issue": 12, "item": "v1"}                                # um tópico e as entregas dele
```

Mande sempre a visão inteira: o tópico que fica de fora sai, o que muda de texto mantém o `v1:`, e o novo vai sem rótulo. Ao mudar a visão de outro, `why` é obrigatório; ela vale na hora e fica marcada para o dono, que pode voltar como estava. Trocar a `description` mantém a visão.

**O entregável** é o que torna material a visão da issue. É a peça que o trabalho deixa existindo e que faz a visão acontecer. Ele tem a forma que a visão pedir: um programa, um texto, uma resposta, uma decisão. Cada entregável tem:

- um nome, que diz qual é a peça;
- uma descrição, que diz o que ela é;
- os pontos da visão a que serve. Todo ponto da visão tem ao menos um entregável, e todo entregável serve a ao menos um ponto;
- uma passlist: o conjunto de verificações, definido junto com o entregável, que o agente executa sobre a peça pronta para confirmar que ela corresponde ao que foi planejado. Ela é curta: uma ou poucas verificações, cada uma sobre algo que se vê na peça.

O plano é o caminho que o agente percorre para construir os entregáveis.

Nos campos: `text` leva o nome; `description`, a descrição; `passlist`, as verificações, cada uma separada; `topics`, os pontos.

## 2. Ler sem gastar

`issues_read {"issue": 12}` é curto de propósito: propriedades, o que espera a pessoa, o que foi devolvido, os marcos em andamento com as linhas que faltam, e o resto só contado. Para mais, peça o que precisa:

```
issues_read {"issue": 12, "item": "p3"}           # um item inteiro; um item do plano traz o ramo dele
issues_read {"issue": 12, "section": "plan"}      # uma lista inteira: questions, plan, yours, deliverables
issues_read {"issue": 12, "activity": true}       # as últimas entradas: quem fez o quê
issues_read {"issue": 12, "all": true}            # tudo, sem cortes (pode ser longo)
```

Depois de compactar, leia a issue de novo: ela é o que lhe devolve o fio.

## 3. Manter a issue viva

A pessoa também escreve na issue. Você mexe na parte que mudou, nunca reescreve o todo de memória, e antes de dizer que anotou algo lê a issue e vê lá, no lugar certo.

**Plano.** O plano é seu: marcos no primeiro nível, os passos dentro. Um marco termina numa coisa que um comando prova. Escreva muitas linhas de uma vez com `issues_plan`, em recuo de 2 espaços por nível (`- ` no começo é item parado, não marcador de lista; veja a ferramenta):

```
issues_plan {"issue": 12, "outline": "Montar o resumo\n  Texto do topo\n  Gráfico por região | a pessoa pediu por região"}
issues_plan {"issue": 12, "outline": "Revisar os números", "under": "p4"}      # dentro de um item
```

A cada passo, no passo em que acontece, mude o estado dos itens (`issues_item`, vários ids de uma vez):

```
issues_item {"issue": 12, "ids": ["p2"], "state": "doing"}
issues_item {"issue": 12, "ids": ["p2", "p3"], "state": "done"}
issues_item {"issue": 12, "ids": ["p6"], "state": "parked"}                     # deixado de lado, ainda à vista
```

**Impedimento.** Impedir é dizer o que segura o passo e o que vai soltá-lo. O tether só aceita `blocked` com o motivo (`reason`), a saída e o que se espera (`wait`), e todo impedimento guarda um prazo para rever (`review`). `free` é em GB; `review` em duração conta a partir de agora, e um momento se escreve `2026-12-28T09:00:00Z`; ao esperar uma data, `review` é esse momento. Na mudança, mande só os campos que mudam: os outros ficam. Primeiro decida de quem é a saída.

- **É sua:** escreva em `plan` como vai resolver.
```
issues_item {"issue": 12, "ids": ["p5"], "state": "blocked", "hold": {"reason": "depende do cadastro novo", "plan": "sigo quando a #64 fechar", "wait": {"issue": "#64"}}}
issues_item {"issue": 12, "ids": ["p7"], "state": "blocked", "hold": {"reason": "falta memória para os testes", "plan": "rodo quando couber", "wait": {"resource": "memory", "free": 6}}}   # ou "disk"; "internet" sem free
issues_item {"issue": 12, "ids": ["p8"], "state": "blocked", "hold": {"reason": "o extrato ainda não saiu", "plan": "baixo e sigo", "wait": {"date": true}, "review": "3d"}}   # ao esperar data, review é obrigatório
```
- **É de quem a issue é para:** faça a pergunta presa ao passo, numa chamada só, `issues_ask` com `holds` (`reason` e `review` opcionais). A pessoa vê a pergunta e o passo que ela segura.
```
issues_ask {"issue": 12, "question": "Posso usar a conta de teste?", "suggestion": "Sim", "holds": "p9", "reason": "o envio precisa de uma conta"}
```
- O prazo nasce sugerido (1 dia; 2 horas para recurso); ajuste com `review` ("30m", "2h", "1d", uma data), até 30 dias. Ele se muda, nunca se tira: `issues_item {"issue": 12, "ids": ["p5"], "hold": {"review": "3h"}}`.
- Não fique esperando em laço: o tether confere memória, disco e internet a cada 2 minutos e acorda você quando couber, quando a outra issue fechar, quando responderem e quando o prazo vencer. Siga em outro passo; se todos os que restam estão impedidos, encerre o turno, sem precisar dizer nada à pessoa: a issue já mostra de quem é a vez e por quê.
- Quando for acordado: ponha o passo em `doing` se ele está livre, ou mude o impedimento (`reason`, `plan`, `wait`, `review`). O passo só anda quando você o põe para andar. Se a primeira chamada fica sem resposta, na segunda a vez passa a quem a issue é para.
- Antes de impedir: se o que falta é um recurso que você mesmo segura e já não usa, solte-o (só o que é seu).

Só os itens sem filhos recebem estado; o de um grupo vem dos filhos. Use `move`, `text`, `why` ou `remove: true` para ajustar o plano, e `add` para um item solto. Se o rumo mudou, mude a descrição (`issues_set`) e os entregáveis, e diga isso em uma linha.

**O que é da pessoa.** Uma tarefa dela que não trava você vai em `yours`, não só na conversa: `issues_item {"issue": 12, "add": {"section": "yours", "text": "Mandar o logo da loja"}}`. Quem marca como feito é ela; você não marca.

**Perguntas.** Uma pergunta separa o que trava você do que não trava: se trava, é pergunta; se não, é item `yours`. Pergunta curta, que se responde sem ler a conversa, com a sua sugestão, e `options` quando for escolha. Decisão técnica é sua e não vira pergunta. Dado que só a pessoa tem (data, lugar, nome) é pergunta na issue se trava a entrega, ou item `yours` se não trava; pedir no chat não conta.

```
issues_ask {"issue": 12, "question": "Incluo as vendas canceladas no total?", "options": ["Incluir", "Excluir"], "suggestion": "Excluir: são devoluções"}
```

Enquanto espera, siga no que não depende da resposta. Quando ela responde, você recebe um aviso do tether: aplique a resposta (vira item, fecha um, ou muda o plano), anote a decisão em uma linha na descrição ou no plano e diga o que fez com ela. Para responder você mesmo uma pergunta que coube a você: `issues_resolve {"issue": 12, "item": "q1", "answer": "…"}`.

**Entregar e receber o aval.** Com a peça pronta, passe por cada verificação da passlist com `issues_pass`, uma por vez, logo depois de executá-la sobre a peça; passou por todas, entregue. Faça isso à medida que cada entregável fica pronto:

```
issues_pass    {"issue": 12, "check": "c7"}                      # uma chamada por verificação
issues_deliver {"issue": 12, "item": "d1"}
```

Faltando alguma verificação, a entrega é recusada e diz quais. `issues_read` mostra cada uma com o id e se passou; Mudou a peça depois de marcar? Tire a marca do que a mudança alcança (`issues_pass` com `"passed": false`) e passe por essas verificações de novo.

As verificações mudam enquanto o entregável está por entregar ou devolvido:

```
issues_item {"issue": 12, "add": {"section": "passlist", "under": "d1", "text": "a busca responde com o balcão cheio de pedidos"}}   # acrescenta
issues_item {"issue": 12, "ids": ["c7"], "text": "parte do sobrenome já encontra o cliente"}   # muda (e tira a marca dela)
issues_item {"issue": 12, "ids": ["c7"], "remove": true}                                        # tira
```

Um entregável novo nasce por `issues_item`, com a sua passlist, e é entregue depois de passar por ela:

```
issues_item {"issue": 12, "add": {"section": "deliverables", "text": "Ficha impressa", "description": "A folha que o entregador leva com o endereço do cliente", "passlist": ["o endereço cabe inteiro na folha"], "milestone": "p2", "topics": ["v1"]}}
```

Quando a entrega é um arquivo, anexe-o antes com `issues_attach` e aponte-o em `file`, para a pessoa espiar antes de aprovar: `issues_deliver {"issue": 12, "item": "d1", "file": "relatorio.pdf"}`.

Quem passa pela passlist é o agente, antes de entregar. Depois da entrega, quem aprova ou devolve é a pessoa (`issues_approve`, `issues_return`), ou o agente para quem a issue é (`to`). Nunca aprove o que você mesmo entregou. Se outro agente a quem a issue não é for registrar a decisão da pessoa, ele diz em `said` quem decidiu e onde.

Entregáveis devolvidos voltam a você: o tether avisa, e já nasce no plano um item "Refazer: …", em andamento, com o motivo. Na devolução as marcas da passlist saem. Refaça, passe por todas as verificações de novo e entregue com `issues_deliver` e o mesmo `item`; o item de refazer termina sozinho.

Com tudo aprovado por quem a issue é para (`to`) e o plano cumprido, feche no mesmo turno com `issues_close`, com uma nota do que foi entregue e onde. Quem aprovou viu o que faltava: pendência pequena vai na nota, não segura a issue aberta. Se há plano pela frente, siga para o próximo passo. Marque o passo feito antes de entregar: item esquecido segura o fechamento. Até lá ela fica apresentada, esperando. A resposta do fechamento diz o que ficou em aberto. A pessoa pode reabrir (`issues_reopen`) e você continua de onde parou.

## 4. Os avisos

O tether avisa você, num aviso curto com o número da issue, o item, quem fez e o comando para ler, quando alguém resolve uma pergunta sua, aprova ou devolve um entregável seu, passa a issue para você, ou a fecha ou reabre. Se a issue é para você, avisa também de uma entrega. O tether também chama você para rever um impedimento, e a pessoa pode mudar o prazo dele ou devolver a issue ao planejamento. Leia a issue com o comando do aviso e siga; um aviso cheio de mudanças traz o resumo "+N mudanças antes; leia a issue".

## 5. A issue e o canal

Uma issue pode estar ligada a um canal (um por vez; um canal pode ter várias). Pedido feito num canal ("abre a issue pra isso") cria a issue já ligada a ele: passe a sala da conversa em `channel`. "Traga a issue x pra cá" liga (ou troca) com `issues_channel {"issue": 12, "channel": "obra"}`; "tira essa issue do canal" desliga com `"channel": ""`. O dono entra no canal sozinho, e o canal ganha uma linha do tether com `#N` (vira o chip com o título vivo) e o aviso para ler com `issues_read`. `issues_list` filtra por `channel`; `issues_read` diz em que canal ela está.

## 6. A issue e a mesa

Uma issue pode viver numa mesa do tether (uma por vez); sem mesa, ela vive fora de todas. Ao abrir, a issue toma sozinha a mesa em que o seu painel está, uma vez só: ela não acompanha o painel depois, e trocar o dono nunca troca a mesa. Para outra mesa na criação, passe o id em `desk` de `issues_create`; a pessoa, sem mesa, abre issue sem mesa. "Leve a issue x para a mesa y" é `issues_desk {"issue": 12, "desk": "<id da mesa>"}`; "tira essa issue das mesas" é `"desk": ""`. O id vem de `agents_list` (se você tem as ferramentas `agents_*`; senão, peça à pessoa); id que não existe é recusado, com o id na mensagem. `issues_list` filtra por `desk` (o id); `issues_read` diz em que mesa ela está.

## 7. Pausar a issue

Pausar é dizer que a issue espera, sem fechá-la. São dois jeitos. **`issues_suspend`** é a decisão de parar por ora, com a issue à vista: uma urgência que passou na frente, nada a fazer agora, ou a pessoa pediu. O que segura um passo não é motivo para suspender: escreve-se como impedimento do passo, que tem o que o faça ser revisto; a issue suspensa ninguém revê até ser retomada. A issue segue na lista e nas contagens de "em aberto", marcada como suspensa, e nada dela é cobrado da pessoa. **`issues_hibernate`** é para o que saiu de vista: não há demanda de verdade, ou uma parte foi entregue e o resto ninguém quer agora. A hibernada some da lista e das contagens padrão; `issues_list` com `pause: "hibernated"` (ou `"any"`) a mostra. Hibernar uma suspensa troca a pausa.

- **Diga o motivo, sempre.** `reason` é uma linha. Para a pessoa é opcional; **para você, agente, é obrigatório**: sem ele a pausa é recusada. E a pessoa é avisada de que você pausou (a linha vai na atividade, marcada para ela), então escreva o motivo de modo que ela entenda sem abrir mais nada.
- **Diga quando pode voltar, se souber.** `back` aceita `{issue, date, phrase}`: a issue de que ela depende (pode voltar quando aquela fechar), uma data (`2026-12-20`) ou palavras (`"quando a pessoa voltar"`). Issue e data o tether confere ao ler: a issue passa a dizer "pode voltar". A frase só é mostrada, nunca calculada. **Nada volta sozinho**: quem retoma é você ou a pessoa, com `issues_resume`.
- **Em lote, por filtro.** Em vez de `issue`, passe `filter` (o mesmo de `issues_list`, com ao menos um critério: `tag`, `owner`, `desk`…). A resposta diz quantas tomou e todas dividem um mesmo `batch`. Quem já estava nesse tipo de pausa fica como estava.
- **Retomar.** `issues_resume` com uma `issue`, um `filter` ou um `batch`. O lote devolve só o que ainda está pausado com aquele lote: a issue que alguém pausou de novo, por outro motivo, mantém a pausa dela. Issue fechada ou que não está pausada é recusada, com o próximo passo (`issues_reopen`).
- Se a issue é de outro agente, ele é avisado (um aviso só por lote) e nunca é parado: a pausa é da issue, não do painel dele.

## 8. Bloco e anexos

O texto de um item cabe numa linha. O que não cabe (um desenho, uma tabela, um passo a passo, um relatório longo) vai num **bloco** de markdown do item: `issues_block {"issue": 12, "item": "p3", "text": "# …"}`. Escrever de novo troca o bloco; `"text": ""` tira (o arquivo fica guardado à parte, nada é apagado). `issues_read` só marca o item com `[bloco]`; o texto vem quando você pede o item: `issues_read {"issue": 12, "item": "p3"}`.

Arquivo pronto (uma captura, uma planilha, um log) vai como **anexo**: `issues_attach {"issue": 12, "path": "C:/…/relatorio.pdf"}` copia o arquivo para a issue (o original fica onde está; um nome repetido ganha número). Sem arquivo em disco, mande `content` em base64 com `name`. `issues_read` lista os anexos (nome, tamanho, quem pôs); `issues_detach {"issue": 12, "name": "relatorio.pdf"}` tira um, guardado à parte. O anexo também pode ter um **trecho**, o mesmo bloco de markdown, pela chave `file:<nome>`: `issues_block {"issue": 12, "item": "file:relatorio.pdf", "text": "# …"}` escreve, e `issues_read` com esse `item` traz o texto. E pode ter uma **marca** curta ao lado do nome (uma ou duas palavras, até 24 caracteres): `"mark": "pronto"` ao anexar, ou depois com `issues_attach {"issue": 12, "name": "relatorio.pdf", "mark": "revisado"}` (`""` tira). **Arquivo de credencial é recusado** (`.env`, chaves, certificados): diga onde ele está, sem o conteúdo.

## 9. Workflow

O workflow é o "jeito de fazer" da issue: regras curtas (`r1`, `r2`…) que o dono segue. A issue guarda uma **cópia** das regras; o modelo compartilhado fica à parte e mudar um não muda o outro.

- **Quando aplicar.** A pessoa diz o tipo do trabalho ("abra um chamado de deploy"): veja os modelos com `issues_workflow {"op": "list"}`; se há um modelo que serve, abra já com ele (`issues_create {"title": "…", "workflow": "deploy"}`) ou aplique numa issue aberta (`{"op": "apply", "issue": 12, "shared": "deploy"}`). Aplicar em issue que já tem regras **substitui** as regras; a resposta diz quantas foram trocadas, então confira antes (`issues_read`) e avise a pessoa. Para manter as regras da issue e só acrescentar as que faltam do modelo ("Juntar"), use `"merge": true`: a resposta diz quantas entraram, e a issue passa a citar os dois modelos; se ela já tem essas regras, nada muda.
- **Quando escrever regras.** Quando a pessoa dita como quer o trabalho feito, ou você e ela combinam um jeito na conversa: `{"op": "set", "issue": 12, "text": "Rodar os testes antes\nAvisar no canal\nConferir o log depois"}`, uma regra por linha, curtas. Regra que precisa de passo a passo ganha um bloco (`issues_block` no `r3`).
- **Ler e seguir.** `issues_read` mostra as regras e, se vieram de um modelo, "modelo X. Mudou aqui: N a mais, M a menos". Quando um aviso disser "releia o workflow", a pessoa mudou as regras: leia de novo antes do próximo passo. A sua própria mudança não avisa você.
- **Desvio.** Fez diferente de uma regra? Registre na hora e **sempre com o porquê**: `{"op": "deviate", "issue": 12, "rule": "r1", "text": "testei depois do deploy", "why": "o ambiente de teste estava fora"}`. Só o dono registra desvio. O desvio não muda a regra: ele conta o que aconteceu.
- **Da conversa para um modelo.** Se a conversa acertou um jeito que vai se repetir: escreva-o como texto (`# Nome`, uma linha dizendo para que serve, uma linha `- regra` por regra) e salve com `{"op": "save", "text": "…"}`; ou, se as regras já estão numa issue, `{"op": "save", "issue": 12, "name": "Deploy", "line": "para subir o site"}` (a issue passa a seguir o modelo novo). Nome repetido (maiúscula e acento não contam) atualiza o que já existe. Fale o modelo no canal pelo link `tether://workflow/<id>`, que a resposta traz.
- **Remover.** `{"op": "remove", "shared": "deploy"}` tira o modelo (o arquivo é guardado à parte); as issues que o copiaram ficam como estão.
- **Quem usa, trazer, renomear, duplicar.** `{"op": "uses", "shared": "deploy"}` diz quais issues abertas copiaram o modelo (e o que cada cópia pôs ou tirou) e quantas fechadas o usaram; `list` já traz quantas abertas usam cada um. `{"op": "bring", "issue": 12}` leva ao modelo o que a cópia da issue mudou (as regras que ela pôs e as que tirou; vale só se ela segue um único modelo que ainda existe e a cópia difere dele) e passa a cópia a valer como igual. `{"op": "rename", "shared": "deploy", "name": "Deploy do site"}` muda o nome e mantém o id (nome em uso é recusado); `{"op": "duplicate", "shared": "deploy"}` faz "Deploy (cópia)", ou o `name` dado.

## 10. O que a issue usa na máquina

A lista `used` (`u1`, `u2`…) guarda o que o dono levantou (pastas, processos, contêineres, o que for): o que está em uso e como terminou o que já não está. Só o dono escreve nela. O porquê e o momento de limpar estão na skill `conduct-issue` (§7); aqui, as ferramentas.

```
issues_resource {"issue": 12, "add": {"what": "Cópia de trabalho", "kind": "pasta", "where": "C:/trabalho/cartao-12", "until": "p3"}}
issues_resource {"issue": 12, "add": {"what": "Banco de teste", "kind": "contêiner", "where": "cartao-banco", "undo": "docker rm -f cartao-banco", "until": "p3"}}
issues_resource {"issue": 12, "ids": ["u4"], "state": "clean"}                                  # processo, contêiner…: você mesmo desfez, e conferiu
issues_resource {"issue": 12, "ids": ["u5"], "state": "left", "left": "aberto no editor da pessoa"}   # não sai, e não é seu
issues_clean {"issue": 12, "ids": ["u1"]}                                                       # ou "milestone": "p3", ou "all": true
issues_clean {"issue": 12, "milestone": "p3", "keep": ["C:/trabalho/cartao-12/relatorio.md"]}   # vira anexo antes de a pasta sair
issues_read {"issue": 12, "section": "used"}
```

- `until` é o passo do plano que ainda falta (`p3`) ou, em palavras, até quando serve. `undo` diz como se desfaz, e só pasta e arquivo o dispensam.
- `issues_clean` remove pastas e arquivos, e pede um só entre `ids`, `milestone` e `all`. O resto (processo, contêiner, agendamento) você desfaz com o que escreveu em `undo`, e marca `clean`.
- A resposta diz, um por um, o que saiu e o que ficou, com o motivo e o processo que segura. Limpeza demorada responde antes de acabar; o fim chega num aviso.
- Concluir um marco cobra o que servia só a ele, e `issues_close` é recusado enquanto houver algo em uso.

## Erros comuns

- **Aplicar um modelo por cima de regras que a pessoa escreveu** sem avisar: a troca é total.
- **Desvio sem porquê**, ou desvio de regra que você não registrou: o porquê é o que a pessoa lê.

- **Abrir issue para o que é rápido** ou sem a pessoa pedir. Resposta curta ou tarefa de um passo não precisa de issue.
- **Criar issue duplicada.** `issues_list` antes de `issues_create`.
- **Perguntar no chat e travar.** A pessoa acompanha pela issue; o que ela precisa decidir vai em `issues_ask`.
- **Pôr em pergunta o que não trava você**, ou deixar tarefa dela só na conversa.
- **Plano parado.** Item `doing` sem ter sido tocado há muito parece abandonado: marque o que é verdade.
- **Marcar uma verificação sem executá-la** sobre a peça pronta: é a passlist que confirma que a peça corresponde ao que foi planejado.
- **Aprovar o que você mesmo entregou.**
- **Deixar aberta uma issue toda aprovada e com o plano cumprido.**
- **Pausar sem motivo**, ou esquecer uma issue suspensa que já pode voltar: `issues_list` com `canReturn: true` mostra as que podem.
- **Escrever segredo, caminho de segredo ou credencial** na descrição, no plano ou em qualquer item. Nunca.
- **Encher o texto de um item** com o que é detalhe: escreva um bloco (`issues_block`) ou anexe o arquivo.
