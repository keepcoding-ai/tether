# A janela leve

> Os caminhos de código citados aqui (`app/`, `src/`, `extensions/`, `test/`, `docs/`) são do repositório do tether: só com o clone. Sem ele, use as regras, e não procure os arquivos.

Leia antes de escrever qualquer coisa que roda na janela (a metade `renderer` de uma extensão, CSS inclusive).

## 1. A conta

O tether é feito para ter muita coisa aberta: várias mesas, centenas de painéis, dezenas de notas. Todo custo que cresce com **o que está aberto**, em vez de crescer com **o que a pessoa vê e faz**, vira travamento no uso de verdade e passa despercebido no teste pequeno. Antes de cada linha, pergunte: isto custa por painel aberto ou por gesto?

## 2. Casos que já aconteceram

Medidos numa janela com 6 mesas e cerca de 200 painéis.

| Sintoma | Causa provada | Conserto | Antes → depois |
|---|---|---|---|
| Reinício lento, tudo lento | uma regra CSS com `:has()` invalidava o estilo do documento inteiro a cada mutação | o código que conhece o estado põe uma classe | 41 s → 7 s de CPU na subida |
| Fixar um item de menu trava | o aviso ia às 202 barras de ações, com 3 à vista | aviso por superfície; barra escondida só marca que ficou velha | 202 barras refeitas → 1 |
| Troca de mesa pesada | medidas lidas depois de escritas, intercaladas | tamanho guardado do observador; leituras em lote | ~210 → ~20 ms |
| Troca de guia com atraso | achar um painel refazia a lista de todos | índice de painel para mesa | ~245 → ~13 ms |
| Janela gastando parada | animação infinita escondida, medidor que pedia quadros, objetos fechados ainda presos | o escondido e o fechado não custam | 29,5 → 1,2 quadros/s em repouso |

## 3. Como construir

- **CSS.** `:has()` só em elemento baixo, com argumento de filho direto que termina em classe ou id. Nunca em `body`, `#workbench`, `.frame-dock` ou outro contêiner alto: o estado dele se diz por uma classe posta pelo código que muda o estado.
- **Eventos.** O aviso leva a chave do que mudou, e só quem depende dela ouve. `onChange()` sem argumento ouvido por N objetos custa N. O que está fora de vista marca que ficou velho e paga quando aparecer.
- **Medidas.** `clientWidth`, `offsetWidth`, `getBoundingClientRect`, `getComputedStyle` e `checkVisibility` depois de uma escrita no DOM forçam estilo e layout na hora. Tente nesta ordem: (1) não ler, usando o tamanho que o `ResizeObserver` ou o `IntersectionObserver` entrega; (2) não refazer, saindo cedo quando as entradas são as mesmas; (3) ler tudo e só depois escrever tudo, numa microtarefa quando o que entra em vista precisa saber no mesmo quadro.
- **Buscas.** Função chamada por item não varre a coleção: vira índice. O índice é invalidado em todo evento que muda onde a coisa mora e conferido antes do uso; índice velho é defeito de correção, não de desempenho.
- **Repouso.** Animação infinita, `requestAnimationFrame` permanente e timer por painel só existem enquanto o elemento está à vista. Instrumento de medida custa zero em repouso.
- **Descarte.** Todo ouvinte em `document` ou `window`, todo observador e toda inscrição nascem com o `dispose` registrado no dono (os disposables que `activate` devolve). Não troque a identidade de objetos para resolver retenção.
- **Terminal.** Painel escondido não recebe saída, terminal parado e escondido solta o xterm, e WebGL só existe no que está à vista (o limite é de cerca de 16 contextos). O terminal que volta tem conteúdo no primeiro quadro.

## 4. Lista de conferência

Responda a cada linha antes de entregar:

1. Há `:has()` novo? Está em elemento baixo, com argumento de filho direto terminando em classe ou id?
2. O aviso diz o que mudou? Quantos ouvintes existem com 200 painéis?
3. O que está escondido marca "fiquei velho" em vez de se refazer agora?
4. Há leitura de medida depois de uma escrita?
5. Alguma função chamada por item varre a coleção?
6. Há animação, quadro ou timer que continua com o elemento escondido?
7. Tudo que se inscreveu tem o `dispose` registrado?
8. Há um teste que conta o custo por gesto? (só com o clone)
9. O gesto foi rodado com muitas mesas e painéis, e não só na janela vazia?

## 5. O teste conta, não cronometra (só com o clone)

Todo conserto de desempenho nasce com um `test/e2e/app.perf-*.test.ts` que falha antes e passa depois. O que ele afirma é uma contagem por gesto: barras refeitas, leituras forçadas, buscas completas, elementos refeitos. Tempo varia com a máquina: imprima, não afirme. `app.perf-style-scope` conta quantos elementos uma mutação refaz e guarda a regra do `:has()`.

Depois do seu teste, rode os vizinhos que você poderia ter quebrado (mover painel, painéis escondidos, terminal parado) e conte o que deu, inclusive falha antiga.

## 6. Quando a pessoa diz que está lento

1. **O gesto exato dela.** Pergunte qual é ("fixar um item de menu", "trocar de guia") e reproduza esse, no tamanho do uso dela. Consertar outra coisa verdadeira não muda nada para ela.
2. **O perfil ligado antes do gesto.** Com o clone, `npm run perf:capture` grava medida limpa, perfil e trace numa janela isolada.
3. **Leia a cadeia, não o topo.** O tempo próprio diz onde se gastou; os quadros de fora dizem quem pediu. Pouco JavaScript com a tela presa aponta para estilo, layout ou pintura: aí quem responde é o trace.
4. **A causa é uma frase com a função e o número.** "Parece" não é causa. Antes de crer num número, diga o que ele conta.
5. **Uma causa, um conserto, medir de novo.**

Sem o clone não há como gravar esse perfil nem consertar o núcleo: registre o gesto exato, quantas mesas e painéis estavam abertos e o que apareceu na tela, para quem mantém o tether.
