# Onde mora cada peça do núcleo

O que cada peça é e a API dela estão em [core.md](../../../../extensions/skills/library/tether-dev/references/core.md), a mesma lista que chega a quem tem só o tether instalado. Aqui está o resto, seção por seção com os mesmos números: os arquivos, os testes que guardam a regra e o que só o repositório usa.

A regra de entrada é a mesma: só o que existe com zero extensões ligadas. O teste `test/unit/arch.inventory-core.test.ts` falha se uma seção numerada daqui ou de lá citar uma extensão.

## 0. O próprio modelo de extensão

- **No repositório:** a pasta `extensions/<id>/` com `manifest.ts` e até três entradas (`renderer.ts`, `main.ts`, `daemon.ts`), com descoberta estática por índices commitados: registre em `extensions/index.renderer.ts` / `extensions/index.main.ts` / `extensions/index.daemon.ts` e no catálogo `extensions/index.manifests.ts` (o teste `test/unit/ext.index.test.ts` barra o esquecido). Canais entre a janela e o main: `ext:<id>:<canal>`, `app/shared/ext-ipc.ts`.
- **Só das extensões do tether:** migrar valor antigo (`contributes.migrations`, `MigrationContribution`), `devOnly` e `daemonWhen`.
- **Onde mora:** `extensions/types.ts` (o manifesto), as três portas em `app/renderer/ext-api.ts`, `app/main/ext-api.ts` e `src/daemon/ext-api.ts` (que estende `DoorApi`, de `src/daemon/door/types.ts`), `extensions/index.*.ts`, `app/main/ext-host.ts`, `app/shared/ext-activation.ts`, `app/shared/ext-migrations.ts`.
- **Tela de extensões:** `app/shared/extensions-screen.ts`, `app/renderer/extensions-panel.ts`.
- **Extensão de fora:** `src/core/installed-extensions.ts`, `src/core/extension-install.ts`, `app/main/extension-install.ts`, `app/main/external-boot.ts`, `app/shared/ext-manifest.ts`. Os tipos que ela recebe são gerados por `npm run ext-api:types` (`scripts/ext-api-types.mjs`).

## 1. Comandos e paleta de comandos

- **Onde mora:** `app/renderer/commands.ts`, `app/renderer/app-commands.ts`, `app/renderer/palette.ts`, `app/renderer/palette-rules.ts`, `app/shared/palette.ts`. As chaves de `when`: `app/shared/vscode-contextkey.ts`.

## 2. Atalhos de teclado (área de atalhos)

- **Onde mora:** `app/renderer/shortcuts.ts`, `app/renderer/keybindings-rules.ts`, `app/renderer/chord-dispatch.ts`, `app/shared/keybindings.ts`.
- **Doc:** `docs/keybindings-preview.html`.

## 3. Configuração (área de configuração)

- **Onde mora:** `app/shared/vscode-configuration-registry.ts`, `app/shared/core-settings.ts`, `app/shared/settings-schema.ts`, `app/shared/settings-file.ts`, `app/main/settings-store.ts`. O interruptor numa linha de menu: `app/renderer/menu-control.ts`.

## 4. Menus e barras: menu ⋯, alfinete e estrela

- **Onde mora:** `app/renderer/tab-strip.ts` (o "+", "+N" e "⋯" de cada quadro), `app/renderer/action-bar.ts`, `app/renderer/pin-button.ts`, `app/renderer/pin-menu.ts`, `app/renderer/menu-tree.ts`, `app/renderer/menu-state.ts`, `app/renderer/menu-row-ids.ts`, `app/renderer/menu-submenus.ts`, `app/renderer/tab-menu-groups.ts`, `app/renderer/link-menu-star.ts`, `app/renderer/toolbar-overflow.ts`, `app/shared/actions/` (esquema das marcas, preset, colapso da barra), `app/renderer/menu-control.ts` (linhas com controle). O editor "Ações rápidas…" é extensão.
- **Doc:** [barras-e-menus.md](./barras-e-menus.md).

## 5. Aviso à pessoa: toast, notificação do sistema, sino, bandeja

- **Onde mora:** `app/renderer/toast.ts`, `app/renderer/ask-card.ts` (cartão e carrossel, estilo em `ask-card.css`), `app/renderer/ask-agents.ts` (itens dos agentes no cartão), `app/shared/ask-rules.ts` (ordem, relógio e desfechos do carrossel), `src/daemon/ask.ts` (verbos `person_notify` do agente), `app/shared/os-notify.ts`, `app/renderer/bell.ts`, `app/main/tray-notices.ts`, `app/main/tray.ts`.

## 6. Perguntar à pessoa

- **Regras puras do seletor:** `app/renderer/door/picker-rules.ts` (`filterByTags`, `rowWindow`, `scrollToShow`, `pagerNext`/`pagerSettle`, `isRowMenuKey`, `leavingRows`).
- **Onde mora:** `app/shared/dialog.ts`, `app/renderer/dialog.ts`, `app/renderer/situations.ts`, `app/renderer/dialog-window.ts`; o seletor em `app/renderer/door/picker.ts`, `picker-rules.ts` e `picker.css`.
- **Onde mora (pergunta de agente):** `src/daemon/ask.ts` (`AskQueue`: o pedido pendente com resposta, e os verbos `person_notify` e `person_ask`, registrados sob `core` na porta do próprio tetherd, em `src/daemon/door/host.ts`, para todo agente), `app/renderer/ask-card.ts`, `app/renderer/ask-agents.ts`, `app/shared/ask-rules.ts` (eventos `ask:items` e `ask:answer`).
- **Onde mora (pedido da guia):** `app/renderer/pane-requests.ts` (cartão, canto e contagem), `app/renderer/pane-request-rules.ts` (ordem, carrossel, à vista ou no canto), `app/renderer/pane-shell.ts` (`dock`), estilo em `app/renderer/styles.css` (`.pane-request`).

## 7. Guia (aba, tipo de guia)

- **Onde mora:** `app/renderer/pane-registry.ts`, `app/renderer/pane-tab.ts`, `app/renderer/pane-tab-rules.ts`, `app/renderer/core-pane-layouts.ts`, `app/renderer/chooser.ts`, `app/renderer/session-search.ts` e `app/renderer/session-search-rules.ts` (a busca do alto), `app/renderer/disabled-pane.ts` (o lugar guardado de um tipo cuja extensão está desligada).
- **Doc:** [guia.md](./guia.md). O teste `arch.pane-tab` barra o resto.

## 8. Quadro

- **Onde mora:** `app/renderer/desk.ts`, `app/renderer/tab-strip.ts`, `app/renderer/panel-frames.ts`, `app/renderer/frame-drop-rules.ts`.

## 9. Mesa

- **Onde mora:** `app/renderer/desks.ts`, `app/renderer/desk-set.ts`, `app/renderer/layout.ts`, `app/renderer/system-desk-rules.ts`, `app/renderer/drawer.ts`, `app/renderer/hibernate-rules.ts`, `src/daemon/door/desks.ts`.

## 10. Pranchetas (pads das barras laterais)

- **Onde mora:** `app/renderer/sidebars.ts`, `app/renderer/sidebar-rules.ts`, `app/renderer/pad-dock.ts`, `app/renderer/frames-pad.ts`, `app/renderer/resource-pad.ts` (pranchetas de recurso; o contrato de prazos em `app/shared/resource-lease.ts` e a retenção dos fechados em `app/shared/resource-life.ts`).
- **Doc:** [prancheta.md](./prancheta.md).

## 11. Espiar (⤢) e prévias

- **Doc:** `docs/inventory/peek.md`, também um exemplo de linha do cabeçalho que vem do menu.
- **Espiar:** `app/renderer/peek.ts`, `app/renderer/peek-rules.ts`, `app/renderer/peek-header-rules.ts`, `app/renderer/pane-loan-rules.ts`.
- **Prévias:** `app/renderer/preview-panel.ts`, `app/renderer/preview-pane.ts`, `app/renderer/html-preview-panel.ts`, `app/renderer/image-preview-panel.ts`, `app/main/html-preview-main.ts`, `app/shared/preview.ts`, `app/renderer/link-preview-rules.ts`.

## 12. Links (`tether://` e links no texto)

- **Onde mora:** `app/shared/tether-url.ts`, `app/shared/links.ts`, `app/renderer/link-open.ts`, `app/renderer/link-kinds.ts`, `app/renderer/link-menu.ts`, `app/renderer/linkify-dom.ts`, `app/renderer/terminal-links.ts`, `app/main/protocol-association.ts`.

## 13. Verbos para agentes (VerbContribution) e a porta MCP

- **Onde mora:** `src/daemon/door/types.ts`, `src/daemon/door/verbs.ts`, `src/daemon/door/mcp.ts`, `src/daemon/mcp-http.ts`, `src/daemon/door/delivery.ts`, `src/cli/verb.ts`.

## 14. Agentes e skills entregues a eles

- **Agentes:** o núcleo tem o registro (`src/agents/registry.ts`) e o terminal de shell; cada motor de IA é uma extensão do repositório que contribui um `AgentContribution` (`daemon.agents.register`) e o desenho na janela (`ui.agents.register(ui: AgentUi)`).
- **Kit de CLI de agente** (`src/agents/cli-kit/`, importe de `index.ts`): para um motor novo ser quase só dados. API: `defineCliAgent`; `resolveCliCommand` (PATH, shim npm vira `node <script>`, Scoop, binário, PATH do git bash); MCP (`mcpConfigFlag`, `mcpOverrides`, `mcpSlotConfig`: arquivo do slot por flag ou variável, ou pasta do slot por variável com `deliver: { envDir, file }`); skills (`pluginDirSkills`, `sharedFolderSkills`, `skillsDirSkills`, `promptSkills`); fim de turno e digitação (`turnByScreen`, `turnByReport`, `cliTyping`). O doctor (`cliDoctor`) vem de `cli-kit/doctor.ts`, à parte, porque roda `--version` síncrono. Cada motor guarda o código próprio e o seu doc na extensão dele.
- **Fábrica do Claude Code e dos forks dele:** `src/agents/claude-like.ts` (`claudeLikeAdapter(spec)`: plano com `--settings` dos hooks, retomada por `--resume`/`--session-id`, transcript e título em `<config>/projects`) e `src/agents/claude-like-agent.ts` (`claudeLikeAgent`: perfis `<nome>` e `<nome>-dev`, args reservados, `TETHER_<NOME>_ARGS`, MCP por `--mcp-config`, canais de desenvolvimento com o diálogo de início). Um fork muda só os dados do `ClaudeLikeSpec`: executável, pasta de config e a variável dela, pasta do projeto (o status line encadeia o do usuário dali) e as variáveis `CLAUDE*` que sobrevivem à limpeza; quando o fork roda como `node <script>` no Windows, `channels: 'after-prefix'` põe skills e o canal da porta depois do script. O hook e o status line são os mesmos scripts; o hook grava no evento o agente de `TETHER_AGENT`. O condutor `claudeLikeConductor` usa a leitura de tela e a calibração da TUI do Claude Code.
- **Direto (transcript como conversa):** `src/agents/direct-log.ts` (`readDirectLog(file, engine, { cursor, limit })` → `{ events, cursor, degraded }`): lê o transcript de um agente de trás para frente em pedaços e devolve eventos normalizados (`me`, `agent`, `activity`, `ask`) com `id` estável, `at` e `detail`; a página mais nova vem primeiro e o cursor é o byte onde ela começou. Os leitores por formato moram ao lado (`direct-log-claude.ts` para o jsonl do Claude Code, `direct-log-codex.ts` para o rollout do Codex; tipos e ajudantes em `direct-log-parse.ts`); motor sem leitor responde `degraded`. Puro: sem daemon, sem vigia de arquivo. Onde o transcript de uma sessão está, e em que formato, é o adaptador do motor quem diz (`AgentAdapter.transcript(binding, opts)` → `{ file, format }`: todo motor tipo Claude responde `claude`, o Codex `codex`); `readDirectTail(file, engine, offset)` lê só o que foi acrescentado desde um byte (linhas inteiras), para quem acompanha o arquivo. Formatos cobertos: `claude` (o jsonl do Claude Code e de todo motor tipo Claude; também o soul que roda no próprio processo, cujo `session.jsonl` fica em `<raiz do agente>/.soul/profiles/<perfil>/sessions/<id>/` e é achado por `findSoulTranscript` em `src/agents/soul.ts`) e `codex`. Fica sem leitor (`degraded`) o motor cuja conversa mora num servidor (o soul por `-H` responde o formato `soul-server`, sem arquivo), num banco SQLite ou num JSON regravado inteiro, e o motor que não conta ao tether o id da sessão do painel. O evento leva ainda `turn` opcional (`start` no que põe o agente parado para trabalhar, `end` na resposta final ou na interrupção), e a mensagem do agente gravada em várias linhas vira um evento só, com o id do primeiro pedaço: a página volta um pouco para não cortá-la, e o tail a reenvia com o mesmo id e o texto até ali (`carry`). O `detail` de uma atividade é cortado em `DETAIL_MAX`.
- **Skills:** o mecanismo (`TetherSkill`, `AgentSkills`) mora em `src/agents/skills.ts`.

## 15. CLI `tether`

- **Onde mora:** `bin/tether.mjs`, `src/cli/main.ts`, `src/cli/*.ts` (alguns só falam com uma extensão: são clientes dela).
- **Só das extensões do tether:** checagem própria no `tether doctor`, `daemon.doctor.register(check)`; log próprio no `tether trace`, `daemon.traces.register(source)`.

## 16. Processos de fundo

- **Onde mora:** `src/procd/` (o hospedeiro dos PTYs), `app/renderer/procs-store.ts`, `app/renderer/proc-recipes.ts`, `src/cli/proc.ts`.

## 17. Emblema

- **Onde mora:** `app/renderer/emblem-rules.ts`, `app/renderer/tab-emblems.ts`, `app/renderer/emblem-icons.ts`, `app/renderer/tab-marks.ts`.
- **Doc:** `docs/tab-emblems-preview.html`.

## 18. Atenção e selos

- **Onde mora:** `app/renderer/seal-rules.ts`, `app/renderer/tab-marks.ts`, `app/renderer/desk-mark.ts`, `src/daemon/door/attention-route.ts`, `app/shared/pane-state.ts`.

## 19. Ícones de status da barra de cima

- **Onde mora:** `app/renderer/status-bar.ts`, `app/renderer/status-rules.ts`.

## 20. Ronda, hibernar e suspender

- **Ronda:** `app/renderer/ronda-rules.ts`, `src/cli/ronda.ts`.
- **Suspender:** `app/renderer/suspend.ts`, `app/shared/suspend-settings.ts`, `src/daemon/door/suspend.ts`.
- **Pôr para dormir sem o app:** `src/daemon/door/slots.ts`, `src/daemon/server.ts` (`stopById`).

## 21. Sessões fechadas e reabrir

- **Onde mora:** `app/renderer/sessions-rules.ts`, `app/renderer/closed-sessions-rules.ts`, `app/renderer/sessions-dialog.ts`, `app/renderer/session-search.ts`.

## 22. Pastas de projeto, perfis e hábitos

- **Pastas de projeto:** `app/renderer/workspace.ts`.
- **Perfis de lançamento:** `app/renderer/profiles.ts`, `app/renderer/profile-options.ts`.
- **Hábitos:** `src/daemon/door/habits.ts`.

## 23. Dados por objeto e superfícies nativas

- **Dados por objeto:** `src/daemon/door/objects.ts`, `app/main/door-objects.ts`.
- **Superfícies nativas:** `app/main/surfaces.ts`, `app/renderer/surface-host.ts`.

## 24. Tema, ícones e marca

- **Tema:** `app/shared/theme.ts`, `app/renderer/terminal-theme.ts`, `app/renderer/tokens.css`.
- **Peças da interface:** `app/renderer/ext-kit.ts`.
- **Ícones:** `app/renderer/icons.ts`.
- **Marca:** `app/shared/brand.ts`.

## 25. Outras portas pequenas

- **Contexto dos agentes:** `src/daemon/context-service.ts`.

## 26. Uso remoto

- **O catálogo:** tipo de guia novo não compila sem `remote` (`PaneLayout.remote` é o mesmo campo nos tipos do núcleo). Um motor de agente de terminal declara uma entrada `direct` em `contributes.remote`, um tipo de sala declara `chat`. `remoteCatalog(manifests)` é função pura, importável nos três processos, e devolve `{ extension, kind: 'paneType' | 'feature', id, use, title?, icon? }` (no tipo de guia, `title`/`icon` vêm de `remoteTitle`/`remoteIcon`) em ordem estável (extensão, tipos de guia antes dos recursos, id). A feature nova aparece no app só pela declaração, sem tabela de nomes no aparelho.
- **Onde mora:** `extensions/types.ts` (`RemoteUse`, `RemoteFeatureContribution`), `app/renderer/core-pane-layouts.ts` (os tipos do núcleo), `app/shared/remote-catalog.ts`. O teste `test/unit/arch.remote-use.test.ts` barra tipo de guia sem `remote` válido (também em manifesto montado em tempo de execução), tipo `item` ou `chat` sem `remoteTitle` ou sem `remoteIcon` válido e motor de agente (o daemon chama `api.agents.register`) sem entrada `direct`.
- **O daemon serve o catálogo:** o tetherd calcula `remoteCatalog` dos manifestos das extensões que a pessoa tem ligadas (`TetherDaemon.extensions.remoteCatalog()`, fixo desde a ativação) e o aparelho pareado lê pelo protocolo remoto, na família de escopo `chats`: `chats.catalog` (as entradas que não são `pc-only`), `chats.list` (os Diretos, sessões vivas de motor `direct`, com nome, motor, mesa e estado `busy`/`idle`/`asks`; e as salas, canais e broadcasts com não lidas, só para quem também tem `channels`) e o aviso fino `chats.changed`. Nada disso lê a árvore da Regência.
- **O Direto de longe:** duas famílias de escopo próprias, nunca embutidas em `regency:read` nem em `chats`: `direct` (`direct.open`, `direct.close`, `direct.read`, `direct.card` e os eventos `direct.events`, `direct.card`, `direct.reset`, entregues só aos aparelhos que abriram aquele slot) e `direct:write` (`direct.send`, `direct.answer`; as recusas da extensão, `with-user`, `busy`, `no-request`, voltam como o resultado). O portal chama os pedidos `direct.*` da extensão dos agentes pelos pares de `src/remoted/reach.ts` e guarda um leitor por (aparelho, slot) no tetherd (`src/remoted/direct.ts`), solto quando o aparelho fecha, termina a última sessão, tranca, perde o escopo ou é revogado. Migração `direct`: quem tinha `peek:terminal:read` ganha `direct`, quem tinha `peek:terminal:write` ganha `direct:write`.
- **Issues, quadros e frentes de longe:** duas famílias de escopo, `items` (leitura: `issues.list`, `issues.read`, `issues.activity`, `boards.list`, `boards.read`, `boards.issues`, `boards.more`, `efforts.list`, `efforts.read`, `efforts.activity`, e o aviso fino `items.changed` `{kind, id}`, no máximo um por item a cada 250 ms) e `items:write` (os atos da pessoa: `issues.set` com título, descrição e tags, `issues.resolve`, `issues.approve`, `issues.return`, `issues.close`, `issues.reopen`, `boards.act`, que move o cartão do quadro, e `efforts.answer`), na faixa 0x08. De longe o daemon dos quadros só aceita `act` com `do` em close, reopen, answer, approve, return e tags. Cada linha chama um pedido das extensões pelos pares de `src/remoted/reach.ts`; os argumentos são refeitos campo a campo (`src/remote/items.ts`) e as respostas projetadas campo a campo, com a casa da pessoa trocada por `~`. Criar, apagar, anexos e todo pedido que leva ou devolve caminho da máquina ficam sem linha. O aviso vem dos eventos que as extensões já mandam ao app (`issues/issue`, `boards/board`, `efforts/effort`). Migração `items`: quem tinha `regency:read` ganha `items`, quem tinha `manage:agents` ganha `items:write`.
- **Notas e prévias abertas de longe:** nas mesmas famílias, `notes.list` e `notes.read` em `items` e `notes.write` em `items:write` (0x0830 a 0x0832). O app manda no mapa de mesas (`desk-map`) o título de cada guia e, nas guias `note`, `md-preview`, `html-preview` e `image-preview`, o arquivo que ela mostra (`fileOf` do tipo de guia); o caminho fica no tetherd e nenhuma resposta a um aparelho o leva. A metade daemon da extensão das notas lista essas guias (id, tipo, título, mesa), lê pelo id da guia o texto, ou os bytes de uma imagem em base64url, com teto de 160 KiB (`NOTE_FILE_MAX`, para caber em base64 no corpo de 224 KiB; acima, `too-large`) e o `base` (SHA-256 dos bytes), e grava uma nota (só `note`; prévia é `read-only`) só se o arquivo ainda é o do `base` (`conflict` sem gravar), por arquivo temporário e rename. Só arquivos abertos numa guia são alcançáveis. Uma nota gravada de longe ou salva no app (pedido `saved` do app) vira `items.changed` `{kind: 'note', id: <guia>}`.

## 27. O que viaja entre máquinas

- **A porta das extensões (`api.synced`):** os tipos em `src/daemon/ext-api.ts` (`DaemonSynced`, `SyncedChange`, `SyncedWriteOptions`, `SyncedConflict`, `SyncedFile`, `SyncedNewFiles`); os caminhos, a ordem das gravações e os avisos em `src/daemon/ext-synced.ts` (`createSynced`, `SyncedChanges`), ligados em `src/daemon/ext-host.ts`; o disco em `src/daemon/ext-io.ts` (`SyncedDisk`) e `src/exec/ops-ext.ts`; `isSent` em `src/exec/ops-git.ts`; `list` em `src/exec/synced-list.ts`; `writeNew` em `src/exec/synced-new.ts`; as versões que perderam (`conflicts`) em `src/exec/synced-lost.ts`, lidas de `<home>/sync-trash`, com o que já foi decidido em `sync-trash/settled/<id>.json` (nada esvazia a lixeira; quem um dia a esvaziar deixa o que não está ali); o id da máquina em `src/core/machine-id.ts`.
- **O espelho:** `src/daemon/records/mirror.ts` (`openMirror`), para a coisa que continua morando onde sempre morou e também viaja: compara a cópia de trabalho, os arquivos em `api.synced` e a base (o hash do último estado igual), leva, traz ou pergunta. Quem o usa diz como ler e gravar a cópia, como ela vira arquivos e volta, e o que fazer no conflito. Teste: `test/unit/records.mirror.test.ts`.
- **O caminho do aviso:** na ida, o tetherd manda `synced-written` ao app e `app/main/sync-runner.ts` marca o ciclo. Na volta, o motor guarda o que chegou no estado dele (`src/core/synced-arrivals.ts`) e `src/cli/sync.ts` entrega ao tetherd por `synced-arrived`; o fim de um envio vai por `synced-sent`.
- **A sincronização:** `src/core/sync/engine.ts` (o ciclo), `src/core/sync/providers/git.ts` (junção, conflito e lixeira) e `git-isolation.ts` ao lado, `src/core/sync-config.ts`, `src/core/storage/areas.ts` (as áreas, a pasta das extensões e o tamanho máximo de um arquivo). O motor nunca olha dentro da pasta de uma extensão.
- **Testes:** `test/unit/daemon.ext-synced.test.ts`, `test/unit/core.sync.engine.test.ts`, `test/unit/core.sync.git.test.ts`, `test/unit/app.sync-runner.test.ts`, `test/unit/cli.sync.test.ts`.

## Fora do núcleo

O detalhe de cada extensão mora no doc dela: `extensions/<id>/README.md` ou `docs/<id>/` (já existem `docs/channels/`, `docs/for-agents/` e `docs/remote/`).
