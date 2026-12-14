# Inventário: o X visível das telas sobrepostas

Regra: toda tela por cima da mesa (diálogo, cartão, caixa) mostra um botão fechar visível ao lado do chip do atalho. O chip `Esc` sozinho não é um jeito de sair que a pessoa ache. O botão que o app já tem é o `.ib` com o ícone `x` e o título "Fechar (Esc)" (o mesmo de `btn-new-close`, `mv-x`, `pd-x`, `qv-close`).

Levantamento em `app/renderer` e `extensions/*` (todo `<dialog>`, cartão e caixa que cobre a mesa). Telas de sistema que abrem como guia (configurações, atalhos, desempenho, ações rápidas) não são sobrepostas: fecham pela aba.

| Tela | Arquivo | X | Atalho |
|---|---|---|---|
| Paleta de comandos e "Ir para…" (quick-open) | `app/renderer/index.html` (`#palette-close`), `palette.ts` | sim (era só o chip; `.pal-x` agora) | Esc, Ctrl+P, Ctrl+Shift+P |
| Gaveta aberta por tecla própria (a moldura com o chip "F3" da captura do Guga) | `app/renderer/desk-set.ts` (`.popup-head`, `.popup-key`, `.popup-x`) | sim (mesma moldura da linha acima: a tecla própria da gaveta só troca o texto do chip) | a tecla escolhida em "editar atalho" (ex. F3) |
| Gavetas e mesas de sistema (popup com o chip da tecla, ex.: F3) | `app/renderer/desk-set.ts` (`.popup-x`), `main.ts` (`popupCloseIcon`) | sim (era só o chip e o "‹ voltar"; o ✕ fica ao lado do chip e fecha pelo mesmo caminho do voltar) | a tecla do chip (F1…F4, Ctrl+`), Esc |
| Seletor da porta (juntar ao canal, dar a guia…) | `app/renderer/door/picker.ts` (`.pk-x`) | sim (era só o chip; fecha o cartão todo, como a margem) | Esc volta um passo e, no fim, fecha |
| Cartão do quickview / Espiar (grande e acoplado) | `app/renderer/peek.ts` (`peek-close`, `qv-close`) | sim | Esc (no terminal, o Esc é do agente), Ctrl+` |
| Novo painel | `app/renderer/index.html` (`btn-new-close`) | sim | Esc |
| Perfis de lançamento | `app/renderer/index.html` (`btn-profiles-close`) | sim | Esc |
| Tema do tether | `app/renderer/index.html` (`btn-term-theme-close`) | sim | Esc |
| Mover… | `app/renderer/move-dialog.ts` (`mv-x`) | sim | Esc |
| Pausa das sessões | `app/renderer/sessions-dialog.ts` (`pd-x`) | sim | Esc |
| Emblemas | `app/renderer/tab-emblems.ts` (`data-x`) | sim | Esc |
| Diálogo genérico (`dialog.ts`: perguntas e confirmações) | `app/renderer/dialog.ts` | sim (botão de texto de cancelar com o chip, no rodapé; o diálogo que só informa tem o botão da escolha) | Esc |
| Cartão de pergunta do agente | `app/renderer/ask-card.ts` (`ask-close`) | sim | Esc |
| Criar na regência | `extensions/regency/renderer/create-view.ts` (`rg-cr-x`) | sim | Esc volta um passo |
| Novo processo na regência | `extensions/regency/renderer/new-process-view.ts` (`rg-cr-x`) | sim | Esc |
| Senha da sincronização | `extensions/sync/passphrase-form.ts` | sim (botão de texto "Cancelar") | Esc |
| Ponte do navegador (conectar a extensão) | `extensions/web-bridge/renderer.ts` | sim (botão de texto "Fechar" com o chip) | Esc |
| Diálogo JavaScript da página (faixa da guia) | `extensions/browser/renderer.ts` | sim (botões OK e Cancelar da faixa) | Enter responde OK, Esc cancela |
| Nova enquete (canais) | `extensions/channels/renderer/poll-form.ts` | sim (botão "Cancelar" no rodapé; o "Esc cancela" do cabeçalho é só dica) | Esc |
| Visualizador de imagem (canais) | `extensions/channels/renderer/viewer.ts` (`closeBtn`) | sim | Esc |
| Busca na nota | `app/renderer/note-find.ts` (`nf-close`) | sim | Esc, F3 e Shift+F3 andam pelos resultados |
| Atalhos: gravar e restaurar | `extensions/keybindings-screen/panel.ts` | sim (botões "Cancelar" com o chip) | Esc |

Fora da lista de propósito: a dica da segunda tecla do acorde (`chord-pill.ts`, "Esc cancela") não é tela, é uma pílula que some sozinha; os menus de contexto e o `quick-menu.ts` são popovers que fecham ao clicar fora.

Prova: `test/e2e/app.close-buttons.test.ts` abre a paleta (Ctrl+P e Ctrl+Shift+P), a gaveta (popup do chip da tecla) e o cartão do quickview e fecha cada um pelo X; `test/e2e/app.door-picker.test.ts` fecha o seletor pelo `.pk-x`.
