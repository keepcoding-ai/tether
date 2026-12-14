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

`extensions/for-agents/daemon/direct.ts` serve o Direto de cada agente à pessoa (cliente `app`, e o portal remoto, cliente `remote`, para um aparelho com os escopos `direct`/`direct:write`; os outros recebem `app-only`): pedidos `direct.read {slot, cursor?, limit?}` → `{events, cursor, degraded}`, `direct.card {slot}` → o `detect` do condutor, `direct.send {slot, text}` → `{ok, proven}` ou `{ok:false, reason}` (`with-user` quando a pessoa digita na guia, `busy`, `unsent`), `direct.answer {slot, choice}` (`no-request` sem pedido na tela), `direct.open`/`direct.close {slot}`; eventos `direct.events {slot, events}`, `direct.card {slot, card}` e `direct.reset {slot, degraded}` (outra sessão: ler a página de novo). Um vigia de arquivo por Direto aberto, contado por leitor e conexão, só com o slot vivo; abrir primeiro e depois ler a página (os ids repetidos dizem o que já veio). De longe, o portal guarda um `direct.open` por (aparelho, slot) na sua única conexão e manda o `direct.close` correspondente quando o aparelho fecha, termina a última sessão, tranca, perde o escopo ou é revogado (`src/remoted/direct.ts`); os eventos vão só aos aparelhos que abriram aquele slot.

### O que cada evento diz e que motor tem conversa

Cada evento é `{id, kind, text, at?, detail?, turn?}`. `turn` marca a fronteira da vez do agente quando o transcript a diz: `start` no evento que chegou a um agente parado e o pôs para trabalhar (o que a pessoa mandou, uma mensagem de canal, um aviso de tarefa), `end` no que encerra a vez (a resposta final, uma interrupção). O evento mais novo com `turn` diz se a conversa repousa ou se o agente trabalha; o estado ao vivo continua sendo o do cartão. Um evento de `direct.events` cujo `id` já foi enviado substitui o anterior: é a mensagem do agente que o motor gravou em pedaços e que cresceu. O que a pessoa anexou vira uma marca no texto (`[imagem]`, `[2 anexos]`); um agente chamado é uma linha de atividade, sem o log de dentro; o `detail` de uma atividade vem cortado em 4000 caracteres e o texto do agente vem inteiro.

| Motor | Conversa em disco | Direto |
|---|---|---|
| claude, openclaude | jsonl do Claude Code em `<config>/projects/` | leitor `claude` |
| codex | rollout jsonl em `<CODEX_HOME>/sessions/` | leitor `codex` |
| soul (no próprio processo) | `<raiz do agente>/.soul/profiles/<perfil>/sessions/<id>/session.jsonl`, no formato do Claude Code | leitor `claude` |
| soul por `-H`, hands | no servidor; na máquina só o histórico do que a pessoa digitou | `degraded` |
| opencode, hermes | banco SQLite (`opencode.db`, `state.db`) | `degraded` |
| codewhale | um JSON por sessão, regravado inteiro | `degraded` |
| omp | jsonl por pasta em `~/.omp/agent/sessions/`, mas o painel não tem binding (o motor não relata a sessão) | `degraded` |

No PC, a face do Direto (`extensions/for-agents/renderer/direct.ts`, `direct-face.ts`, dados em `direct-model.ts`) entra no lugar do terminal do agente pelo ícone do cabeçalho da guia ("Abrir o Direto" ↔ "Voltar ao terminal"), pela linha do menu da guia ou pelo comando `for-agents.direct`, nas guias cujo motor declara `contributes.remote` com `use: 'direct'`; o app a monta só enquanto está à vista (`panes.registerFace`/`setFace`), e ela abre o Direto ao aparecer e fecha ao sair. A lista guarda no DOM no máximo 150 eventos (janela que desliza; a página anterior vem pelo cursor), e um evento que volta com o mesmo `id` substitui o anterior no lugar.
