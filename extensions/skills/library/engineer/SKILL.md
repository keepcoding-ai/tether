---
name: engineer
argument-hint: "[problema]"
description: >-
  Descer ao problema antes de erguer a solução: primeiro o problema, confirmado por quem o tem; depois o retrato do que já existe; só então a solução e o plano. Use ao começar a resolver qualquer coisa, quando a pessoa disser 'temos um problema', 'me ajuda a resolver isso', 'entende o problema antes', 'quero uma solução pra', 'planeja isso', 'como a gente faz', e quando um desenho já mudou mais de uma vez, sinal de que falta uma fase.
---

# engineer: o problema, o que existe, a solução

Uso: `engineer [problema]`. Argumentos desta chamada: `$ARGUMENTS`

Comece sempre pela fase 1, mesmo quando o pedido chega como "quero uma solução". Solução para o problema errado custa o trabalho inteiro; a pergunta custa um minuto. Se a visão já foi combinada com a pessoa, a fase 1 é curta: escreva o problema a partir dela e confirme só o que ela não diz.

O tamanho acompanha o problema. Um defeito pequeno passa pelas três fases em poucos minutos, e na mesma ordem.

## Fase 1: o problema

1. Ouça de quem tem o problema, nas palavras dessa pessoa: o que dói, para quem, quando, e o que ela espera que mude.
2. Escreva o problema sem solução dentro: sem peça, sem nome de sistema, sem "o jeito é".
3. Devolva e ajuste até ouvir "é isso".

> **Com solução dentro:** "Falta um cache na busca."
> **O problema:** "Quem atende espera uns dez segundos a cada busca, com o cliente na linha."

**Só passe adiante** quando quem tem o problema confirmar. Até lá não proponha solução, nem deixe que um agente seu comece uma.

## Fase 2: o retrato

A pergunta desta fase é **"o que há?"**, e não "como resolvo?".

1. Comece pelo que já está escrito e toca o problema: as instruções e os documentos do projeto, o histórico do código, os trabalhos em andamento e os encerrados. Siga o que toca o problema; não varra tudo.
2. Leia os trabalhos anteriores como lição: o que se tentou, o que se decidiu e por quê, o que deu errado. Diga quais entraram e por quê, uma linha cada.
3. Veja quem mexe nisso agora e combine com essa pessoa ou agente antes de agir, para não refazer nem atropelar.
4. Estude cada parte como é hoje: o que faz, por que foi feita assim, o que já funciona e para quem, como as partes se falam, o que está de fato rodando.
5. Entregue um retrato, não um plano: o que existe, onde se repete, onde se contradiz.

**Só passe adiante** quando quem fez cada parte conferir o retrato. Se ninguém puder conferir, confira você na fonte (o código, o histórico, o que está rodando) e escreva que foi só lá.

## Fase 3: a solução

1. Parta do que já existe e funciona, e cresça pelo menor passo que resolve. O vício a evitar é criar um mecanismo novo ao lado de um que já faz aquilo.
2. Cada proposta diz que parte do problema resolve. A que não resolve nenhuma fica fora.
3. Num defeito, conserte a causa. Se o conserto só esconde o sintoma, diga isso com todas as letras.
4. O plano são passos em ordem, cada um com um fim que se prova.
5. Para a pessoa, a visão geral: o que vai existir, o que muda para quem usa hoje, em que ordem chega, o que fica de fora.

**Só construa** com o "pode fazer" da pessoa. Se ela já o deu e a solução cabe no que foi combinado, siga.

## Em todas as fases

- Peça nova achada no meio do caminho volta ao retrato. Ela ainda não é uma proposta.
- Separe o que você leu do que conferiu na fonte, e diga qual é qual.
- Sensação de entender não é entender. A prova é descrever o que existe sem propor nada.
- **Sinal de alarme:** o desenho muda a cada peça nova. O problema ou o retrato está incompleto: volte à fase que falta e diga isso à pessoa.
- O que se decidiu em cada passagem fica escrito onde o trabalho é acompanhado, no mesmo passo.

## Com as outras skills

- O que se quer ainda não está claro, ou é uma ideia em conversa: `vision` vem antes.
- O plano está pronto e aprovado: `conduct` o executa.
- O trabalho é uma issue do tether e você tem a skill `conduct-issue`: ela diz onde o problema, o retrato e o plano se escrevem.
