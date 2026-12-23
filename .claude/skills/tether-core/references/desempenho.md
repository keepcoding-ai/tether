# Provar o desempenho

As regras de construção e a lista de conferência estão em [janela-leve.md](../../../../extensions/skills/library/tether-dev/references/janela-leve.md): leia primeiro. Aqui está como se prova no repositório.

## O teste conta, não cronometra

Todo conserto de desempenho nasce com um `test/e2e/app.perf-*.test.ts` que falha antes e passa depois. O que ele afirma é uma contagem por gesto: barras refeitas, leituras forçadas, buscas completas, elementos refeitos. Tempo varia com a máquina: imprima, não afirme. `app.perf-style-scope` conta quantos elementos uma mutação refaz e guarda a regra do `:has()`, que também vale para `#workbench` e `.frame-dock`.

Depois do seu teste, rode os vizinhos que você poderia ter quebrado (mover painel, painéis escondidos, terminal parado) e conte o que deu, inclusive falha antiga.

## Do "está lento" à causa

1. **Reproduza o gesto exato dela,** no tamanho do uso dela.
2. **O perfil ligado antes do gesto.** `npm run perf:capture` grava medida limpa, perfil e trace numa janela isolada.
3. **Leia a cadeia, não o topo.** O tempo próprio diz onde se gastou; os quadros de fora dizem quem pediu. Pouco JavaScript com a tela presa aponta para estilo, layout ou pintura: aí quem responde é o trace.
4. **A causa é uma frase com a função e o número.** Antes de crer num número, diga o que ele conta.
5. **Uma causa, um conserto, medir de novo.**
