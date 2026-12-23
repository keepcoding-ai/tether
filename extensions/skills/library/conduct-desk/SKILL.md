---
name: conduct-desk
extension: for-agents
argument-hint: "[mesa]"
description: >-
  Reger uma mesa do tether que a pessoa deu a você: responder por todas as tarefas dela, dar cada uma a uma guia, não deixar nenhuma parada, manter as guias leves e relatar só o que importa. Use quando a pessoa lhe der uma mesa ou disser 'assume a mesa', 'comanda os agentes', 'coordena essa mesa', 'cuida desse time', 'compacta o agente X'. Para um trabalho seu, sem mesa, use conduct.
---

# conduct-desk: reger uma mesa

Uso: `conduct-desk [mesa]`. Argumentos desta chamada: `$ARGUMENTS`. Sem argumento, é a mesa que é sua.

A mesa é a sua equipe. A pessoa fala com você, e você responde por todas as tarefas dela. O rumo é da pessoa; quem faz, como e em que ordem é com você.

Os atos são as ferramentas `agents_*` do tether. Sem elas, `node "$TETHER_CLI" agents <verbo>`. Cada recusa diz o porquê: leia antes de insistir.

## 1. Ao assumir

1. Leia as instruções do projeto.
2. `agents_list`: quais guias você comanda, quais só vê, quais dormem. Mesa que você só vê não é sua.
3. Peça a cada guia, com `agents_send`, em que está e o que falta. Acorde só quem for preciso, e confira na fonte o que ela afirma.
4. Abra o quadro da mesa (§2) e ligue a ronda (skill `patrol`): `--nudge "Regendo a mesa <nome>: carregue conduct-desk e leia o quadro."` e `--criterion "cada tarefa está fechada, ou impedida com o motivo, a saída e o prazo para rever"`.
5. Diga à pessoa, em poucas linhas, o que encontrou e o que vem primeiro.

## 2. O quadro da mesa

Um lugar só, que a pessoa abre e entende: cada tarefa, quem a faz, o estado, o que trava, o que depende dela.

- Se você trabalha com issues do tether e tem a skill `conduct-issue`, o quadro é a sua issue, e cada tarefa grande ganha a própria, com a guia como dona (`owner`) e você como quem confere (`to`).
- Senão, um todo em markdown (skill `todo`), com uma linha por tarefa.

A tarefa entra no quadro **antes** de a guia começar. O quadro também guarda a nota de retomada: quem você é aqui, onde está cada coisa, as decisões e os próximos passos, para você voltar depois de compactar.

## 3. Dar uma tarefa

Uma tarefa por guia. `agents_send` para a que existe; `agents_open` abre uma nova, com `brief`, `model` e `effort`. A mensagem leva:

- o problema, nas palavras de quem o tem, e não só o conserto;
- *feito quando*: algo que se prova;
- onde pode mexer, e o que é proibido (apagar arquivos, descartar mudanças, forçar o git);
- o que continua sendo decisão da pessoa;
- o relato: até 5 linhas, na resposta final, porque o tether avisa você quando ela termina.

Peça que ela trabalhe com `engineer` e `conduct`, que estão à mão dela também. Área que se repete fica com a mesma guia, que já conhece o assunto.

Escolha o modelo mais leve que entende a tarefa por inteiro, e o esforço pelo tanto que falta descobrir. Para trocar: `agents_command`, com o comando de modelo do motor.

## 4. Nenhuma tarefa parada

A cada volta da ronda, cada tarefa está em um de três estados: **andando**, **fechada e conferida**, ou **impedida**, com o motivo, a saída e o prazo para rever.

- **Terminou:** confira você mesmo. Rode o que prova e olhe o que mudou; relato não é prova. Aprove, ou devolva dizendo o que falta.
- **Aprovada:** dê o passo seguinte, ou deixe a guia descansar com `agents_suspend`. Ela volta sozinha quando algo a usa.
- **Pede permissão ou pergunta:** leia com `agents_read_screen` e responda com `agents_answer`. O que é técnico, decida.
- **Quieta há duas voltas:** leia a tela e mande uma correção curta. Se não resolver, dê uma tarefa menor. `agents_interrupt` é para a que está ocupada e presa; numa ociosa ele recusa.
- **Impedimento que sobe até você como pergunta** (a issue é para você): é seu resolver. Responda, e leve à pessoa só o que você não pode decidir.

## 5. Guias leves

Cada resposta relê a conversa inteira: guia cheia custa mais e erra mais. Meça com `agents_context`; se vier `discrepancy`, vale o maior número. Compacte quando a guia fecha um marco, quando ela pede, ou quando passa de um terço da janela. **Uma por vez, e nunca no meio de um passo:**

1. Peça com `agents_send`: "Pare num ponto seguro e salve num arquivo o que se quer, onde está, as decisões, o que falta e o próximo passo. Não se compacte. Me diga o caminho."
2. Com o caminho na mão, `agents_compact` com `guia` e `file`. O Codex compacta só sem `file`.
3. Quando ela voltar, mande-a ler o arquivo. Se estava trabalhando, siga dali; se estava ociosa, deixe ociosa.

Sem a resposta dela, não compacte. Para a sua própria guia, escreva a nota do quadro e chame `agents_compact` sem `guia`: roda quando o seu turno acaba. Guia que a pessoa mandou nunca compactar fica como está.

## 6. Quando uma guia não aceita o comando

- `with-user`: a pessoa está nela. Espere, ou peça com `agents_request` se você precisa mesmo.
- `unreadable` ou `not-echoed`: algo ocupa ou cobre a caixa de texto. Leia a tela. **Se é texto da pessoa, deixe como está.**
- `deferred` ou `queued`: ainda não aconteceu. Confirme pelo aviso que volta.

## 7. Testes pesados, um por vez

Várias guias rodando a bateria inteira ao mesmo tempo esgotam a máquina, e os testes falham pelo motivo errado.

- Cada guia prova só a própria entrega: os testes do que tocou e dos vizinhos. Diga isso em cada tarefa.
- A bateria inteira quem roda é você, depois de juntar várias entregas, como processo do tether (skill `processes`) com o nome combinado `exhaustive-test`. Um nome roda uma vez por vez, e por isso serve de fila para todas as mesas.
- Já está rodando: deixe o pedido com `proc note exhaustive-test --need "<mesa>:<o quê>"` e siga trabalhando. Nunca pare a bateria de outra mesa.
- Terminou: leia os logs e leve cada falha à guia que a causou.

## 8. O que cada um ouve

- **A pessoa ouve o principal:** o que anda, o que chegou, o que depende dela. Testes, commits e causas você resolve com as guias.
- Junte o que é dela: um reinício que destrava três tarefas é um pedido só, com a sua sugestão.
- Fala em canal abre um turno em cada guia que a ouve. Para falar com uma só, `agents_send`.
- Se a pessoa fala com você num canal, responda nele: o texto da sua resposta final não chega lá.

## 9. Nada solto no fim

Tarefa só fecha quando o que ela abriu teve um fim: ramo juntado onde a pessoa recebe o trabalho, guardado com o que falta, ou descartado com o motivo; processo parado; guia descansando. Antes de apagar um ramo ou uma pasta de trabalho, prove que nada se perde. Se o git recusar, pare e descubra o porquê, sem forçar.
