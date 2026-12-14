# Prévia de interface do tether for agents

Prévia de interface do tether for agents, aprovada pelo PO em 21/11/2026.

## Arquivos

- `for-agents-estrutura.html`: a estrutura em wireframe, com a tabela problema → onde se resolve, que mostra qual problema cada parte da interface resolve e em que lugar ela fica.
- `for-agents-preview.html`: o visual em claro e escuro (botão no canto da página), com a cápsula, as abas, os menus, o diálogo de dar e o inventário.
- `prints/`: capturas das duas versões do visual (`*-light.png` e `*-dark.png`), numeradas na ordem de apresentação.

## Notas da construção

A construção mudou três pontos em relação à prévia:

- A faixa de cor do dono vai de 170 a 330 (a prévia usava 175 a 345), para que a cor de um agente não mude entre versões.
- O texto diz "Dono" sem flexão de gênero.
- A linha "quem comanda" fica na barra de status do painel de terminal.

## O Direto no daemon

`extensions/for-agents/daemon/direct.ts` serve o Direto de cada agente ao app da pessoa (só cliente `app`; os outros recebem `app-only`): pedidos `direct.read {slot, cursor?, limit?}` → `{events, cursor, degraded}`, `direct.card {slot}` → o `detect` do condutor, `direct.send {slot, text}` → `{ok, proven}` ou `{ok:false, reason}` (`with-user` quando a pessoa digita na guia, `busy`, `unsent`), `direct.answer {slot, choice}` (`no-request` sem pedido na tela), `direct.open`/`direct.close {slot}`; eventos `direct.events {slot, events}`, `direct.card {slot, card}` e `direct.reset {slot, degraded}` (outra sessão: ler a página de novo). Um vigia de arquivo por Direto aberto, contado por leitor e conexão, só com o slot vivo; abrir primeiro e depois ler a página (os ids repetidos dizem o que já veio).
