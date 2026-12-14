# Inventário: popups de vista

Só a família do quickview: o que mostra uma vista (terminal, tela, guia, imagem) por cima da tela sem levá-la para a mesa. Diálogos, menus, popovers e formulários ficaram de fora (a versão larga deste arquivo está no histórico do git, `84d93b8c`).

Tamanhos, cantos, sombra e fundo abaixo são medidas; a coluna "Como fecha" vem dos comentários e do código de `peek.ts`, não de teste de cada tecla. Medidas lidas pelo Electron do worktree (janela de 1280×800, tema escuro, `getComputedStyle`): `C:/atrium/.tmp/auditoria/popups/medidas.json`. Capturas na mesma pasta, citadas na tabela. O visualizador de imagem do canal não tem captura (precisa de um canal com imagem; as medidas dele vêm do CSS, `channels.css`).

## A família: 5 popups, 3 jeitos

| # | Popup | Monta (arquivo · função) | Moldura | Cabeçalho | Como fecha | Tamanho · cantos · sombra · fundo | Reaproveita | Captura |
|---|---|---|---|---|---|---|---|---|
| 1 | **Gaveta** (chip F1…F4; no exemplo, F3) | `app/renderer/desk-set.ts` · `mount` (popup) | `.desk-layer.popup`, sem `dialog`, sem véu: a mesa de baixo fica inerte atrás | faixa de 26px: pílula "‹ Mesa 1" (esq.), ícone + "Gaveta 3" (centro), chip `F3` + ✕ de 20px (dir.) | ✕, a pílula "‹ Mesa 1", a tecla do chip, Esc fora do conteúdo | 1177×746 (todo o espaço da mesa, `inset 5px 8px 8px`) · 12px · `--drawer-shadow` + anel de 1px da cor da mesa · `--desk-bg` (sem borda) | `Desk` do dock (o corpo é uma mesa de verdade); ✕ `.ib`; `closePopupDesk` | `01-gaveta-f3.png` |
| 2 | **Espiar slot sem guia** (cartão do agente) | `app/renderer/peek.ts` · `Peek` (`peek(slotId)`) | `.peek-layer` > `.peek-card` | 44px: ícone, título, estado ("ocioso agora"), botão **"Abrir nesta mesa"**, botão **"Fechar" com rótulo** (azul, 83×30) | "Fechar", o atalho `peek.close` (Ctrl+` ou Ctrl+Shift+O), a margem escura, Esc fora do terminal (no terminal o Esc é do agente) | 1249×769 (16px de cada borda) · 12px · `--drawer-shadow` · `--bg-2` com borda 1px · véu de 45% preto | `TerminalPanel` do dock | `04-espiar-slot-sem-guia.png` |
| 3 | **Espiar tab de terminal fora de vista** (modal) | `peek.ts` · `peekPane` via `main.ts` | igual ao 2 | igual ao 2, com **"Ir para a guia"** no lugar de "Abrir nesta mesa" | igual ao 2 | igual ao 2 | o terminal da própria guia emprestado (`lend`) | `02-quickview-guia-modal.png` |
| 4 | **Tela de sistema no cartão** (Configurações, Atalhos, Extensões) | `peek.ts` (tela sem slot) via `settings.show` | igual ao 2 | igual ao 2 ("Abrir nesta mesa", "Fechar"); sobre um agente ganha "← agente" | igual ao 2 | igual ao 2 | `PaneType.create()` da extensão | `05-tela-de-sistema-no-cartao.png` |
| 5 | **Quickview acoplado** (Regency, link "Espiar", notificação de canal, Alt+clique) | `peek.ts` · `openPane` com `over` | `.peek-layer` sem véu > `.peek-card` | 44px: ícone, título, etiqueta do tipo ("terminal"), "em Mesa 1" com a cor da mesa, selos, **✕ só de ícone (30×30)**; botão Ampliar (existe, mas ficou oculto nesta captura: só aparece quando o anfitrião passa `quick`) | ✕, Esc no cabeçalho e no rodapé, atalho, o item que abriu; some se `over` sai da tela | 640×540, canto superior direito de `over` · **10px** · `--drawer-shadow` · `--bg-2` com borda · sem véu, nada inerte | `paneCardHead/paneCardFoot` (peek-rules), menu da guia no rodapé, "Ir até a guia" | `03-quickview-acoplado.png` |
| 6 | **Visualizador de imagem do canal** | `extensions/channels/renderer/viewer.ts` | `.ch-viewer` > `.ch-vbox` | cabeçalho com ✕ (`glyph('x')`); rodapé "Esc ou ✕ fecha · ← →" com `kbd`, contagem n/m | ✕, Esc, margem | cobre o painel do canal (padding 6px) · 10px · `--shadow` · `--bg-2` · scrim de 55% preto | nada do núcleo: tudo próprio da extensão | sem captura |

(As linhas 2, 3 e 4 são o mesmo cartão com conteúdos diferentes; o jeito é um só, e a tabela as separa porque o cabeçalho muda de botões.)

## Jeitos lado a lado

| | A. Camada na mesa (gaveta) | B. Cartão modal (peek) | C. Cartão acoplado (quickview) | D. Visualizador do canal |
|---|---|---|---|---|
| Popups | 1 | 2, 3, 4 | 5 | 6 |
| Elemento | `div.desk-layer.popup` dentro do dock | `#peek` > `.peek-layer` > `.peek-card` (fora do dock) | o mesmo `.peek-card`, `.peek-layer` sem véu | `div.ch-viewer` dentro do painel |
| Cobre | a mesa inteira, menos as barras laterais | a janela inteira, 16px de margem | um canto de um elemento (`over`) | só o painel do canal |
| Fundo atrás | mesa de baixo inerte e visível | véu de 45% preto, janela inerte | nada | scrim de 55% preto |
| Cantos | 12px | 12px | **10px** | 10px |
| Sombra | `--drawer-shadow` + anel colorido | `--drawer-shadow` | `--drawer-shadow` | `--shadow` (a de uma camada) |
| Fundo da moldura | `--desk-bg`, sem borda | `--bg-2`, borda 1px | `--bg-2`, borda 1px | `--bg-2`, borda 1px |
| Cabeçalho (altura) | 26px | 44px | 44px | próprio |
| Título | ícone + nome da gaveta, ao centro | título + estado, à esquerda | título + etiqueta + "em <mesa>", à esquerda | nome do arquivo |
| Chip de tecla | sim, `F3` (a tecla da gaveta), no canto direito | não (a dica é texto no rodapé) | não (a dica é texto no rodapé: "Esc aqui fecha · Ctrl+`…") | sim, `Esc` no rodapé (`kbd`) |
| ✕ | `.popup-x`, ícone 20×20, depois do chip | botão **"Fechar" com rótulo**, azul, 83×30 | `qv-close`, ícone 30×30 | `glyph('x')` no cabeçalho |
| Caminho de volta | "‹ Mesa 1" no cabeçalho | "Abrir nesta mesa" / "Ir para a guia" | "Ir até a guia" no rodapé | — |
| Esc | fecha fora do conteúdo | fecha fora do conteúdo (no terminal é do agente) | fecha só no cabeçalho, no rodapé e na linha que abriu | fecha |
| Componente comum | `Desk` | `peek.ts` | `peek.ts` | nenhum |

## Diferenças que aparecem

- **O ✕ tem três formas** na mesma família: ícone de 20px com o chip da tecla (gaveta), botão azul com rótulo "Fechar" (peek modal) e ícone de 30px sem rótulo (quickview acoplado). O peek modal e o acoplado são o mesmo `Peek`, mas montam o botão de fechar de jeitos diferentes.
- **Chip de tecla**: só a gaveta mostra a tecla no cabeçalho, ao lado do ✕. Os cartões do `peek` dizem a tecla em texto no rodapé; o visualizador a diz em `kbd` no rodapé.
- **Cantos**: 12px (gaveta, peek modal) contra 10px (acoplado, visualizador). A mesma `.peek-card` muda de 12 para 10px conforme é modal ou acoplada.
- **Sombra**: três camadas (`--drawer-shadow`) nos três primeiros jeitos; uma camada (`--shadow`) no visualizador.
- **Fundo da moldura**: a gaveta usa `--desk-bg` sem borda e parece parte da mesa; os cartões usam `--bg-2` com borda.
- **Altura do cabeçalho**: 26px (gaveta) contra 44px (cartões).
- **Esc**: no cartão acoplado, Esc fecha só na faixa e no rodapé; no modal, em qualquer parte fora do conteúdo.
- **Véu**: gaveta, nenhum véu (mesa de baixo visível e inerte); modal, 45%; acoplado, nenhum; visualizador, 55%.

## Depois: o popup único (`popup-head.ts`, `popup.css`)

Os seis agora usam o mesmo componente (`popupClose` em `app/renderer/popup-head.ts`: um botão com `<kbd>tecla</kbd>` e ✕ dentro, a tecla antes do ✕; sem tecla, só ✕) e o mesmo CSS (`app/renderer/popup.css`: `.pop-frame` com cantos de 10px, `--drawer-shadow` e `--bg-2`; `.pop-head` de 34px). O botão azul "Fechar" e o ✕ solto de 30px saíram; a tecla saiu do rodapé. Clicar no botão e apertar a tecla chamam o mesmo fechar. Capturas novas em `C:/atrium/.tmp/auditoria/popups/depois/`.

| # | Popup | Usa | Tecla dentro do botão | Captura |
|---|---|---|---|---|
| 1 | Gaveta | `desk-set.ts` (`.popup-head.pop-head`, `.pop-frame`) | a da gaveta (F3 na captura) | `depois/01-gaveta-f3.png` |
| 2 | Espiar slot sem guia | `peek.ts` (`.peek-head.pop-head`) | o atalho `peek.close` | `depois/04-espiar-slot-sem-guia.png` |
| 3 | Espiar tab de terminal fora de vista | `peek.ts` | idem | `depois/02-quickview-guia-modal.png` |
| 4 | Tela de sistema no cartão | `peek.ts` | idem | `depois/05-tela-de-sistema-no-cartao.png` |
| 5 | Quickview acoplado | `peek.ts` (`.qv-head.pop-head`) | `Esc` (o cartão grande mostra o atalho, porque o Esc só o reduz) | `depois/03-quickview-acoplado.png` |
| 6 | Visualizador de imagem do canal | `viewer.ts` (`.ch-vh.pop-head`, `.ch-vbox.pop-frame`) | `Esc` | sem captura; fechado pelo botão em `app.channels-attach-drop` |

Fica como estava, de propósito: a pílula "‹ Mesa 1" da gaveta e os botões "Abrir nesta mesa", "Ir até a guia" e Ampliar continuam à esquerda do fechar; o rodapé do cartão grande ainda diz "Esc reduz" (o que o Esc faz, não como fechar).
