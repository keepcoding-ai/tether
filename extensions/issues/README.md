# issues: a tela da issue

A guia de uma issue mostra, numa página só, o que impede, a visão, o que precisa da pessoa, os entregáveis, o plano, as tarefas dela, o workflow e os anexos. Tudo o que tem conteúdo se recolhe e se abre: por clique, por teclado e por toque. O que não tem o que mostrar não ganha seta.

| Arquivo (`renderer/`) | O que tem |
|---|---|
| `issue-pane.ts` | A guia: liga as partes, guarda as dobras e desenha o botão da issue inteira |
| `sections.ts`, `vision-section.ts`, `hold-blocks.ts` | As seções e as linhas delas |
| `plan-view.ts`, `plan-rows.ts` | O plano, com dobras próprias |
| `attachments.ts`, `workflow-section.ts` | As duas seções que se desenham sozinhas |
| `fold-rules.ts` | O que dobra, sob qual chave e com qual padrão (puro) |
| `fold-memory.ts` | O que a pessoa escolheu, por issue, no armazenamento da janela |
| `fold-parts.ts` | O contrato `Foldable` e o botão "tudo" |
| `line-head.ts`, `line-keys.ts` | A cabeça de uma linha que dobra e as setas do teclado |
| `item-strip.ts`, `blocks.ts` | Os sinais e o "…" de cada linha; os trechos em markdown |

## Como as dobras funcionam

**Recolher é CSS.** A linha recolhida leva `.shut` e o CSS esconde o corpo; nada sai da página. Por isso um texto em escrita sobrevive a qualquer dobra.

**Chaves e polaridade.** São dois mapas, e o sentido de um é o contrário do outro:

| Mapa | Chaves | Valor |
|---|---|---|
| `SectionFolds` | `s:<seção>`, `g:<seção>.<grupo>`, `i:<item>`, `i:hold:<bloco>`, `p:<entregável>` (a passlist) | `true` = recolhido |
| `PlanFolds` | o id do item do plano | `true` = aberto |

**Padrões.** Chave ausente vale o padrão, que segue o estado do item. Seções e perguntas começam abertas; um entregável só começa aberto quando espera a aprovação dela; uma passlist toda conferida, um tópico da visão e um item que só tem trecho começam recolhidos. Só o que a pessoa escolheu é gravado, e a escolha dela vence o padrão.

**Memória.** Uma chave por issue (`tether.issues.folds:<id>`), lida ao abrir a guia. Sem nada nela, valem os parâmetros da guia. Cada gesto grava uma vez, inclusive o botão da issue inteira.

**Botão "tudo".** Com algo aberto, recolhe; com nada aberto, abre. O da issue inteira olha as seções: o que está aberto dentro de uma seção recolhida não conta, porque recolhê-lo não mudaria a tela. Sem nada a dobrar, o botão some.

**Trechos.** Abrir a linha abre o trecho quando ela chega à vista, para "expandir tudo" não criar dezenas de quadros de uma vez. Abrir o trecho pelo menu abre a linha junto. Um trecho que chega de um agente nunca abre o que a pessoa recolheu.

**Teclado.** Com o foco numa linha: ↑ ↓ andam pelas linhas visíveis, Home e End vão às pontas da página, → abre ou entra, ← recolhe ou sobe, Enter e Espaço dobram.

**Toque.** Em `@media (pointer: coarse)` os alvos têm 44 px, e os sinais da linha dão lugar ao "…", que abre o menu do item.

## Acrescentar um item que dobra

1. Em `fold-rules.ts`, devolva uma `FoldLine` para ele (chave, `shut` padrão, `id`) e ponha-a em `foldTree`. Sem conteúdo, devolva `undefined`: a linha fica sem seta.
2. Desenhe a cabeça com `line-head.ts`: o `data-line` é o que as setas procuram, e o `aria-expanded` diz o estado.
3. Esconda o corpo por `.shut` no CSS; não o remova nem o recrie.
4. Uma seção que se desenha sozinha implementa `Foldable` e entra em `sideSections()`, em `issue-pane.ts`.

## Testes

`ext.issues-fold-issue` (a guia inteira), `ext.issues-folds`, `ext.issues-fold-memory`, `ext.issues-line-keys`, `ext.issues-plan-view` e `ext.issues-workflow-fold`.
