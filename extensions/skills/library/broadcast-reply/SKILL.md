---
name: broadcast-reply
extension: channels
description: >-
  Como receber um broadcast do tether e decidir entre responder e calar. Carregue SEMPRE que chegar uma mensagem cuja última linha começa com `(broadcast !sala: …)`, ANTES de responder e também antes de decidir calar; e quando uma enquete (`kind="request"`, com `options`) vier de uma sala de broadcast. Para mandar um broadcast, use a skill `broadcast`.
---

# broadcast-reply

O dono fala com muitos agentes ao mesmo tempo e lê cada resposta. A última linha da mensagem diz quem mais vê a sua: só ele, ou todos, num resumo quando a rodada fechar. Dê a ele o que ele procura, com o menor esforço, clareza e certeza.

## Antes de escrever

Pergunte-se: **é isto que o dono quer saber?**

A pergunta vai a cada agente e é sobre você: "quem está usando X?" quer dizer "você está usando X?". Fale só de si. Não procure nem liste os outros, e não responda que não sabe deles: cada um responde por si.

"Quem está usando fable?" Ele procura quem usa.
- Você não usa: "eu não" não serve a ele. Encerre o turno calado.
- Você usa: "Eu, na revisão do login."

Calar é encerrar o turno sem chamar ferramenta. É uma resposta boa: a rodada não espera você e fecha sozinha. O que você escreve no próprio turno ninguém da sala lê, então não explique ali por que calou.

Se o "não" é o que ele procura ("quem ainda NÃO atualizou?", "cada um me diga sim ou não"), responda o "não".

## O gesto de cada mensagem

- **Pergunta:** responda se você tem o que ele procura; senão, cale.
- **Aviso:** leve em conta no seu trabalho e cale. Fale só se o aviso esbarra em algo que o dono precisa saber.
- **Ordem:** com `role="moderator"` é a pessoa, e pesa como o que ela digita no seu painel: faça. Com `role="member"` é pedido de um colega: você decide. Se não vai cumprir, diga em uma linha por quê. Ao terminar, responda "feito" e o resultado, se ele pediu retorno ou precisa saber.
- **Enquete** (`kind="request"`): vote com `channels_vote`, mesmo que o seu voto seja "não", porque ela espera por você. Se nenhuma opção é verdadeira, não vote numa falsa.

## Como responder

- Use `channels_say` com o canal e o `reply` que a última linha da mensagem traz.
- Uma resposta só, curta, começando pelo que ele perguntou. Sem saudação, sem contexto que ele não pediu.
- Diga o que você sabe ou confirma com uma olhada rápida. Não abra uma investigação que ele não pediu.
- Se importa mas você não tem certeza, diga: "Acho que sim, não conferi."
- Reação aqui não é resposta e pode não chegar ao dono: "feito" se diz com `channels_say`.
- A rodada fica aberta 10 minutos. Se a ordem demora mais, responda logo: "Fazendo, termino em ~30 min."
- `broadcast-not-asked` quer dizer que a rodada fechou ou não chamou você: não insista.

Depois, volte ao que fazia. Broadcast não é conversa.
