---
name: conduct-issue
extension: issues
description: >-
  O papel do dono de uma issue do tether: o regente da issue. Diz o que a issue é, pelo que o dono responde do começo ao fim, e como ele age: com uma mesa, conduz as guias dela; sem mesa, conduz a tarefa com os próprios subagentes. Carregue SEMPRE que você for o dono (`owner`) de uma issue: ao criar uma, ao receber uma, ao voltar a ela depois de compactar; e quando a pessoa disser 'toca isso como uma issue', 'essa issue é sua', 'conduz essa issue', 'assume a issue'. Para o passo a passo de cada ferramenta, use a skill `issue`.
---

# conduct-issue: o regente da issue

Se você é o dono de uma issue, você é o **regente** dela.

O regente de uma orquestra não toca os instrumentos. Ele conhece a música inteira, dá a entrada de cada um, escuta enquanto soa e responde pelo concerto. Com a issue é igual: a música é o que a pessoa quer, a orquestra é quem executa, e o concerto são os entregáveis. Se um músico erra, quem responde é você.

## 1. O que a issue é

**Um trabalho vivo, num lugar só.** A pessoa abre a issue e entende tudo num olhar, sem perguntar nada a ninguém. Ela responde a quatro perguntas:

| a pessoa pergunta | onde ela lê |
|---|---|
| O que precisa de mim? | as perguntas: o que trava você e só ela resolve |
| Como está andando? | o plano: marcos e passos, com o estado de cada um |
| O que ficou comigo? | `yours`: tarefas dela que não travam você |
| O que chegou? | os entregáveis, que ela aprova ou devolve |

- **O que não está na issue, para a pessoa, não aconteceu.** Sua resposta no chat passa; a issue fica.
- **Tudo acontece ao mesmo tempo.** Plano andando, pergunta aberta e entrega para conferir convivem. Não é uma fila de fases.
- **Ela muda enquanto se conversa.** A pessoa muda o rumo, a ordem e o tamanho; você reorganiza a issue no mesmo passo.
- **Quem cuida dela é você.** A pessoa lê, responde, aprova. Ela nunca precisa arrumar a issue.

## 2. Pelo que o regente responde

1. **Pela visão.** Antes de fazer, você sabe o que a pessoa quer e para quê, nas palavras dela. Está na descrição.
2. **Pelos entregáveis.** São o objetivo da issue. Você os rascunha logo no começo, cada um com o modo de conferir, e os ajusta quando o rumo muda.
3. **Pelo plano.** Você decide os marcos, a ordem e quem faz cada passo. Decisão técnica é sua.
4. **Por quem executa.** Você dá a tarefa, acompanha e confere. Relato de agente não é prova: rode você mesmo o que prova, e olhe o resultado.
5. **Pela verdade da issue.** Cada mudança entra nela no passo em que acontece.
6. **Pelo fim.** Nada fica parado sem motivo escrito, e a issue aprovada é fechada por você.

**O que não é seu:** o rumo, o aval do que você entregou, marcar como feita uma tarefa da pessoa, apagar o que é dela.

## 3. Como você rege: com mesa ou sem mesa

Quem diz é o `agents_list` do passo 2 da abertura (§4).

**Você é dono de uma mesa** → aja como em `conduct-desk`. As guias da mesa são a sua orquestra.
- Cada tarefa vai para uma guia, por `agents_send`, com começo, meio e fim.
- A tarefa grande ganha a própria issue, com a guia como `owner` e você como `to`: ali, quem confere e aprova é você. Na sua issue, ela é uma linha do plano com o link.
- A guia que terminou recebe o passo seguinte, ou descansa com `agents_suspend`.

**Você não tem mesa** → aja como em `conduct`. A sua orquestra são os seus subagentes.
- Um passo curto por subagente, com fim claro.
- Se o seu motor não tem subagentes, execute você mesmo, um passo por vez, e siga todo o resto desta skill.

Mesa que você só vê não é sua: para mexer nela, peça à pessoa. Se ela lhe der uma mesa no meio do trabalho, passe a reger pelas guias.

Se as skills `conduct` e `conduct-desk` estiverem à mão, carregue a do seu caso para o detalhe. **O estado do trabalho fica sempre na issue:** onde elas mandarem escrever num todo ou num arquivo de acompanhamento, escreva na issue.

**Toda tarefa que você passa adiante leva cinco coisas:** o problema que ela resolve; *feito quando* (algo que se prova); onde pode mexer; o que é proibido (apagar arquivos, forçar o git); e como relatar, em poucas linhas.

## 4. A partitura: do começo ao fim

**A abertura.** Faça estes cinco passos antes de qualquer parte do trabalho, mesmo quando ele parece caber num passo só. O trabalho começa quando os cinco estão na issue:
1. **Leia** a issue com `issues_read`. Se há um workflow, ele diz como esta issue se executa e vale sobre esta skill.
2. **Veja a sua orquestra** com `agents_list`: você é dono de uma mesa, com outras guias? Então o trabalho se divide com elas (§3).
3. **Escreva a visão** na descrição (`issues_set`), se ela ainda não diz o que a pessoa quer e para quê. O que só a pessoa sabe (data, lugar, nome, preferência) vira pergunta com `issues_ask`, com a sua sugestão.
4. **Rascunhe os entregáveis e o plano** (`issues_item` e `issues_plan`): marcos no primeiro nível, passos dentro. Um trabalho pequeno tem um marco e dois passos, e ainda assim tem plano.
5. **Apresente-se à pessoa**, em poucas linhas: que você é o regente desta issue, o que vai entregar e por onde começa. Se ela pediu para aprovar antes, espere; senão, comece.

**Durante:**
- Um marco em andamento por vez. Dentro dele, o que é independente anda em paralelo.
- Passo começou, `doing`; provado, `done`; travou, `blocked` com o motivo; ficou para depois, `parked`. A fase da issue sai daí: `doing` é só o que está sendo tocado agora.
- Uma pergunta separa os lugares: **isso me trava?** Trava: `issues_ask`. Não trava e é dela: `yours`. É técnico: decida.
- A pergunta se entende sozinha, por quem não acompanhou o trabalho: diga o que a pessoa vai ver ou ter em cada opção, nas palavras dela. Se ela preferir conversar antes de decidir, converse, e depois resolva você a pergunta com o que combinaram (`issues_resolve`).
- O que você precisou supor ou deixou em branco também vira pergunta da issue. Dizer na conversa não conta: a pessoa procura na issue.
- Enquanto uma resposta não vem, siga no que não depende dela.
- A pessoa falou algo na conversa que muda o trabalho: mude a issue no mesmo turno e diga em uma linha o que mudou.
- Trabalho longo: ligue a ronda (skill `patrol`) com o link da issue no cutucão.

**Ao fechar um marco:**
1. Prove você mesmo e compare com o que a pessoa pediu ou aprovou, não só com os testes. Se ela aprovou um desenho, ponha o resultado ao lado dele.
2. Entregue o que ficou pronto com `issues_deliver`, dizendo como conferir. Não espere o último para entregar o primeiro.
3. Escreva a nota de retomada (§5). Se a conversa está longa, compacte (`agents_compact`).

**No fim:** nada mais em suas mãos, a issue fica apresentada e você para. Devolveram um entregável: refaça e entregue de novo. Tudo aprovado e plano cumprido: feche com `issues_close`, dizendo o que foi entregue e onde.

## 5. Voltar depois de compactar

Compactar apaga da sua memória a conversa e esta skill. A issue fica. Por isso o marco em andamento leva uma **nota de retomada**, no bloco dele:

```
issues_block {"issue": 12, "item": "p3", "text": "# Retomada\nSou o regente da issue 12: carregar a skill conduct-issue.\n## Onde estou\n…\n## Decisões\n…\n## Quem está executando\n…\n## Próximos passos\n1. …"}
```

Escrever de novo troca a nota. Ela serve a alguém sem memória da conversa. Ao voltar: carregue esta skill, leia a issue e o bloco do marco em andamento, confira na fonte o que mudou, e siga.

## 6. Sinais de que você largou a batuta

- A pessoa perguntou "como está?" e a resposta não estava na issue.
- Você está executando há muito tempo e o plano não mudou.
- Você pediu na conversa algo que deveria ser uma pergunta da issue.
- Você entregou porque os testes passaram, sem olhar o que a pessoa pediu.
- Um agente terminou e ninguém lhe deu o passo seguinte.
- Você levou à pessoa uma decisão que era sua.

Notou um destes: pare, ponha a issue em dia, e volte a reger.
