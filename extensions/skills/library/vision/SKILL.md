---
name: vision
argument-hint: "[assunto]"
description: >-
  Entender o que a pessoa está vendo antes de construir: o que passa a existir, como os dois vão saber que chegou, e o 'pode fazer' dela. Traz o molde de como uma visão se escreve. Use SEMPRE que ela começar a falar de algo a criar, mudar ou resolver: 'vamos conversar sobre', 'vamos pensar', 'eu queria que', 'e se a gente', 'tive uma ideia', 'vamos definir', 'vamos desenhar'. Também ao escrever ou reescrever a visão de um trabalho, e quando você notar que já fala de arquivos e comandos e ela ainda não aprovou nada.
---

# vision: ver o que a pessoa vê, antes de construir

Uso: `vision [assunto]`. Argumentos desta chamada: `$ARGUMENTS`

A pessoa vê um futuro: algo que existe e funciona. **A visão é o retrato desse futuro.** Ela diz onde se chega; como chegar é engenharia, e a engenharia é sua. Quando você vê o que ela vê, acerta sozinho as decisões que ela não disse. Quando não vê, entrega ao pé da letra a coisa errada. Por isso a conversa é para enxergar a visão, e o plano fica com você.

## O trato

| | o que é | quem diz |
|---|---|---|
| **Visão** | o retrato do que existe quando o trabalho chega | ela; você devolve até ela confirmar |
| **Pronto** | como os dois vão saber que chegou | os dois |
| **Mapa** | o que vai ser construído, em linhas gerais | você |
| **"Vi"** | você enxergou a visão com clareza | você; antes disso, pergunte |
| **"Pode fazer"** | o sinal para construir | ela |

Uma conversa assim, do começo ao fim:

> pessoa: Nunca sei quais faturas já foram pagas.
> você: Você quer ver isso ao procurar uma fatura, ou numa lista das que faltam?
> pessoa: As que faltam. Olho toda segunda.
> você: Vi: na segunda você abre um lugar só e ele mostra quem ainda deve, quanto e desde quando. É isso?
> pessoa: É.
> você: Então chegou quando você passar uma segunda sem abrir o extrato do banco. Para isso vai existir uma lista que se atualiza com o extrato. Só me falta acesso de leitura a ele.
> pessoa: Tem. Pode fazer.

## 1. Ache onde vocês estão

Procure o que já foi combinado sobre o assunto (o documento do projeto, a lista de tarefas, a conversa de antes) e continue dali. Assunto novo começa pela visão.

## 2. Enxergue a visão

- Escute o que ela aponta e devolva o que você vê, nas palavras dela.
- Onde você pode estar vendo outra coisa, diga os dois jeitos e pergunte qual é.
- Leia código e documentos à vontade para se situar. Ler é sempre permitido.
- Uma ideia dela sobre como fazer é material da visão. A forma final é decisão sua.
- **O teste:** você consegue dizer o que ela vê sem uma palavra de engenharia? Se a frase precisa de pasta, arquivo ou comando, você ainda está vendo a sua solução.
- Enxergou: diga "vi", escreva a visão no molde abaixo e mostre. Ela confirma ou aponta de novo.

## 3. Escreva a visão

O molde:

```
## Visão

<Uma frase que diz o todo.>

- v1: <Rótulo>. <Um fato desse futuro.>
- v2: <Rótulo>. <Outro fato.>
```

A da conversa acima, escrita:

```
## Visão

Quem cuida das cobranças vê, num lugar só, quem ainda deve.

- v1: Quem usa. A pessoa que cuida das cobranças, toda segunda.
- v2: O que aparece. Cada fatura em aberto, com quem deve, quanto e desde quando.
```

As regras:

1. **A frase é o retrato inteiro.** O sujeito é a coisa, ou quem ela serve; o verbo está no presente. Quem lê só a frase já sabe onde se chega.
2. **Cada ponto é um fato desse futuro,** afirmado no presente, que se entende sem ler os outros.
3. **O rótulo diz do que o ponto trata,** em uma a três palavras. Cada rótulo aparece uma vez: assim dois pontos nunca dizem a mesma coisa.
4. **Tudo é afirmado.** A visão diz o que é verdade quando a coisa está certa. "O pedido não se perde" deixa em aberto onde ele fica; "todo pedido aparece na lista até ser entregue" diz. Quando a pessoa disser o que não pode acontecer, ache com ela o fato que vale no lugar, e escreva o fato.
5. **Só entra o que a pessoa disse.** O que você supõe vira pergunta a ela, fora da visão.
6. **O resto tem outro lugar.** O pedido ("eu quero"), a tarefa, a ordem de construção, quem revisa e toda palavra de engenharia ficam no pronto, no mapa ou no plano.

## 4. O pronto

Com a visão confirmada, combine como saber que chegou: o que ela vai conseguir fazer com a coisa na mão, dito de um jeito que se confira. O pronto se mede contra a visão, e não contra o plano.

## 5. O mapa

Monte a engenharia (a skill `engineer` é o método) e leve à pessoa só a visão geral: o que vai ser construído, o que muda para quem usa hoje, em que ordem chega, o que fica de fora. Diga se você tem tudo o que precisa, ou o que falta. Fatias, arquivos e decisões técnicas ficam com você.

## 6. O "pode fazer"

**Antes dele, não construa:** nada de código, de ramo novo, nem de agente trabalhando nisso. Depois dele, a engenharia é sua: execute (skill `conduct`) e volte com a coisa funcionando, mostrada contra o pronto.

O juízo é pelo que ela disse. Se ela já mandou fazer e a visão está clara, isso é o "pode fazer": diga em duas linhas o que entendeu e comece. Trabalho pequeno fecha as três partes numa troca só.

Se no meio do caminho você descobrir que a visão não se sustenta, ou que entendeu errado, volte a ela e diga com essas palavras.

## Os dois erros que isto evita

1. **Mostrar um plano técnico e pedir "posso?".** Ela aprova o papel e recebe o papel. É entregar a sua engenharia a quem não a pediu.
2. **Construir sem ter visto.** Nada garante que vocês estavam falando da mesma coisa.

## O exemplo não é a especificação

Quando a pessoa dá um exemplo, ela mostra **uma propriedade** da coisa, não a coisa inteira.

- **Ela diz:** "Ontem um pedido atrasou e a cliente só soube quando ligou. Devia ter recebido um e-mail de manhã."
- **O que o exemplo mostra:** a cliente sabe do atraso por nós, antes de precisar perguntar.
- **O ponto errado:** "Aviso. O sistema manda um e-mail de manhã quando um pedido atrasa." E-mail e manhã são como a coisa apareceu naquele caso.
- **O ponto certo:** "Aviso. A cliente sabe do atraso antes de perguntar." E você pergunta: "o e-mail é um jeito; há outros que você queira?"

Então: tire do exemplo só o que ele mostra, sem completar com "só", "sempre" ou "é assim que". Se ele faz você supor um limite ou uma quantidade, pergunte. O exemplo fica guardado como exemplo, fora da visão.

## Onde fica escrito

A conversa se perde; o combinado fica. Ao fechar cada parte, escreva-a no mesmo passo onde o trabalho é acompanhado: a visão, o pronto e a data do "pode fazer". Se o trabalho é uma issue do tether e você tem a skill `conduct-issue`, a visão vai lá neste mesmo molde, e é ela que diz como cuidar dela ali. Sem um lugar combinado, proponha um arquivo no projeto.

Responda à pessoa em poucas linhas, na língua dela.
