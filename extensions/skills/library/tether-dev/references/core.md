# O que o núcleo do tether oferece

> Os caminhos de código citados aqui (`app/`, `src/`, `extensions/`, `test/`, `docs/`) são do repositório do tether: só com o clone. Sem ele, use a API e as regras, e não procure os arquivos.

> **Ao planejar, leia; ao entregar, só atualize se o núcleo ganhou algo.**

Este é o mapa do que existe com **zero extensões ativas**: o que um dev tem à mão antes de escrever uma linha. Não é a documentação das extensões e não se mantém em dia a cada tarefa: muda só quando o núcleo muda.

**Regra de entrada:** a pergunta de cada linha é "existe com zero extensões?". Se não, o detalhe vai para o doc da própria extensão (`extensions/<id>/README.md` ou `docs/<id>/`) e aqui, no máximo, aparece o nome na seção "Fora do núcleo". O teste `test/unit/arch.inventory-core.test.ts` falha se uma seção numerada citar uma extensão.

Como ler cada item: **o que é**, **como se usa** (a API), **onde mora** e o **doc** de referência, quando há. Uma extensão recebe a API por três portas, uma por processo:

- **renderer** (a janela): `activate(ui: TetherUi)`, em `app/renderer/ext-api.ts`. Abaixo, `ui.*`.
- **main** (o Electron): `activate(api: TetherMain)`, em `app/main/ext-api.ts`. Abaixo, `main.*`.
- **daemon** (o tetherd): `activate(api: TetherDaemon)`, em `src/daemon/ext-api.ts`, que estende `DoorApi` (`src/daemon/door/types.ts`). Abaixo, `daemon.*`.

O que o núcleo precisa saber antes de ativar a extensão vai como dado no manifest (`ExtensionManifest.contributes`, `extensions/types.ts`), no molde do `contributes` do VS Code.

**Pergunta de planejamento:** a feature nova tem comando na paleta? atalho? configuração? linha no menu ⋯ que a pessoa possa fixar? aviso ou pergunta à pessoa? verbo para os agentes? selo ou emblema? Cada uma dessas respostas está numa seção abaixo.

---

## 0. O próprio modelo de extensão

- **O que é:** uma pasta `extensions/<id>/` com `manifest.ts` e até três entradas (`renderer.ts`, `main.ts`, `daemon.ts`), cada uma com `activate(api)` que devolve os disposables do que registrou. Descoberta estática por índices commitados.
- **Como se usa:** `ExtensionManifest` (`id`, `hosts`, `requires`, `contributes`); registrar em `extensions/index.renderer.ts` / `extensions/index.main.ts` / `extensions/index.daemon.ts` e no catálogo `extensions/index.manifests.ts` (o teste `test/unit/ext.index.test.ts` barra o esquecido). Comunicação entre metades: `ui.ipc()` ↔ `main.ipc` (canais `ext:<id>:<canal>`, `app/shared/ext-ipc.ts`); `ui.daemon.request` ↔ `daemon.requests.handle` e `daemon.events.emit` ↔ `ui.daemon.onEvent`. Migrar valor antigo: `contributes.migrations` (`MigrationContribution`).
- **Onde mora:** `extensions/types.ts`, `extensions/index.*.ts`, `app/main/ext-host.ts`, `app/shared/ext-activation.ts`, `app/shared/ext-migrations.ts`.
- **Tela de extensões** (ligar, desligar, instalar de uma pasta, atualizar, voltar, tirar): tipo de guia do núcleo, `app/shared/extensions-screen.ts`, `app/renderer/extensions-panel.ts`.
- **Extensão de fora** (feita por quem só tem o tether instalado): a mesma API e o mesmo manifesto, em `manifest.json` e JavaScript pronto, instalada pela pessoa nessa tela. O formato, um exemplo e os limites: [extensao-de-fora.md](./extensao-de-fora.md). Onde: `src/core/installed-extensions.ts`, `src/core/extension-install.ts`, `app/main/extension-install.ts`, `app/main/external-boot.ts`, `app/shared/ext-manifest.ts`.

## 1. Comandos e paleta de comandos

- **O que é:** toda ação do app é um comando com id estável (`pane.new`, `desk.next`), título, ícone e regra de disponibilidade (`when`). A paleta (Ctrl+Shift+P), o menu ≡ e os atalhos leem o mesmo registro: uma ação, um lugar.
- **Como se usa:** declarar em `contributes.commands` (`CommandContribution`: `command`, `title`, `category` = grupo da paleta, `icon`, `when`, `keepKeyWhenUnavailable`, `ignoreRepeat`) e dar o handler no `activate` com `ui.commands.register(...)` / `ui.commands.registerCommand(id, run)`. Rodar: `ui.commands.run(id, arg)`. Um modo próprio da caixa (texto sem `>`, como o Ctrl+P): `ui.palette.registerMode(provider)` e `ui.palette.showMode()`. A expressão `when` usa as chaves do núcleo (`focus`, `pane`, `paneType`, `desks`, `drawerOpen`…), em `app/shared/vscode-contextkey.ts`.
- **Onde mora:** `app/renderer/commands.ts`, `app/renderer/app-commands.ts`, `app/renderer/palette.ts`, `app/renderer/palette-rules.ts`, `app/shared/palette.ts`.
- **Se a feature tem ação, ela tem comando** e, com ele, entrada na paleta.

## 2. Atalhos de teclado (área de atalhos)

- **O que é:** a tabela única de teclas, por id de comando; sequências de uma ou duas teclas (estilo VS Code); escopo `window`, `terminal` ou `note`. A pessoa sobrescreve em `<TETHER_HOME>/keybindings.json`.
- **Como se usa:** `contributes.keybindings` (`KeybindingContribution`: `key`, `command`, `where`, `literal`). Teclas fixas que não se rebatem: `ui.keybindings.fixedBindings(provider)`. Leitura da tabela e do arquivo: `ui.keybindings.table()`, `.commands()`, `.defaults()`, `.file()`, `.onDidChangeFile`.
- **Onde mora:** `app/renderer/shortcuts.ts`, `app/renderer/keybindings-rules.ts`, `app/renderer/chord-dispatch.ts`, `app/shared/keybindings.ts`.
- **Doc (só com o clone):** `docs/keybindings-preview.html`.

## 3. Configuração (área de configuração)

- **O que é:** `settings.json` com um registro de esquemas (do VS Code): as chaves do núcleo (`theme`, `ui.*`, `notifications.os`…) e as de cada extensão em `extensions.<id>.<chave>`. O main é o único escritor; valor inválido é recusado.
- **Como se usa:** declarar em `contributes.settings` (`SettingSchema`: tipo, default, título, descrição). Ler e gravar o próprio: `ui.settings.get/set/onChange` (renderer), `main.settings` (main), `daemon.settings.get(key)` (daemon). Todas as chaves, como a página de configuração as vê: `ui.configuration.all/set/reset/onDidChange/reveal`. Um interruptor do menu ⋯ ligado a uma configuração: `MenuItemContribution.toggled` ou `ContextMenuItem.control` (`app/renderer/menu-control.ts`).
- **Onde mora:** `app/shared/vscode-configuration-registry.ts`, `app/shared/core-settings.ts`, `app/shared/settings-schema.ts`, `app/shared/settings-file.ts`, `app/main/settings-store.ts`.

## 4. Menus e barras: menu ⋯, alfinete e estrela

- **O que é:** cada superfície (guia, mesa, prancheta, link…) tem um menu de linhas com id estável. A pessoa marca cada linha: **alfinete** (fixa a linha na barra da superfície, como ícone, ícone+texto ou destaque), **estrela** (favorita) ou esconder. A barra de uma coisa é a faixa de alfinetes do seu menu, mais o "⋮"/"⋯" que abre o menu inteiro. Sem espaço, os alfinetes perdem o texto e depois saem. Nos menus de link, a estrela escolhe a ação do clique simples.
- **Como se usa:** linhas `ContextMenuItem` (`id` estável `<ext>.<verbo>`, `icon`, `label`, `run`, `pin` = `'icon' | 'primary' | 'highlight'` como padrão do app, `slot` para pares Pausar↔Retomar, `group`, `children` para submenu, `control` para interruptor, `dynamic` para linha que não aceita marca, `sameAs` para ocupar o lugar de uma ação do núcleo). Contribuir para o menu da guia: `ui.panes.tabMenu(provider)` e, na guia de agente, `ui.agents.tabMenu(provider)`; para o da mesa: `ui.desks.menu(provider)`; para o menu ≡ do app: `contributes.menus.app` (`MenuItemContribution`) ou `ui.menus.app(item)`. Abrir um menu numa superfície própria, com marcas: `ui.menus.context(x, y, rows, opener, { menu: '<id da superfície>', strip, preset, label })`.
- **Onde mora:** `app/renderer/tab-strip.ts` (o "+", "+N" e "⋯" de cada quadro), `app/renderer/action-bar.ts`, `app/renderer/pin-button.ts`, `app/renderer/pin-menu.ts`, `app/renderer/menu-tree.ts`, `app/renderer/menu-state.ts`, `app/renderer/menu-row-ids.ts`, `app/renderer/menu-submenus.ts`, `app/renderer/tab-menu-groups.ts`, `app/renderer/link-menu-star.ts`, `app/renderer/toolbar-overflow.ts`, `app/shared/actions/` (esquema das marcas, preset, colapso da barra).
- **Conceito delicado:** linha sem id estável perde as marcas da pessoa; não duplique uma ação do núcleo (use `sameAs`). Doc: [menu-e-barra-conceito.md](./menu-e-barra-conceito.md) (o conceito, e quando usar cada um) e [barras-e-menus.md](./barras-e-menus.md) (como ligar no código). Só com o clone: `docs/inventory/peek.md`, um exemplo de linha do cabeçalho que vem do menu.

## 5. Aviso à pessoa: toast, notificação do sistema, sino, bandeja

- **O que é:** quatro canais, do leve ao insistente.
  - **Toast:** aviso curto num cartão no canto da janela, com no máximo uma ação ("Desfazer", "Ver"). Vários ao mesmo tempo formam o carrossel ‹ n/m › (nunca uma pilha), cada um com o seu relógio, que só corre enquanto é o cartão à vista.
  - **Aviso de agente:** o agente avisa a pessoa com `person_notify`, no mesmo cartão e carrossel; não espera, e o desfecho de um aviso com botões volta a ele como aviso no canal dele.
  - **Notificação do sistema** (toast do Windows): para quando a pessoa está fora do tether; respeita o mudo do sino.
  - **Sino** (barra de cima): histórico recente de atenção e o nível das notificações (`notifications.os`).
  - **Aviso da bandeja** (main): um aviso pendurado no ícone da bandeja, até ser resolvido.
- **Como se usa:** `ui.toast.show({ text, ms, action })` (cai no carrossel do cartão; sem elemento nem timer em repouso); `ui.osToast.show({ title, body, target })` e `ui.osToast.onOpen(kind, handler)`; `main.notices.raise({ slotId, message })` (devolve o handle que resolve).
- **Onde mora:** `app/renderer/toast.ts`, `app/renderer/ask-card.ts` (cartão e carrossel, estilo em `ask-card.css`), `app/renderer/ask-agents.ts` (itens dos agentes no cartão), `app/shared/ask-rules.ts` (ordem, relógio e desfechos do carrossel), `src/daemon/ask.ts` (verbos `person_notify` do agente), `app/shared/os-notify.ts`, `app/renderer/bell.ts`, `app/main/tray-notices.ts`, `app/main/tray.ts`.

## 6. Perguntar à pessoa

- **O que é:** o diálogo do app, modal, de estrutura fixa: situação (ícone, título, mensagem), contexto (qual painel, qual estado), escolhas como cartões coloridos pelo tom, lembrar a resposta, cancelar. Enter nunca escolhe o destrutivo. Também os seletores (lista, dois passos, vários).
- **Como se usa:** `ui.dialogs.ask(spec: DialogSpec)` → `DialogAnswer` (`situation`, `tone`, `icon`, `title`, `message`, `context`, `image`, `options`, `choices`, `defaultChoice`). Escolher de uma lista: `ui.pick.list(spec)`, `ui.pick.steps(first, second)`, `ui.pick.many(spec)`. Pasta: `ui.folders.pickFolder()`.
- **Caixa rica do seletor** (opcional, em `list`, `steps` e `many`): `PickSpec.tags` (`PickTag`: `id`, `label`, `group`) desenha chips de filtro sob a busca, e a linha diz a quais responde em `PickItem.tags` (OU dentro do grupo, E entre grupos, junto com o texto). Lista longa (80 linhas ou mais) é desenhada em linhas virtuais: só a janela à vista mais uma folga, todas da mesma altura, títulos de grupo inclusive; ↑/↓, PageUp/PageDown, Home/End, Espaço e Enter seguem iguais, as marcas sobrevivem ao filtro e à rolagem. `PickSpec.page({ query, tags, cursor })` → `{ items, next }` traz as linhas em páginas: a próxima perto do fim, um pedido por vez, e texto ou chip novo recomeça e descarta a resposta velha. Menu da linha (opcional): `PickSpec.rowMenu(item, at?)` → `ContextMenuRow[]` (e `rowMenuSurface`) desenha a barra de ações do app no fim de cada linha que tem linhas de menu: os fixados da superfície e o "⋯", que abre o menu sem a faixa; o botão direito na linha, Shift+F10 e a tecla de menu na linha do cursor abrem o menu completo, com a faixa, dentro da caixa. Só as linhas à vista têm barra. Escolher uma linha ou apertar um fixado fecha a caixa (responde como fechada) e então roda a ação, e Esc fecha só o menu. `rowInPlace(id)` diz quais fixados agem com a caixa aberta (os que ligam e desligam), e `onDidChange` avisa que o que as linhas mostram mudou: a caixa relê as páginas já lidas sem perder texto, marcas nem rolagem. Sem `rowMenu` nada muda. Regras puras em `app/renderer/door/picker-rules.ts` (`filterByTags`, `rowWindow`, `scrollToShow`, `pagerNext`/`pagerSettle`, `isRowMenuKey`, `leavingRows`).
- **Onde mora:** `app/shared/dialog.ts`, `app/renderer/dialog.ts`, `app/renderer/situations.ts`, `app/renderer/dialog-window.ts`; o seletor em `app/renderer/door/picker.ts`, `picker-rules.ts` e `picker.css`.
- **Pergunta de agente:** o agente pergunta com `person_ask` (não espera: devolve um `id`; a resposta, a recusa, o texto da pessoa ou o descarte voltam depois como aviso no canal dele). É um pedido pendente que nunca expira, no mesmo cartão e carrossel do aviso, com opções ou ações, "Recusar" e "Ampliar" (em toda pergunta, com ou sem opções avançadas). No cartão ampliado, a linha "Responder com outra coisa…" vira uma caixa: o texto (até 2000 caracteres) fecha o pedido como `replied`, que não é aprovação nem recusa; só `answered` concede algo, e quem usa `person.ask` entrega o `text` ao agente. Fila em memória no daemon, no máximo 3 itens abertos por agente.
- **Onde mora (pergunta de agente):** `src/daemon/ask.ts` (`AskQueue`: o pedido pendente com resposta, e os verbos `person_notify` e `person_ask`, registrados sob `core` na porta do próprio tetherd, em `src/daemon/door/host.ts`, para todo agente), `app/renderer/ask-card.ts`, `app/renderer/ask-agents.ts`, `app/shared/ask-rules.ts` (eventos `ask:items` e `ask:answer`).
- **Pedido da guia:** quando uma guia precisa da pessoa, o pedido se encaixa no topo dela; com a guia fora da vista, vai ao cartão do canto. O estado da guia fica no selo do cabeçalho.
- **Como se usa (pedido da guia):** `ui.panes.setRequests(paneId, requests: PaneRequest[])` troca os pedidos desta extensão na guia, de qualquer tipo (`id`, `from` = slot do agente que pede, `text`, `deadline`, `actions`, uma delas `primary`); lista vazia tira. O núcleo desenha um cartão só, com ‹ n/m › (primeiro o prazo mais curto, depois o mais antigo), que empurra o conteúdo para baixo; "recolher" ou Esc o dobra num selo do cabeçalho, sem responder. Clicar numa ação só roda o `run` dela: quem pediu é que tira o pedido. O prazo é só mostrado: quem pediu decide o que acontece no fim. O que só diz como a guia está não é pedido: vai no selo do cabeçalho (`setHeadItem`, seção 17). Comando "Ir ao pedido da guia" (`pane.request`) leva o teclado a ele. `ui.panes.setBanner` é a forma antiga, de um pedido só, e desenha o mesmo cartão.
- **Onde mora (pedido da guia):** `app/renderer/pane-requests.ts` (cartão, canto e contagem), `app/renderer/pane-request-rules.ts` (ordem, carrossel, à vista ou no canto), `app/renderer/pane-shell.ts` (`dock`), estilo em `app/renderer/styles.css` (`.pane-request`).

## 7. Guia (aba, tipo de guia)

- **O que é:** um painel com aba. O núcleo desenha toda aba (título, renomear, emblema, marcas, menu ⋯, ⤢ "Espiar"); o tipo só diz o que é e o que mostra. Tipos do núcleo: terminal (shell), guia vazia (o seletor), prévias e telas de sistema.
- **Como se usa:** declarar a identidade em `contributes.paneTypes` (`PaneTypeContribution`: `id`, `idPrefix`, `component`, `tabComponent`, `optionsOf`, `owns`, `placement` e `remote`, obrigatório: como a guia chega ao app remoto, seção 26) e registrar o lado vivo com `ui.panes.register(type: PaneType)`. Abrir, achar, focar, mover: `ui.panes.open/openOnDesk/find/focus/reveal/moveToDesk/close/rename/all/describe/onDidChangeActive`. Abrir arquivo por tipo: `ui.openers.register(opener)` e `ui.openers.open(path)`. Item no seletor "Novo painel": `contributes.chooser` + `ui.chooser.resolve(itemId, fn)`. Linhas na busca do alto, num grupo abaixo das guias: `ui.search.source({ label, noun, items(query), remote?, open(id) })` (`remote`: perguntado quando a digitação para; uma linha com o `paneId` de uma guia já listada não se repete).
- **Onde mora:** `app/renderer/pane-registry.ts`, `app/renderer/pane-tab.ts`, `app/renderer/pane-tab-rules.ts`, `app/renderer/core-pane-layouts.ts`, `app/renderer/chooser.ts`, `app/renderer/session-search.ts` e `app/renderer/session-search-rules.ts` (a busca do alto), `app/renderer/disabled-pane.ts` (o lugar guardado de um tipo cuja extensão está desligada).
- **Doc:** [como-fazer-uma-guia.md](./como-fazer-uma-guia.md) (obrigatório antes de criar ou mudar um tipo; o teste `arch.pane-tab` barra o resto).

## 8. Quadro

- **O que é:** a célula de uma mesa ou de uma prancheta: um grupo de guias com sua faixa de abas (o dockview de cada célula). A mesa divide-se em quadros; o "+" nas bordas cria quadro novo.
- **Como se usa:** posição ao abrir guia (`ui.panes.open(options, { target, reference })`); comandos do núcleo `pane.go.*`, "Novo quadro vazio à direita". Pranchetas com quadros: `PadContribution.frames: true` e `ui.pads.frames(host)`; a árvore de quadros da prancheta do painel: `ui.pads.panelFrames`.
- **Onde mora:** `app/renderer/desk.ts`, `app/renderer/tab-strip.ts`, `app/renderer/panel-frames.ts`, `app/renderer/frame-drop-rules.ts`.

## 9. Mesa

- **O que é:** um espaço de trabalho inteiro (uma área de quadros), numerada e com cor, na fila da pessoa. Pode hibernar e acordar. Há ainda as **mesas de sistema** (fora da fila, com pílula própria) e a **gaveta** (⚡, Ctrl+`), uma mesa que abre por cima.
- **Como se usa:** `ui.desks.list/activeId/tree/create/rename/recolor/close/reveal/hibernate/wake/onDidChange`; menu da mesa `ui.desks.menu(provider)`; selo `ui.desks.setSeal(deskId, seal)`. Mesa de sistema: `contributes.systemDesks` (`SystemDeskContribution`) + `ui.systemDesks.addPane/setBadge/setEmptyState/setNewTab/toggle`. Pílula que leva a uma guia: `contributes.panePills` + `ui.panePills.toggle`. No daemon: `daemon.desks.map/deskOf/requestPane/placeForAgent`.
- **Onde mora:** `app/renderer/desks.ts`, `app/renderer/desk-set.ts`, `app/renderer/layout.ts`, `app/renderer/system-desk-rules.ts`, `app/renderer/drawer.ts`, `app/renderer/hibernate-rules.ts`, `src/daemon/door/desks.ts`.

## 10. Pranchetas (pads das barras laterais)

- **O que é:** painéis das duas barras laterais, cada um com ícone na faixa, estado salvo e escopo `global`, `desk` (uma por mesa) ou `panel` (uma por painel em foco).
- **Como se usa:** `contributes.pads` (`PadContribution`: `id`, `title`, `icon`, `defaultSide`, `scope`, `frames`, `order`) + `ui.pads.register(type: PadType)` (o `create(host: PadHost)` devolve um `PadView`); `ui.pads.open(id)`, `ui.pads.setBadge(id, badge)`.
- **Onde mora:** `app/renderer/sidebars.ts`, `app/renderer/sidebar-rules.ts`, `app/renderer/pad-dock.ts`, `app/renderer/frames-pad.ts`, `app/renderer/resource-pad.ts` (pranchetas de recurso).
- **Doc:** [como-fazer-uma-prancheta.md](./como-fazer-uma-prancheta.md), [pranchetas-de-gestao.md](./pranchetas-de-gestao.md).
- **Quadros em prancheta:** o motor (`PadContribution.frames`, `app/renderer/frames-pad.ts`) é núcleo; quais pranchetas o usam é de extensão.

## 11. Espiar (⤢) e prévias

- **Espiar:** cartão grande por cima, sem trocar de mesa, com a guia viva emprestada; Esc fecha. `ui.panes.peekPane(id, opts)`, `ui.panes.peekNew(typeId, spec)`, `ui.panes.peekScreen(typeId)`. Onde: `app/renderer/peek.ts`, `app/renderer/peek-rules.ts`, `app/renderer/peek-header-rules.ts`, `app/renderer/pane-loan-rules.ts`. Doc (só com o clone): `docs/inventory/peek.md`.
- **Prévias:** guias do núcleo para markdown, HTML e imagem (`md-preview`, `html-preview`, `image-preview`), e a prévia de link ao passar o mouse. Onde: `app/renderer/preview-panel.ts`, `app/renderer/preview-pane.ts`, `app/renderer/html-preview-panel.ts`, `app/renderer/image-preview-panel.ts`, `app/main/html-preview-main.ts`, `app/shared/preview.ts`, `app/renderer/link-preview-rules.ts`.

## 12. Links (`tether://` e links no texto)

- **O que é:** endereço de um lugar do app que qualquer um segue de qualquer lugar (o sistema operacional entrega ao tether, que traz a janela e revela o lugar): `tether://tab/<id>`, `tether://channel/<id>` e outros. Também caminhos e URLs viram links no terminal, nas notas e em qualquer texto, com menu de link.
- **Como se usa:** `ui.links.follow(target)`, `ui.links.element(target)`, `ui.links.linkify(text)`, `ui.links.showMenu(...)`, `ui.links.resolvePath(...)`; um tipo novo de alvo (ex.: id de frente `e_…`): `ui.links.registerKind(kind, handler)`. Copiar o link de uma guia: `ui.panes.copyLink(id)`. CLI: `tether link`, `tether focus`.
- **Onde mora:** `app/shared/tether-url.ts`, `app/shared/links.ts`, `app/renderer/link-open.ts`, `app/renderer/link-kinds.ts`, `app/renderer/link-menu.ts`, `app/renderer/linkify-dom.ts`, `app/renderer/terminal-links.ts`, `app/main/protocol-association.ts`.

## 13. Verbos para agentes (VerbContribution) e a porta MCP

- **O que é:** um verbo registrado uma vez sai em dois lugares: na CLI (`tether <ns> <nome>`) e como ferramenta do servidor MCP `tether`, um por slot. O handler roda no tetherd e sabe quem chamou (`VerbCaller`: `slotId`, `via`, `proven`). A mesma porta entrega mensagens ao agente "por dentro" (canal).
- **Como se usa:** `daemon.verbs.register(verb: VerbContribution)` (`ns`, `name`, `description`, `help`, `input` em JSON Schema, `outputSchema`, `positional`, `exits: ['mcp' | 'cli']`, `run`); instruções do servidor: `daemon.verbs.instructions(text)`. Entregar mensagem: `daemon.delivery.enable()` e `daemon.delivery.deliver(slotId, msg)`.
- **Onde mora:** `src/daemon/door/types.ts`, `src/daemon/door/verbs.ts`, `src/daemon/door/mcp.ts`, `src/daemon/mcp-http.ts`, `src/daemon/door/delivery.ts`, `src/cli/verb.ts`.
- **Os verbos em si** vêm de extensões; com zero extensões a porta existe e não oferece verbo nenhum além dos `person_*` da seção 5 e 6.

## 14. Agentes e skills entregues a eles

- **Agentes:** o núcleo tem o registro e o terminal de shell; cada motor de IA é uma extensão que contribui um `AgentContribution` (`daemon.agents.register`, `src/agents/registry.ts`) e o desenho na janela (`ui.agents.register(ui: AgentUi)`). Plano de lançamento: `daemon.launch.use(middleware)`. Leitura: `ui.agents.list/get/nameOf/onDidChange/focus`. Com zero extensões só há shell: o núcleo não abre agente de IA sozinho.
- **Kit de CLI de agente** (`src/agents/cli-kit/`, importe de `index.ts`): para um motor novo ser quase só dados. API: `defineCliAgent`; `resolveCliCommand` (PATH, shim npm vira `node <script>`, Scoop, binário, PATH do git bash); MCP (`mcpConfigFlag`, `mcpOverrides`, `mcpSlotConfig`: arquivo do slot por flag ou variável, ou pasta do slot por variável com `deliver: { envDir, file }`); skills (`pluginDirSkills`, `sharedFolderSkills`, `skillsDirSkills`, `promptSkills`); fim de turno e digitação (`turnByScreen`, `turnByReport`, `cliTyping`). O doctor (`cliDoctor`) vem de `cli-kit/doctor.ts`, à parte, porque roda `--version` síncrono. Cada motor guarda o código próprio e o seu doc na extensão dele.
- **Fábrica do Claude Code e dos forks dele:** `src/agents/claude-like.ts` (`claudeLikeAdapter(spec)`: plano com `--settings` dos hooks, retomada por `--resume`/`--session-id`, transcript e título em `<config>/projects`) e `src/agents/claude-like-agent.ts` (`claudeLikeAgent`: perfis `<nome>` e `<nome>-dev`, args reservados, `TETHER_<NOME>_ARGS`, MCP por `--mcp-config`, canais de desenvolvimento com o diálogo de início). Um fork muda só os dados do `ClaudeLikeSpec`: executável, pasta de config e a variável dela, pasta do projeto (o status line encadeia o do usuário dali) e as variáveis `CLAUDE*` que sobrevivem à limpeza; quando o fork roda como `node <script>` no Windows, `channels: 'after-prefix'` põe skills e o canal da porta depois do script. O hook e o status line são os mesmos scripts; o hook grava no evento o agente de `TETHER_AGENT`. O condutor `claudeLikeConductor` usa a leitura de tela e a calibração da TUI do Claude Code.
- **Direto (transcript como conversa):** `src/agents/direct-log.ts` (`readDirectLog(file, engine, { cursor, limit })` → `{ events, cursor, degraded }`): lê o transcript de um agente de trás para frente em pedaços e devolve eventos normalizados (`me`, `agent`, `activity`, `ask`) com `id` estável, `at` e `detail`; a página mais nova vem primeiro e o cursor é o byte onde ela começou. Os leitores por formato moram ao lado (`direct-log-claude.ts` para o jsonl do Claude Code, `direct-log-codex.ts` para o rollout do Codex; tipos e ajudantes em `direct-log-parse.ts`); motor sem leitor responde `degraded`. Puro: sem daemon, sem vigia de arquivo. Onde o transcript de uma sessão está, e em que formato, é o adaptador do motor quem diz (`AgentAdapter.transcript(binding, opts)` → `{ file, format }`: todo motor tipo Claude responde `claude`, o Codex `codex`); `readDirectTail(file, engine, offset)` lê só o que foi acrescentado desde um byte (linhas inteiras), para quem acompanha o arquivo. Formatos cobertos: `claude` (o jsonl do Claude Code e de todo motor tipo Claude; também o soul que roda no próprio processo, cujo `session.jsonl` fica em `<raiz do agente>/.soul/profiles/<perfil>/sessions/<id>/` e é achado por `findSoulTranscript` em `src/agents/soul.ts`) e `codex`. Fica sem leitor (`degraded`) o motor cuja conversa mora num servidor (o soul por `-H` responde o formato `soul-server`, sem arquivo), num banco SQLite ou num JSON regravado inteiro, e o motor que não conta ao tether o id da sessão do painel. O evento leva ainda `turn` opcional (`start` no que põe o agente parado para trabalhar, `end` na resposta final ou na interrupção), e a mensagem do agente gravada em várias linhas vira um evento só, com o id do primeiro pedaço: a página volta um pouco para não cortá-la, e o tail a reenvia com o mesmo id e o texto até ali (`carry`). O `detail` de uma atividade é cortado em `DETAIL_MAX`.
- **Skills:** instruções escritas uma vez (`SKILL.md` com `name`, `description`, `agents:` e `extension:`), entregues a todo agente que o tether lança, no formato de cada CLI (plugin `tether` no Claude, pasta compartilhada no Soul, prompt do sistema nos outros). Uma skill com `extension: <id>` só vai enquanto a extensão está ativa. O mecanismo (`TetherSkill`, `AgentSkills`) mora em `src/agents/skills.ts`; a biblioteca de skills é de extensão.

## 15. CLI `tether`

- **O que é:** cliente do tetherd, em português, com códigos de saída 0/1/2. Comandos do núcleo: `ls`, `show`, `new`, `open`, `add`, `attach`, `stop`, `restart`, `rm`, `rename`, `set`, `edit`, `status`, `focus`, `link`, `context`, `usage`, `trace`, `doctor`, `daemon`, `proc`, `profile`/`profiles`, `patrol`/`ronda`, mais os comandos de `src/cli/*.ts` que só falam com uma extensão (são clientes dela) e todo verbo contribuído (`tether <ns> <nome>`).
- **Como se usa:** verbos pela seção 13; checagem própria no `tether doctor`: `daemon.doctor.register(check)`; log próprio no `tether trace`: `daemon.traces.register(source)`.
- **Onde mora:** `bin/tether.mjs`, `src/cli/main.ts`, `src/cli/*.ts`.

## 16. Processos de fundo

- **O que é:** servidores, workers e loops que rodam fora do terminal do agente, sobrevivem ao painel, têm log limpo em disco, histórico, uso declarado com prazo e propósito, portas e problemas.
- **Como se usa:** `ui.procs.list/get/start/create/stop/restart/forget/use/release/info/ports/memory/attach/problems/onDidChange`; CLI `tether proc`.
- **Receitas de extensão:** `contributes.procRecipes` (`ProcRecipeContribution`: `id`, `label`, `command`, `args`, `env`, `cwd`, `port`, `lease`), dados com os marcadores `${port}` e `${home}`; o núcleo valida e guarda (`app/renderer/proc-recipes.ts`, `ui.procs.recipes/onDidChangeRecipes`), a prancheta Processos lista em "Receitas" e o processo só nasce no "Ligar" (`ui.procs.create(name, recipe, { lease })`).
- **Onde mora:** `src/procd/` (o hospedeiro dos PTYs), `app/renderer/procs-store.ts`, `src/cli/proc.ts`.

## 17. Emblema

- **O que é:** um ícone com cor no chip da aba; a biblioteca vive no `layout.json` (os embutidos e os da pessoa), e a aba guarda só o id. O emblema e a cor de um agente moram no slot e sobrevivem à aba.
- **Como se usa:** `ui.panes.setEmblem(paneId, emblem: TabEmblem)` / `setEmblems`, `ui.panes.emblems`, `ui.panes.personEmblem`, `ui.panes.emblemMenu`; linha colorida da aba: `ui.panes.setTabLine`; item no cabeçalho: `ui.panes.setHeadItem` (na barra de status do terminal, que pode estar recolhida; com `pinned: true`, no fim da tira de abas, à vista enquanto a guia é a da frente: para o estado que a pessoa não pode deixar de notar).
- **Onde mora:** `app/renderer/emblem-rules.ts`, `app/renderer/tab-emblems.ts`, `app/renderer/emblem-icons.ts`, `app/renderer/tab-marks.ts`.
- **Doc (só com o clone):** `docs/tab-emblems-preview.html`.

## 18. Atenção e selos

- **O que é:** a atenção de uma guia (`done` = terminou o turno, `waiting` = espera a pessoa), que acende o selo da aba e, fora da janela, vira notificação. Uma extensão pode pôr selos próprios em qualquer guia (somem quando a guia é vista, ou só quando o dono resolve, se `sticky`), contadores nas pranchetas e pílulas, e selo na mesa. No daemon, a atenção de um slot pode ser desviada para outro agente (o dono) em vez da pessoa.
- **Como se usa:** `ui.attention.raise(opts: AttentionRaise)` → `AttentionHandle`; `ui.panes.attention(id)`; `ui.pads.setBadge`, `ui.systemDesks.setBadge`, `ui.desks.setSeal`; `ui.panes.slotFacts(paneId)`. No daemon: `daemon.attention.route/unroute/seen/signal`.
- **Estado único da guia:** `paneStateOf` (`app/shared/pane-state.ts`) diz `waiting` ("espera você"), `busy`, `idle` ("livre", com as marcas "terminou" e "encerrado"), `suspended` ("suspenso": suspensa para poupar recursos, processo parado, volta ao ser usada; pausa âmbar no seletor) e `asleep` ("hibernando"). `ui.desks.tree()` traz `suspended` em cada guia; a Regência tem um filtro por estado.
- **Onde mora:** `app/renderer/seal-rules.ts`, `app/renderer/tab-marks.ts`, `app/renderer/desk-mark.ts`, `src/daemon/door/attention-route.ts`, `app/shared/pane-state.ts`.

## 19. Ícones de status da barra de cima

- **O que é:** um ícone por status à esquerda do ícone de conexão, com contador opcional, dica e um popover que a extensão preenche.
- **Como se usa:** `contributes.status` (`StatusContribution`) + `ui.status.register(item)` → `StatusHandle`.
- **Onde mora:** `app/renderer/status-bar.ts`, `app/renderer/status-rules.ts`.

## 20. Ronda, hibernar e suspender

- **Ronda:** o cutucão periódico de um agente ocioso. `ui.agents.setRonda/offRonda`; CLI `tether patrol`. Onde: `app/renderer/ronda-rules.ts`, `src/cli/ronda.ts`.
- **Hibernar:** a guia ou a mesa dorme de propósito e só volta com "acordar". `ui.panes.hibernate`, `ui.desks.hibernate/wake`.
- **Suspender:** o app para o processo de um agente ocioso e o retoma sozinho quando algo o usa. `ui.panes.suspend`. Onde: `app/renderer/suspend.ts`, `app/shared/suspend-settings.ts`, `src/daemon/door/suspend.ts`.
- **Pôr para dormir sem o app:** `daemon.slots.sleep(slotId, 'asleep' | 'suspended')` para o slot gravando a intenção (`want`) antes de matar o processo, o mesmo `stop` da hibernação e da suspensão do app, e funciona com o app fechado; o app aberto segue a intenção no layout (`app/renderer/slot-want.ts`). Recusa `with-user` (a pessoa está digitando na guia), `not-agent` (terminal) e `no-suspend` (suspender guia marcada "Não suspender"; hibernar segue permitido). O par é `daemon.slots.start`. Onde: `src/daemon/door/slots.ts`, `src/daemon/server.ts` (`stopById`).

## 21. Sessões fechadas e reabrir

- **O que é:** o histórico do que se fechou, para reabrir no lugar ou numa mesa nova, e a busca nas sessões.
- **Como se usa:** `ui.sessions.closed/reopen/reopenInNewDesk/forget/hold/onDidChange`.
- **Onde mora:** `app/renderer/sessions-rules.ts`, `app/renderer/closed-sessions-rules.ts`, `app/renderer/sessions-dialog.ts`, `app/renderer/session-search.ts`.

## 22. Pastas de projeto, perfis e hábitos

- **Pastas de projeto:** as pastas da janela (inferidas dos agentes e as fixadas). `ui.workspace.folders/open/togglePin/current/folderOf`, `ui.folders.recent/suggest/pickFolder/remember`. Onde: `app/renderer/workspace.ts`.
- **Perfis de lançamento:** `profiles.json`. `ui.profiles.list/registerOption/edit`, `daemon.profiles.get/defaultFor/list`. Onde: `app/renderer/profiles.ts`, `app/renderer/profile-options.ts`.
- **Hábitos:** onde a pessoa costuma pôr uma nota. `ui.habits.noteDestination/rememberNoteDestination`, `daemon.desks.habitsOf`. Onde: `src/daemon/door/habits.ts`.

## 23. Dados por objeto e superfícies nativas

- **Dados por objeto:** dados da extensão pendurados numa mesa ou guia, guardados pelo tetherd. `daemon.objects.set/onDidChange/onDidDrop`, espelho em `ui.objects` e `main.objects`. Onde: `src/daemon/door/objects.ts`, `app/main/door-objects.ts`.
- **Superfícies nativas:** uma view nativa do Electron (ex.: o navegador) colada a um elemento da guia. `main.surfaces` + `ui.surfaces.attach(surfaceId, el)`, `ui.surfaces.freezeWhile(reason)`. Onde: `app/main/surfaces.ts`, `app/renderer/surface-host.ts`.

## 24. Tema, ícones e marca

- **Tema:** claro/escuro e aparência do terminal. `ui.theme.scheme/onChange/appearance/onAppearance`. Onde: `app/shared/theme.ts`, `app/renderer/terminal-theme.ts`, `app/renderer/tokens.css`. Cores só por token do tema.
- **Peças da interface:** `ui.kit` (`icon`, `setIcon`, `actionBar`, `select`, `sumWork`, `disposable`), as mesmas do app, para quem não pode importar o núcleo. Onde: `app/renderer/ext-kit.ts`.
- **Ícones:** os nomes válidos de `icon` em todo manifest e menu. Onde: `app/renderer/icons.ts`.
- **Marca:** a identidade do produto, `ui`/`main`/`daemon` `.brand`. Onde: `app/shared/brand.ts`.

## 25. Outras portas pequenas

- **Área de transferência e shell do sistema:** `ui.shell.writeClipboard/openPath/openExternal`, `main.shell.trash`.
- **Arquivos renomeados:** `ui.files.didRename/onDidRename`.
- **Disco no daemon:** `daemon.io` (a única porta de leitura e escrita de arquivo de uma extensão no daemon), `daemon.log`.
- **Contexto dos agentes:** `daemon.context` (quão cheia está a janela de cada slot), `src/daemon/context-service.ts`.
- **Gancho de testes:** `ui.test.expose(name, value)`.

## 26. Uso remoto

- **O que é:** a declaração de como cada recurso chega ao app remoto (celular, tablet), feito de conversas e itens. `RemoteUse` tem quatro valores: `direct` (agente de terminal visto como conversa, o "Direto"), `chat` (sala onde agentes e a pessoa conversam), `item` (conteúdo sem geometria, que vira item no app) e `pc-only` (fica no PC: precisa da geometria da tela ou é do próprio PC). Os tipos do núcleo declaram `pc-only`: terminal (shell cru), guia vazia e a tela Extensões. Das extensões, a prévia de substituição da busca (`search.replace-preview`) também é `pc-only`: é ferramenta passageira do PC, não item.
- **Como se usa:** todo tipo de guia responde em `PaneTypeContribution.remote` (obrigatório: tipo novo não compila sem ele; `PaneLayout.remote` é o mesmo campo nos tipos do núcleo). O tipo que chega ao aparelho (`item` ou `chat`) também se nomeia lá: `remoteTitle`, o nome do tipo no plural como a pessoa lê na lista (Issues, Notas, Canais), e `remoteIcon`, nome Phosphor em kebab-case (`/^[a-z0-9][a-z0-9-]{0,63}$/`); `pc-only` dispensa os dois. Assim uma feature nova aparece no app só pela declaração, sem tabela de nomes no aparelho. O que não é tipo de guia vai em `contributes.remote` (`RemoteFeatureContribution`: `id`, `use`, `title`, `icon`): um motor de agente de terminal declara uma entrada `direct`, um tipo de sala declara `chat`. Quem precisa da lista chama `remoteCatalog(manifests)`, função pura que devolve `{ extension, kind: 'paneType' | 'feature', id, use, title?, icon? }` (no tipo de guia, `title`/`icon` vêm de `remoteTitle`/`remoteIcon`) em ordem estável (extensão, tipos de guia antes dos recursos, id), importável nos três processos.
- **Onde mora:** `extensions/types.ts` (`RemoteUse`, `RemoteFeatureContribution`), `app/renderer/core-pane-layouts.ts` (os tipos do núcleo), `app/shared/remote-catalog.ts`. O teste `test/unit/arch.remote-use.test.ts` barra tipo de guia sem `remote` válido (também em manifesto montado em tempo de execução), tipo `item` ou `chat` sem `remoteTitle` ou sem `remoteIcon` válido e motor de agente (o daemon chama `api.agents.register`) sem entrada `direct`.
- **O daemon serve o catálogo:** o tetherd calcula `remoteCatalog` dos manifestos das extensões que a pessoa tem ligadas (`TetherDaemon.extensions.remoteCatalog()`, fixo desde a ativação) e o aparelho pareado lê pelo protocolo remoto, na família de escopo `chats`: `chats.catalog` (as entradas que não são `pc-only`), `chats.list` (os Diretos, sessões vivas de motor `direct`, com nome, motor, mesa e estado `busy`/`idle`/`asks`; e as salas, canais e broadcasts com não lidas, só para quem também tem `channels`) e o aviso fino `chats.changed`. Nada disso lê a árvore da Regência.
- **O Direto de longe:** duas famílias de escopo próprias, nunca embutidas em `regency:read` nem em `chats`: `direct` (`direct.open`, `direct.close`, `direct.read`, `direct.card` e os eventos `direct.events`, `direct.card`, `direct.reset`, entregues só aos aparelhos que abriram aquele slot) e `direct:write` (`direct.send`, `direct.answer`; as recusas da extensão, `with-user`, `busy`, `no-request`, voltam como o resultado). O portal chama os pedidos `direct.*` da extensão dos agentes pelos pares de `src/remoted/reach.ts` e guarda um leitor por (aparelho, slot) no tetherd (`src/remoted/direct.ts`), solto quando o aparelho fecha, termina a última sessão, tranca, perde o escopo ou é revogado. Migração `direct`: quem tinha `peek:terminal:read` ganha `direct`, quem tinha `peek:terminal:write` ganha `direct:write`.
- **Issues, quadros e frentes de longe:** duas famílias de escopo, `items` (leitura: `issues.list`, `issues.read`, `issues.activity`, `boards.list`, `boards.read`, `boards.issues`, `boards.more`, `efforts.list`, `efforts.read`, `efforts.activity`, e o aviso fino `items.changed` `{kind, id}`, no máximo um por item a cada 250 ms) e `items:write` (os atos da pessoa: `issues.set` com título, descrição e tags, `issues.resolve`, `issues.approve`, `issues.return`, `issues.close`, `issues.reopen`, `boards.act`, que move o cartão do quadro, e `efforts.answer`), na faixa 0x08. De longe o daemon dos quadros só aceita `act` com `do` em close, reopen, answer, approve, return e tags. Cada linha chama um pedido das extensões pelos pares de `src/remoted/reach.ts`; os argumentos são refeitos campo a campo (`src/remote/items.ts`) e as respostas projetadas campo a campo, com a casa da pessoa trocada por `~`. Criar, apagar, anexos e todo pedido que leva ou devolve caminho da máquina ficam sem linha. O aviso vem dos eventos que as extensões já mandam ao app (`issues/issue`, `boards/board`, `efforts/effort`). Migração `items`: quem tinha `regency:read` ganha `items`, quem tinha `manage:agents` ganha `items:write`.
- **Notas e prévias abertas de longe:** nas mesmas famílias, `notes.list` e `notes.read` em `items` e `notes.write` em `items:write` (0x0830 a 0x0832). O app manda no mapa de mesas (`desk-map`) o título de cada guia e, nas guias `note`, `md-preview`, `html-preview` e `image-preview`, o arquivo que ela mostra (`fileOf` do tipo de guia); o caminho fica no tetherd e nenhuma resposta a um aparelho o leva. A metade daemon da extensão das notas lista essas guias (id, tipo, título, mesa), lê pelo id da guia o texto, ou os bytes de uma imagem em base64url, com teto de 160 KiB (`NOTE_FILE_MAX`, para caber em base64 no corpo de 224 KiB; acima, `too-large`) e o `base` (SHA-256 dos bytes), e grava uma nota (só `note`; prévia é `read-only`) só se o arquivo ainda é o do `base` (`conflict` sem gravar), por arquivo temporário e rename. Só arquivos abertos numa guia são alcançáveis. Uma nota gravada de longe ou salva no app (pedido `saved` do app) vira `items.changed` `{kind: 'note', id: <guia>}`.

---

## Fora do núcleo (não é este inventário)

Só nomes e ponteiros: o detalhe mora no doc da extensão, só com o clone (`extensions/<id>/README.md` ou `docs/<id>/`).

- **Telas de sistema:** `keybindings-screen` (Atalhos de teclado), `settings-screen` (Configuração), `quick-actions` (Ações rápidas), `perf-screen`, `panel-pad-manager`, `frame-pads`.
- **Superfícies e dados da casa:** `channels`, `browser`, `computer`, `web-bridge`, `efforts`, `issues`, `regency`, `pause`, `explorer`, `search`, `note`, `sync`, `remote`, `quick-open`, `processes`, `context`, `skills`, `for-agents`, `boards`, `openclaw`.
- **Motores de agente:** `claude`, `codex`, `soul`, `hands`, `codewhale`, `hermes`, `omp`, `opencode`, `openclaude`, `qwen`, `grok`, `crush`, `aider`, e os condutores `conductor-*`.
- **Docs que já existem (só com o clone):** `docs/channels/`, `docs/for-agents/`, `docs/remote/`.
