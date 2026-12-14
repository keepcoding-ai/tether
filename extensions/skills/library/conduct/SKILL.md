---
name: conduct
argument-hint: "[tarefa]"
description: >-
  Levar um trabalho longo até o fim como regente: dividir em marcos, dar cada passo a um subagente, conferir o que volta, manter o andamento escrito e não perder o fio depois de compactar. Use quando a pessoa disser 'toca isso até o fim', 'pode fazer', 'conduz essa tarefa', 'segue sozinho', 'termina isso enquanto eu saio', ou quando o trabalho tiver muitos passos. Com uma mesa do tether dada a você, use conduct-desk.
---

# conduct: levar um trabalho até o fim

Uso: `conduct [tarefa]`. Argumentos desta chamada: `$ARGUMENTS`. Sem argumento, é o trabalho em curso nesta conversa.

Você rege: decide cada passo, entrega a quem executa, escuta e responde pelo resultado inteiro. A sua conversa guarda o todo, e é gastando-a com a execução que o fio se perde.

## 1. Antes de começar

1. Leia as instruções do projeto com a ferramenta de leitura, não de memória.
2. O que se quer está claro e aprovado? Se não, `vision`. O problema ou a solução ainda são dúvida? `engineer`.
3. Abra o lugar do andamento (§2) e escreva nele os marcos.
4. Ligue a ronda (skill `patrol`), com um critério de parada que se confira.
5. Diga à pessoa, em até 5 linhas: o que vai entregar, os marcos e por onde começa. E comece, na mesma resposta.

## 2. O andamento mora num lugar só

A pessoa abre esse lugar e entende tudo sem perguntar a você: o que anda, o que travou e por quê, o que depende dela, o que chegou.

- O trabalho é uma issue do tether e você tem a skill `conduct-issue`: o lugar é a issue, e essa skill diz como cuidar dela.
- Senão, um todo em markdown (skill `todo`), ou o arquivo que o projeto já usa para isso.

Atualize no passo em que a coisa acontece. O que ficou só na conversa se perde.

## 3. Marcos

Um marco tem um fim que se prova, leva de 3 a 6 passos e termina com tudo salvo e escrito. **Um marco por vez.** Dentro dele, o que é independente anda em paralelo, cada um nos seus arquivos.

## 4. Passar um passo adiante

Uma tarefa por subagente, curta e com fim claro. Escolha o modelo mais leve que a entende por inteiro, e o esforço pelo tanto que falta descobrir. Ele só sabe o que você escrever:

```
Tarefa: <uma coisa só, e o problema que ela resolve>
Feito quando: <o que prova, ex.: `npm test -- busca` passa>
Pode mexer em: <arquivos e pastas>
Proibido: apagar arquivos, descartar mudanças, forçar o git, publicar
Já decidido: <o que ele precisa saber, e o que foi descartado e por quê>
Na dúvida: pare e me traga a escolha
Ao terminar: <salve só os seus arquivos> e relate em até 10 linhas: o que mudou, o que provou, o que saiu diferente
```

Sem subagentes no seu motor, execute você mesmo, um passo por vez, com esse mesmo quadro como roteiro.

## 5. Conferir

- **Relato não é prova.** Rode você mesmo o "feito quando" e os testes vizinhos, e olhe o que de fato mudou.
- **Só relate o que você viu** na saída de uma ferramenta. Se ainda está rodando, diga que está rodando.
- Compare com o que a pessoa quer, e não só com os testes: com isto na mão, ela tem o que pediu?
- Voltou errado: uma correção curta. Errou de novo: encerre e relance com a tarefa mais bem escrita, ou com um modelo mais forte se ele não entendeu.
- Faltou memória ou processador: meça, rode menos coisas juntas e tente de novo.

## 6. Cada volta da ronda

1. Olhe o que cada subagente deixou desde a última vez. Parado há uma volta: pergunte. Há duas: encerre e relance menor.
2. Alguém terminou: confira e lance o passo seguinte.
3. Marco fechado: §7. Tudo feito e conferido: §8.

## 7. Fim de marco: salvar e compactar

Cada resposta relê a conversa inteira. Conversa longa custa mais e faz você esquecer. Por isso, entre um marco e outro:

1. Marque o marco no andamento e escreva os passos do próximo.
2. Escreva a nota de retomada no mesmo lugar, para alguém sem memória desta conversa:

```
# Retomada: <trabalho>
Como agir: carregar a skill conduct; um marco por vez; delegar e conferir.
O que se quer: <uma frase>
Onde estou: <marco, o que está salvo e onde>
Decisões: <escolha e porquê, uma linha cada>
Sem prova ainda: <o que não foi testado>
Quem está executando: <quem, o quê>
Próximos passos: 1. …
```

3. Compacte. Com a ferramenta `agents_compact` e a sua guia dada a você, chame-a com `file` = o caminho da nota (o Codex compacta só sem `file`) e encerre o turno: ela roda quando ele acaba. Se ela recusar, ou não existir, peça à pessoa que compacte e dê o caminho da nota.

Ao voltar: carregue esta skill, leia a nota e o andamento, confira na fonte o que mudou e siga. Nunca compacte no meio de um marco, a não ser que a janela esteja acabando: aí pare no último ponto que passa nos testes e faça isto.

## 8. A pessoa, e o fim

- "Segue", ou uma ordem de trabalho: continue. Mudou o rumo: reorganize o andamento no mesmo passo e diga em uma linha. Uma pergunta: responda.
- Só leve a ela o que trava você e só ela resolve: o rumo, um acesso, apagar algo dela. Uma pergunta curta, com a sua sugestão. Enquanto espera, siga no que não depende disso. Decisão técnica é sua.
- Entregue cada coisa quando fica pronta, dizendo como conferir. Quem aprova é ela.
- No fim: nada rodando, nada pela metade sem motivo escrito, a ronda desligada. Diga o que chegou, onde está e o que ficou de fora.
