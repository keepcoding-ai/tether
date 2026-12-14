# Inventário: o LAF dos popups

Retrato fiel, só leitura de código (14/12/2026, branch `agent/close-btn`). Nada aqui propõe solução. Medi cada moldura no CSS que a pinta; tokens em `app/renderer/tokens.css` (`--shadow` = `0 6px 20px` a .5 no escuro e .18 no claro; `--drawer-shadow` = três camadas; `--backdrop` = .6 / .35). Raios e fundos são os do CSS, não os da tela renderizada. Não gerei capturas: o brief as pedia "se puder" e o levantamento não precisou do Electron.

Limite do levantamento: moldura, tamanho, raio, sombra e fundo vêm do CSS e valem para todas as linhas. A coluna **Fecha** e o **Cabeçalho** foram lidos no código só nas linhas 1 a 17, 22, 23 e 25 a 27; nas demais (18 a 21, 24, 28 a 37) são o que o desenho do componente indica e merecem conferência antes de virar regra.

Convenção das colunas: **Fecha** = ✕ (botão visível), Esc, fora (clique fora/margem), botão (botão de texto Cancelar/Fechar).

## Tabela

| # | Popup (nome na tela) | Monta (arquivo · função) | Moldura (classe) | Cabeçalho | Fecha | Filtros / chips | Tamanho · cantos · sombra · fundo | Reaproveita |
|---|---|---|---|---|---|---|---|---|
| 1 | Paleta de comandos / Ir para… | `app/renderer/index.html`, `palette.ts` · `CommandPalette` | `dialog.palette` | sem título; campo + chip `Esc` + ✕ (`.pal-x`) | ✕, Esc, fora | `>` troca de modo; sem chips | 600px, topo 48px · 10px · `--shadow` · `--bg-2`, backdrop transparente | `.ib` |
| 2 | Seletor da porta (juntar ao canal, dar a guia…) | `app/renderer/door/picker.ts` · `build` | `dialog.picker` | `pk-title` + `pk-step`; campo + chip `Esc` + ✕ (`.pk-x`) | ✕ (fecha tudo), Esc (volta um passo), fora | tags (`pk-tags`), rodapé de confirmar | 520px, topo 48px · 10px · `--shadow` · `--bg-2`, backdrop transparente | `.ib`, ícones do app |
| 3 | Gaveta / popup de mesa de sistema (chip F1…F4, Ctrl+`) | `app/renderer/desk-set.ts` · `mount` | `.desk-layer.popup` | faixa de 26px: pílula "‹ mesa de baixo", ícone + nome, chip da tecla, ✕ (`.popup-x`) | ✕, a pílula, a tecla do chip, Esc (fora do conteúdo) | nenhum | `inset: 5px 8px 8px` · 12px · `--drawer-shadow` + anel de 1px da cor da mesa · `--desk-bg`; a mesa de baixo fica inerte, sem backdrop | `.ib`; `closePopupDesk` do `main.ts` |
| 4 | Quickview / Espiar (cartão) | `app/renderer/peek.ts` · `Peek` | `.peek-card` (`#peek`) | tipo, "onde" (mesa e cor), estado, emblemas, selos, tamanho, ✕ (`qv-close`); versão grande tem botão "Fechar" com rótulo | ✕/Fechar, Esc (no terminal o Esc é do agente), fora, atalho | menu do rodapé, faixa de acordar | `inset: 16px` · 12px · `--drawer-shadow` · `--bg-2` | `iconButton`, `.ib` |
| 5 | Novo painel | `app/renderer/index.html` (`#dlg-new`), `chooser.ts` | `dialog.form.chooser-dlg` | badge, `h2` 16px, chip de contexto, ✕ (`btn-new-close`, `.ib`) | ✕, Esc, "Cancelar Esc" no rodapé do chooser | trilho de tipos, chips do tipo (× próprio) | `min(600px,94vw)` × `min(600px,86vh)` · 10px · `--shadow` · `--bg-2`, backdrop `--backdrop` | `.ib` |
| 6 | Perfis de lançamento | `index.html` (`#dlg-profiles`), `profiles.ts` | `dialog.form.manager` | badge, título + subtítulo, ✕ (`btn-profiles-close`, classe `cancel`, não `.ib`) | ✕, Esc | — | 560px, padding 18/22 · 10px · `--shadow` · `--bg-2`, `--backdrop` | — |
| 7 | Tema do tether | `index.html` (`#dlg-term-theme`) | `dialog.form.term-theme` | badge, título + subtítulo, ✕ (`btn-term-theme-close`, classe `cancel`) | ✕, Esc | — | 560px · 10px · `--shadow` | — |
| 8 | Mover… | `app/renderer/move-dialog.ts` | `dialog.ask.move` | badge, `h2`, chip da origem, ✕ (`mv-x`, estilo próprio) | ✕, Esc, "Cancelar Esc" | seg. "Este painel / O quadro inteiro", dicas `kbd` no rodapé | `min(960px,95vw)` × `min(640px,92vh)` · 10px · `--shadow` · `--bg-2`, `--backdrop` | — |
| 9 | Pausa das sessões | `app/renderer/sessions-dialog.ts` | `dialog.ask.pause-dlg` | título, ✕ (`pd-x`, estilo próprio) | ✕, Esc | lista à esquerda, colunas | `min(1080px,92vw)` × `min(700px,88vh)`; três "tiers" com fonte 13/14/20px · 10px (`.7em` no wide) | — |
| 10 | Emblemas | `app/renderer/tab-emblems.ts` · `build` | `dialog.ask.emb-dlg` | `emb-h`: ícone, título, ✕ (`emb-ib`, estilo próprio) | ✕, Esc, Tab, fora | busca de ícone, seletor de cor | do `.ask` (540px) · 10px | — |
| 11 | Diálogo genérico (perguntas, confirmações) | `app/renderer/dialog.ts` · `showDialog` | `dialog.ask.<tom>` | badge + `h2`; sem ✕ | botão de cancelar com chip `Esc`, Esc | "lembrar" (checkboxes) | 540px · 10px · `--shadow` · `--bg-2`, `--backdrop` | — |
| 12 | Conectar a extensão do navegador | `extensions/web-bridge/renderer.ts` | `dialog.ask.info.web-bridge-guide` | badge + título; sem ✕ | botão "Fechar Esc", Esc | — | 600px · 10px | `.ask` |
| 13 | Senha da sincronização | `extensions/sync/passphrase-form.ts` | `dialog.ask.info.sync-pass` | título; sem ✕ | "Cancelar", Esc | — | 540px · 10px | `.ask` |
| 14 | Criar na regência (passos) | `extensions/regency/renderer/create-view.ts` | `dialog.rg-cr` | `rg-cr-head`: voltar, título, trilha de passos, ✕ (`rg-cr-x`) | ✕, Esc volta um passo (no primeiro fecha), "Voltar" | trilha "Passo n de m", lista com busca | 440px · 12px · `--shadow` · `--bg-2`, backdrop `rgba(0,0,0,.32)`, fonte 12.5px | iconButton próprio |
| 15 | Novo processo (regência) | `extensions/regency/renderer/new-process-view.ts` | `dialog.rg-cr.rg-np` | título, ✕ (`rg-cr-x`) | ✕, Esc, "Cancelar" | — | idem 14 | idem |
| 16 | Cartão de pergunta / aviso do canto | `app/renderer/ask-card.ts` | `.ask-card` | linha do agente com faixa de cor à esquerda; ✕ é o caractere `×` (`ask-close`, "Dispensar") | ✕, ações do cartão | — | `min(340px,…)`, canto inferior direito, z 1000 · 8px · `--shadow` · `--bg-3`, borda esquerda 4px na matiz | `.ask-ib` |
| 17 | Nova enquete (no canal) | `extensions/channels/renderer/poll-form.ts` | `.ch-pf` | `ch-pf-head`: ícone, "Nova enquete", dica `Esc cancela` (texto, não botão) | Esc, "Cancelar" no rodapé | tipo, prazo, quem vota | largura do canal · 10px · sombra própria `0 6px 20px /.35` · `--bg-3` | — |
| 18 | Reagir (emoji) / "Com sentido combinado" | `extensions/channels/renderer/channel-pane.ts` (`openPicker`), `emoji-picker.ts` | `.ch-pick` | `h4` 10.5px caixa-alta; sem ✕ | Esc, fora, escolher | grade de 5, busca de emoji | 308px, canto do canal · 10px · `--shadow` · `--bg-3` | — |
| 19 | Caixa de fixadas | `channel-pane.ts` · `closePinBox` | `.ch-pinbox` | `ch-pb-head` título + contagem; ✕ só em cada fixada ("Desafixar") | Esc, fora | — | 340px · 10px · `--shadow` · `--bg-3` | — |
| 20 | Caixa de reservas | `channels.css` `.ch-reservebox` | `.ch-reservebox` | `ch-rb-title` + `ch-rb-lead`; sem ✕ | Esc, fora | seletor de reserva | 320px · 10px · `--shadow` · `--bg-3` | — |
| 21 | Lista de menções (@) | `channels.css` `.ch-mention-list` | `.ch-mention-list` | nenhum | Esc, escolher | filtra pelo texto | 180–320px, max 200px · 8px · sombra própria `0 6px 20px /.25` · `--bg-2` | — |
| 22 | Visualizador de imagem | `extensions/channels/renderer/viewer.ts` | `.ch-viewer` > `.ch-vbox` | cabeçalho com nome e ✕ (`closeBtn`); rodapé "Esc ou ✕ fecha · ← →" com `kbd` | ✕, Esc, margem | contagem n/m | cobre o painel (padding 6px) · 10px · `--shadow` · `--bg-2`, scrim 55% preto | `glyph('x')` |
| 23 | Busca na nota | `app/renderer/note-find.ts` | `.note-panel .nf-bar` | barra de 38px: campo, contagem, setas, ✕ (`nf-close`) | ✕, Esc | modos de busca | canto do painel · 10px · `--shadow` · `--bg-2` | `.ib`-like próprio |
| 24 | Seletor de coluna / lista do quadro | `extensions/boards/renderer/board-pane.ts` · `pickGo` | `.bd-pk` | `bd-pkh` título + legenda; sem ✕ | Esc, fora, escolher | filtro por texto | max 320px · 8px · sombra própria `0 8px 24px /.35` · `--bg` | — |
| 25 | Nova frente | `extensions/efforts/renderer/create-dialog.ts` | `.ef-veil` > `form.ef-dialog` | `h2.ef-dialog-t` 14px; sem ✕ | "Cancelar", Esc | campos Título, Dono, Mesa | `min(440px,…)`, padding 14px · 10px · `--shadow` · `--bg-2`, véu 55% | — |
| 26 | Diálogos da bancada de frentes | `extensions/efforts/renderer/effort-ui.ts` | `.ef-veil` | idem 25 | idem | — | idem | `.ef-veil` |
| 27 | Confirmações dos dispositivos remotos | `extensions/remote/renderer/devices-view.ts` | `.rr-dialog` > `.rr-dialog-box` | `h4` 13.5px; sem ✕ | "Cancelar", Esc | — | `min(340px,100%)`, padding 16px · 12px · `--shadow` · `--bg-2`, véu 55% | — |
| 28 | Lista de sessões (barra do topo) | `app/renderer/sessions-menu.ts` | `#sessions-list` | seções com títulos; sem ✕ | Esc, fora | grupos | 440px, âncora no botão · 8px · `--shadow` · `--bg-2` | — |
| 29 | Menu rápido (criar/buscar) | `app/renderer/quick-menu.ts` | `#quick-menu` | campo de busca; sem ✕ | Esc, fora, escolher | resultados | 420px · 8px · `--shadow` · `--bg-2` | — |
| 30 | Notificações (sino) | `app/renderer/bell.ts` · `paintPop` | `.bell-pop` | `bell-head`: "Pedem atenção" + link "Marcar como vistas"; sem ✕ | fora, Esc | nível (radios), silenciar | 320px · 6px · `--shadow` · `--bg-3` | — |
| 31 | Conexão (pílula do tetherd) | `index.html` `#conn-wrap` | `.popover` | lista dl; sem ✕ | sai o mouse (ou fixada) | — | `nowrap` · 8px · `--shadow` · `--bg-2` | — |
| 32 | Popover de canais da barra | `extensions/channels/renderer/status.ts` | `.ch-pop` (dentro de `.popover` da barra) | `h5.ch-pop-head`; sem ✕ | fora, Esc | grupos de canais | padding 6px 0 | `.popover` |
| 33 | Popover de frentes | `extensions/efforts/renderer/*` | `.ef-pop` | nenhum | fora, Esc | — | 260px, max 320px · 9px · `--shadow` · `--bg-2` | — |
| 34 | Menus de contexto e do app (≡) | `app/renderer/app-menu.ts`, `menu-*.ts` · `main.ts` | `#ctx-menu`, `#app-menu` | itens `li.hd` de 11px como títulos de grupo; sem ✕ | Esc, fora, escolher | submenus (`menu-submenus.ts`), grupos | min 220px (≡ 300px) · 6px · `--shadow` · `--bg-3` | — |
| 35 | Pílula do modo construtor | `app/renderer/builder-pill.ts` | `.builder-pill` | texto + botão de sair | botão | — | topo-direita da faixa · 10px · `--shadow` · `--bg-2` | — |
| 36 | Dica da segunda tecla do acorde | `app/renderer/chord-pill.ts` | `.chord-pill` | chip da 1ª tecla, texto, "Esc cancela" | Esc, 2ª tecla (some sozinha) | lista do que pode vir | `min-width 300px`, rodapé central, z 95 · 10px · `--shadow` · `--bg-3` | — |
| 37 | Gravar/restaurar atalho | `extensions/keybindings-screen/panel.ts` | `div.rec` dentro da guia de atalhos | `h3` com ícone | "Cancelar Esc", Esc | — | dentro da guia | — |

Total: 37 popups (os de popover de barra e menus contam um por componente, não por instância).

## Jeitos (molduras)

| Jeito | Quem | O que o define |
|---|---|---|
| A. `dialog.ask` (modal nativo centrado) | 8, 9, 10, 11, 12, 13 | 540px, 10px, `--shadow`, `--bg-2`, `--backdrop`, cabeçalho com badge + `h2` de 16px. É o mais usado, mas o ✕ só existe em 8, 9 e 10, e cada um com botão próprio (`mv-x`, `pd-x`, `emb-ib`). |
| B. `dialog.form` | 5, 6, 7 | Quase o mesmo que A (560px, padding 18/22), com seu próprio CSS e dois ✕ de classes diferentes (`.ib` em 5; `cancel` em 6 e 7). |
| C. Caixa de busca no topo | 1, 2 | `dialog` fixo a 48px do topo, backdrop transparente, sem cabeçalho de título, campo com chip `Esc`. Duas cópias do mesmo CSS (`styles.css`, `picker.css`) que só diferem na largura (600 / 520). |
| D. Cartão sobre a mesa | 3, 4 | Não é `dialog`: camada dentro do dock, 12px e `--drawer-shadow` (a única sombra de três camadas), cabeçalho de 26px (gaveta) ou cartão grande com cabeçalho de metadados (quickview). |
| E. `dialog.rg-cr` | 14, 15 | `dialog` com 12px, fonte 12.5px, backdrop `.32`, cabeçalho de passos. Moldura e fonte próprias da regência. |
| F. Cartão do canto | 16 | Fixo no canto, 8px, faixa de cor, ✕ como caractere. |
| G. Caixas dentro do painel (canais) | 17, 18, 19, 20, 21 | `position:absolute` no painel; `--bg-3`, 10px (menção: 8px, `--bg-2`), sombras diferentes entre si, sem cabeçalho padrão, quase nenhum ✕. |
| H. Véu dentro do painel | 25, 26, 27, 22 | Véu de 55% sobre o painel e caixa 10px (12px no remoto); botão Cancelar, sem ✕ (o visualizador 22 tem). |
| I. Popovers ancorados | 28, 29, 30, 31, 32, 33 | Caem de um ícone da barra; raio 6, 8 ou 9px, fundo `--bg-2` ou `--bg-3`, nenhum cabeçalho com ✕. |
| J. Menus | 34 | 6px, `--bg-3`, `li.hd` como título. |
| K. Barras/pílulas soltas | 23, 24, 35, 36, 37 | Cada uma com seu tamanho; só 23 tem ✕. |

Onze jeitos de moldura para 37 popups.

## Diferenças que aparecem no retrato

- **Raio:** 6, 8, 9, 10 e 12px convivem; 10px é o mais comum, e 12px aparece nos cartões sobre a mesa, na regência e nos dispositivos remotos.
- **Sombra:** `--shadow` (maioria), `--drawer-shadow` (3, 4) e três sombras fixas em px que não seguem o tema (17: `.35`, 21: `.25`, 24: `.35`).
- **Fundo da caixa:** `--bg-2` (diálogos, buscas, cartões), `--bg-3` (caixas do canal, menus, sino, cartão do canto) e `--bg` (24); a diferença não segue uma regra visível (diálogo = 2, caixa do canal = 3).
- **Fundo atrás:** `--backdrop` (A, B), transparente (C), `rgba(0,0,0,.32)` (E), véu de 55% (H), scrim 55% preto (22), nada (D, I).
- **Cabeçalho:** com badge + `h2` de 16px (A, B), com `h2` de 14px (25), `h4` de 13.5px (27), `h4` caixa-alta de 10.5px (18), pílula e chip (3), metadados (4), sem cabeçalho (C, G, I, J).
- **Botão ✕:** `.ib` (1, 2, 3, 5), classe `cancel` com ícone (6, 7), `mv-x`, `pd-x`, `emb-ib`, `rg-cr-x`, `nf-close` (um por tela), caractere `×` (16), `glyph('x')` (22). Não existe um componente único; 15 das 37 telas têm ✕ visível (1 a 10, 14, 15, 16, 22, 23); só 1, 2, 3 e 5 usam `.ib`, as outras têm classe própria.
- **Sem ✕ e só com botão de texto ou Esc:** 11, 12, 13, 17, 25, 27, mais todos os popovers e menus (fecham por fora/Esc, o que é o costume deles).
- **Atalho no cabeçalho:** chip de tecla visível em 1, 2, 3 (a tecla própria, ex. F3) e como `kbd` dentro de botões de cancelar (11, 12, 8, 5); em 17 e 36 o "Esc cancela" é só texto.
- **Esc:** em 2 e 14 volta um passo antes de fechar; em 3 e 4 não fecha com o foco no terminal (o Esc é do agente); nos demais fecha.
- **Tamanho:** 340 a 600px nas caixas pequenas, 440 a 540 nos diálogos de formulário, 960 a 1080 nos grandes (8, 9); a gaveta e o quickview têm tamanho relativo à janela.
- **Fonte:** 13px no app, 12.5px na regência, 12px nas caixas do canal, e o diálogo de pausa escala de 13 a 20px por faixa.
