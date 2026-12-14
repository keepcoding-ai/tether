# Como fazer uma prancheta (um pad das barras laterais)

> Os caminhos de código citados aqui (`app/`, `src/`, `extensions/`, `test/`, `docs/`) são do repositório do tether: só com o clone. Sem ele, use a API e as regras, e não procure os arquivos.

Leia antes de criar ou mudar uma prancheta. O contrato vive em `extensions/types.ts` (`PadContribution`, o manifesto) e em `app/renderer/ext-api.ts` (`PadType`, `PadHost`, `PadView`).

## 1. A regra

Prancheta = barra de título + conteúdo. O núcleo desenha a barra de TODA prancheta (`app/renderer/sidebars.ts`, `buildWrapper`); a extensão desenha só o conteúdo. O cartão é `.pad-card`, a barra é a sua primeira linha, `.pad-head`, dentro do cartão, no tom da faixa de abas das mesas, com um traço embaixo. A ordem é uma só: nome · contexto · ações fixadas · ⋯ · X. O ⋯ e o X existem em toda prancheta, no mesmo lugar.

Não existe mais opção para a vista desenhar o próprio cabeçalho (o antigo `absorbsHeader` foi aposentado): cada prancheta inventava a barra, com botões feitos à mão que não se fixavam, não se ocultavam e não apareciam em "Ações rápidas…". O `test/unit/arch.pad-head.test.ts` barra a volta: ninguém declara `absorbsHeader`, o contrato não tem opção de cabeçalho e nenhuma extensão nomeia as classes da barra (`pad-card`, `pad-head`, `pad-title`, `pad-context`, `pad-more`, `pad-close`…), nem no código nem no CSS.

## 2. O que a prancheta diz, e onde aparece

- **Nome:** o `title` do manifesto, o mesmo do ícone e do menu.
- **Contexto:** `PadHost.setContext(texto)`, o texto apagado depois do nome ("3 rodando"); numa prancheta de mesa ou de painel vem antes do nome da mesa ou do painel. Vazio limpa.
- **Ações:** `PadView.menu()` devolve as linhas do menu da prancheta (com id); a peça de barra as mostra no ⋯ e a pessoa fixa, oculta e reordena. Mudou o que `menu()` devolve: `PadHost.menuChanged()`.
- **Fechar, mover de lado, restaurar:** são do núcleo (`PadHost.menuItems()`), já estão no ⋯ e no X.

## 3. Prancheta com painéis (`frames: true`)

A faixa de abas do quadro ocupa o lugar do nome, na mesma linha (`tab-strip.ts`, modo prancheta: `.pad-head.pad-tabs`). A vista avisa com `PadHost.setMenuHosted(true)` enquanto há aba e `false` quando não sobra nenhuma; aí o núcleo volta a desenhar a barra com o nome. Uma barra por vez, nunca duas linhas. Em qualquer outra prancheta, `setMenuHosted` não faz nada.

## 4. O conteúdo

O corpo (`.pad-body`) é da vista. Ela não desenha cartão, borda nem barra em volta: o cartão já está lá. Cores vêm dos tokens do tema.

## 5. Pranchetas de recurso (Guias, Computador, Processos)

As três pranchetas que gerem o que os agentes abrem (prazos, pedidos, fechados, replay, problema) seguem um molde comum: veja [pranchetas-de-gestao.md](./pranchetas-de-gestao.md).
