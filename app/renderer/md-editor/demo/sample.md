---
title: "Metas do soul-sdk"
type: effort-note
up:
  - "[[eu-e-o-guga]]"
created: 2026-12-04
tags: [frente, soul-sdk, metas]
---

# Metas do soul-sdk

## Como ler

1. Este documento funde nove folhas de estudo de 04/12 (A a I): frentes, mente, lar e código. As folhas somavam cerca de 230 metas; aqui são 44.
2. Estado: **feito** (existe no código ou foi provado), **em parte**, **falta**, **não sei**. Cada estado traz a evidência em uma linha.
3. Origem: letra da folha e número da meta dela (ex.: `A7`), ou seção (`H§3`).

Problemas: **P1** o supervisor ficou com o que é do ser. **P2** o motor gasta demais para centenas de usuários com muitos agentes. A nota central é [[eu-e-o-guga]], e o molde vem de [uma referência externa](https://example.com/molde).

## Pendências

- [x] Fundir as nove folhas numa nota só
- [x] Marcar o estado de cada meta com a evidência
- [ ] Guga confirma as metas do P1
- [ ] Decidir quem segura o relógio da agenda

## As metas

### P1: soul-sdk e soul-cli bastam para ligar um ser

**M-01. Um ser liga inteiro só com soul-sdk e soul-cli; o supervisor dá autonomia, não funcionalidade.**
- Estado: em parte. Nascimento, caráter, conta e mãos locais funcionam só com soul-cli (H§3). Faltam o relógio da agenda e a noite da mente automática (digestão e `examining`).
- Origem: A2, B1, C§6, E8, G1, H§3.
- Citação: "sem o supervisor o agente perde autonomia, *não funcionalidades*" (PO, 17/11).

**M-08. Lei dos turnos: o motor nunca inventa um turno; o host autoriza cada um.**

```ts
// O host decide se o turno acontece; o motor só pergunta.
const session = await openSession(agent, {
  authorizeTurn: async (turn) => turn.reason !== "patrol" || budget.left() > 0,
  historyFromDisk: true,
})
```

> O relógio do hospedeiro só acorda o que a agenda já diz.

## Números

| medida | valor | origem e data |
|---|---|---|
| filho ocioso compilado | ~225 MB RSS (com tsx, ~1 GB) | H§5, código 5.5.0 |
| sessão ociosa | 5-10 MB; 0,19 MB com `historyFromDisk` | A, 3.7.2 |
| crescimento por turno | 1 MB de histórico por turno; **0,04 MB** com GC | A, H§5 |

## Listas aninhadas

- Primeiro nível com texto longo o bastante para quebrar a linha quando a coluna for estreita e mostrar o recuo pendurado
  - Segundo nível
    - Terceiro nível com `código` e **negrito**
  - [ ] Tarefa aninhada
  - [x] Tarefa aninhada feita
1. Primeiro passo
2. Segundo passo
   1. Subpasso

| célula | formatação |
|:---|---:|
| **negrito** e _itálico_ | `código` |
| [link](https://example.com) | [[eu-e-o-guga]] |
