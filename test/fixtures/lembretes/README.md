# Lembretes

Visão: anotar lembretes curtos numa prancheta, apagar os feitos e achá-los de novo depois de reiniciar.

## O que há

- Prancheta "Lembrete" (ícone na barra da direita, escopo da janela toda).
- Comando "Novo lembrete" (grupo Lembrete): abre a prancheta com o cursor no campo.
- Cada linha tem "Apagar" fixado, o menu "⋯" e o botão direito; apagar oferece "Desfazer".

## Decisões

- A lista mora em `api.state` (metade do app, `main.js`), o caminho para JSON que não é configuração. A janela pede as mudanças por `ui.ipc()`.
- Reaproveitado do app: `ui.kit.actionBar`, `ui.kit.icon`, `ui.menus.context`, `ui.toast`.
- De fora: datas, alarmes, edição, ordenação e atalho de fábrica (o pedido é só anotar e apagar).
- Não conferido: se outra extensão do tether da pessoa (como a de notas) já cobre isso.
- Apagar não pede confirmação porque há "Desfazer".

## Conferir

`node --check` em cada `.js`; em `lib/`, `node --test reminders.test.mjs`.

## Instalar

1. ≡ › Extensões › "Instalar de uma pasta…" e escolha esta pasta.
2. Leia o cartão e clique em "Instalar".
3. "Reiniciar o app".

Não há isolamento: uma extensão pode fazer no computador tudo o que você pode.
