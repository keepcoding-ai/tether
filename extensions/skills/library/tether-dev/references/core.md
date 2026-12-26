# O que o núcleo do tether oferece

Este é o mapa do que existe com **zero extensões ativas**: o que você tem à mão antes de escrever uma linha. Leia ao planejar. Não descreve as extensões que vêm com o tether; os nomes delas estão na última seção.

Cada item diz **o que é** e **como se usa** (a API). Os tipos completos, com os comentários de cada membro, estão em [api/tether-ext.d.ts](./api/tether-ext.d.ts): procure lá pelo nome. Uma extensão recebe a API por três portas, uma por processo:

- **renderer** (a janela): `activate(ui: TetherUi)`. Abaixo, `ui.*`.
- **main** (o app, no Electron): `activate(api: TetherMain)`. Abaixo, `main.*`.
- **daemon** (o tetherd): `activate(api: TetherDaemon)`. Abaixo, `daemon.*`.

O que o núcleo precisa saber antes de ativar a extensão vai como dado no manifesto (`ExtensionManifest.contributes`), no molde do `contributes` do VS Code.

**Pergunta de planejamento:** a feature nova tem comando na paleta? atalho? configuração? linha no menu ⋯ que a pessoa possa fixar? aviso ou pergunta à pessoa? verbo para os agentes? selo ou emblema? Cada uma dessas respostas está numa seção abaixo.

---

## 0. O próprio modelo de extensão

- **O que é:** uma pasta com o manifesto (`manifest.json`) e até três metades (`renderer.js`, `main.js`, `daemon.js`), cada uma com `activate(api)` que devolve os disposables do que registrou. O formato, um exemplo inteiro e os limites: [extensao-de-fora.md](./extensao-de-fora.md).
- **Como se usa:** `ExtensionManifest` (`id`, `hosts`, `requires`, `contributes`). Comunicação entre metades: `ui.ipc()` ↔ `main.ipc()` (janela e app); `ui.daemon.request` ↔ `daemon.requests.handle` e `daemon.events.emit` ↔ `ui.daemon.onEvent` (janela e tetherd).
- **Tela de extensões:** ligar, desligar, instalar de uma pasta, atualizar, voltar à versão anterior e tirar. Só a pessoa faz isso, em ≡ › Extensões.

## 1. Comandos e paleta de comandos

- **O que é:** toda ação do app é um comando com id estável (`pane.new`, `desk.next`), título, ícone e regra de disponibilidade (`when`). A paleta (Ctrl+Shift+P), o menu ≡ e os atalhos leem o mesmo registro: uma ação, um lugar.
- **Como se usa:** declarar em `contributes.commands` (`CommandContribution`: `command`, `title`, `category` = grupo da paleta, `icon`, `when`, `keepKeyWhenUnavailable`, `ignoreRepeat`; `scope: 'house'` no que não age em nada de uma mesa, e `targets` para os campos da entrada que nomeiam um painel ou uma mesa) e dar o handler no `activate` com `ui.commands.register(...)` / `ui.commands.registerCommand(id, run)`. Rodar: `ui.commands.run(id, arg)`. Um modo próprio da caixa (texto sem `>`, como o Ctrl+P): `ui.palette.registerMode(provider)` e `ui.palette.showMode()`. A expressão `when` usa as chaves do núcleo (`focus`, `pane`, `paneType`, `desks`, `drawerOpen`…).
- **Se a feature tem ação, ela tem comando** e, com ele, entrada na paleta.

## 2. Atalhos de teclado (área de atalhos)

- **O que é:** a tabela única de teclas, por id de comando; sequências de uma ou duas teclas (estilo VS Code); escopo `window`, `terminal` ou `note`. A pessoa sobrescreve em `<TETHER_HOME>/keybindings.json`.
- **Como se usa:** `contributes.keybindings` (`KeybindingContribution`: `key`, `command`, `where`, `literal`). Teclas fixas que não se rebatem: `ui.keybindings.fixedBindings(provider)`. Leitura da tabela e do arquivo: `ui.keybindings.table()`, `.commands()`, `.defaults()`, `.file()`, `.onDidChangeFile`.

## 3. Configuração (área de configuração)

- **O que é:** `settings.json` com um registro de esquemas (do VS Code): as chaves do núcleo (`theme`, `ui.*`, `notifications.os`…) e as de cada extensão em `extensions.<id>.<chave>`. O main é o único escritor; valor inválido é recusado.
- **Como se usa:** declarar em `contributes.settings` (`SettingSchema`: tipo, default, título, descrição). Ler e gravar o próprio: `ui.settings.get/set/onChange` (renderer), `main.settings` (main), `daemon.settings.get(key)` e, desde a API 1.23, `daemon.settings.onDidChange(listener)` (daemon; avisa que alguma configuração mudou, de quem quer que seja: releia a sua e compare). Todas as chaves, como a página de configuração as vê: `ui.configuration.all/set/reset/onDidChange/reveal`. Um interruptor do menu ⋯ ligado a uma configuração: `MenuItemContribution.toggled` ou `ContextMenuItem.control`.

## 4. Menus e barras: menu ⋯, alfinete e estrela

- **O que é:** cada superfície (guia, mesa, prancheta, link…) tem um menu de linhas com id estável. A pessoa marca cada linha: **alfinete** (fixa a linha na barra da superfície, como ícone, ícone+texto ou destaque), **estrela** (favorita) ou esconder. A barra de uma coisa é a faixa de alfinetes do seu menu, mais o "⋮"/"⋯" que abre o menu inteiro. Sem espaço, os alfinetes perdem o texto e depois saem. Nos menus de link, a estrela escolhe a ação do clique simples.
- **Como se usa:** linhas `ContextMenuItem` (`id` estável `<ext>.<verbo>`, `icon`, `label`, `run`, `pin` = `'icon' | 'primary' | 'highlight'` como padrão do app, `slot` para pares Pausar↔Retomar, `group`, `children` para submenu, `control` para interruptor, `dynamic` para linha que não aceita marca, `sameAs` para ocupar o lugar de uma ação do núcleo). Contribuir para o menu da guia: `ui.panes.tabMenu(provider)` e, na guia de agente, `ui.agents.tabMenu(provider)`; para o da mesa: `ui.desks.menu(provider)`; para o menu ≡ do app: `contributes.menus.app` (`MenuItemContribution`) ou `ui.menus.app(item)`. Abrir um menu numa superfície própria, com marcas: `ui.menus.context(x, y, rows, opener, { menu: '<id da superfície>', strip, preset, label })`.
- **Conceito delicado:** linha sem id estável perde as marcas da pessoa; não duplique uma ação do núcleo (use `sameAs`). Doc: [menu-e-barra-conceito.md](./menu-e-barra-conceito.md) (o conceito, quando usar cada um e como ligar pela API).

## 5. Aviso à pessoa: toast, notificação do sistema, sino, bandeja

- **O que é:** quatro canais, do leve ao insistente.
  - **Toast:** aviso curto num cartão no canto da janela, com no máximo uma ação ("Desfazer", "Ver"). Vários ao mesmo tempo formam o carrossel ‹ n/m › (nunca uma pilha), cada um com o seu relógio, que só corre enquanto é o cartão à vista.
  - **Aviso de agente:** o agente avisa a pessoa com `person_notify`, no mesmo cartão e carrossel; não espera, e o desfecho de um aviso com botões volta a ele como aviso no canal dele.
  - **Notificação do sistema** (toast do Windows): para quando a pessoa está fora do tether; respeita o mudo do sino.
  - **Sino** (barra de cima): histórico recente de atenção e o nível das notificações (`notifications.os`).
  - **Aviso da bandeja** (main): um aviso pendurado no ícone da bandeja, até ser resolvido.
- **Como se usa:** `ui.toast.show({ text, ms, action })` (cai no carrossel do cartão; sem elemento nem timer em repouso); `ui.osToast.show({ title, body, target })` e `ui.osToast.onOpen(kind, handler)`; `main.notices.raise({ slotId, message })` (devolve o handle que resolve).

## 6. Perguntar à pessoa

- **O que é:** o diálogo do app, modal, de estrutura fixa: situação (ícone, título, mensagem), contexto (qual painel, qual estado), escolhas como cartões coloridos pelo tom, lembrar a resposta, cancelar. Enter nunca escolhe o destrutivo. Também os seletores (lista, dois passos, vários).
- **Como se usa:** `ui.dialogs.ask(spec: DialogSpec)` → `DialogAnswer` (`situation`, `tone`, `icon`, `title`, `message`, `context`, `image`, `options`, `choices`, `defaultChoice`). Escolher de uma lista: `ui.pick.list(spec)`, `ui.pick.steps(first, second)`, `ui.pick.many(spec)`. Pasta: `ui.folders.pickFolder()`.
- **Caixa rica do seletor** (opcional, em `list`, `steps` e `many`): `PickSpec.tags` (`PickTag`: `id`, `label`, `group`) desenha chips de filtro sob a busca, e a linha diz a quais responde em `PickItem.tags` (OU dentro do grupo, E entre grupos, junto com o texto). Lista longa (80 linhas ou mais) é desenhada em linhas virtuais: só a janela à vista mais uma folga, todas da mesma altura, títulos de grupo inclusive; ↑/↓, PageUp/PageDown, Home/End, Espaço e Enter seguem iguais, as marcas sobrevivem ao filtro e à rolagem. `PickSpec.page({ query, tags, cursor })` → `{ items, next }` traz as linhas em páginas: a próxima perto do fim, um pedido por vez, e texto ou chip novo recomeça e descarta a resposta velha. Menu da linha (opcional): `PickSpec.rowMenu(item, at?)` → `ContextMenuRow[]` (e `rowMenuSurface`) desenha a barra de ações do app no fim de cada linha que tem linhas de menu: os fixados da superfície e o "⋯", que abre o menu sem a faixa; o botão direito na linha, Shift+F10 e a tecla de menu na linha do cursor abrem o menu completo, com a faixa, dentro da caixa. Só as linhas à vista têm barra. Escolher uma linha ou apertar um fixado fecha a caixa (responde como fechada) e então roda a ação, e Esc fecha só o menu. `rowInPlace(id)` diz quais fixados agem com a caixa aberta (os que ligam e desligam), e `onDidChange` avisa que o que as linhas mostram mudou: a caixa relê as páginas já lidas sem perder texto, marcas nem rolagem. Sem `rowMenu` nada muda.
- **Pergunta de agente:** o agente pergunta com `person_ask` (não espera: devolve um `id`; a resposta, a recusa, o texto da pessoa ou o descarte voltam depois como aviso no canal dele). É um pedido pendente que nunca expira, no mesmo cartão e carrossel do aviso, com opções ou ações, "Recusar" e "Ampliar" (em toda pergunta, com ou sem opções avançadas). No cartão ampliado, a linha "Responder com outra coisa…" vira uma caixa: o texto (até 2000 caracteres) fecha o pedido como `replied`, que não é aprovação nem recusa; só `answered` concede algo, e quem usa `person.ask` entrega o `text` ao agente. Fila em memória no daemon, no máximo 3 itens abertos por agente.
- **Pedido da guia:** quando uma guia precisa da pessoa, o pedido se encaixa no topo dela; com a guia fora da vista, vai ao cartão do canto. O estado da guia fica no selo do cabeçalho.
- **Como se usa (pedido da guia):** `ui.panes.setRequests(paneId, requests: PaneRequest[])` troca os pedidos desta extensão na guia, de qualquer tipo (`id`, `from` = slot do agente que pede, `text`, `deadline`, `actions`, uma delas `primary`); lista vazia tira. O núcleo desenha um cartão só, com ‹ n/m › (primeiro o prazo mais curto, depois o mais antigo), que empurra o conteúdo para baixo; "recolher" ou Esc o dobra num selo do cabeçalho, sem responder. Clicar numa ação só roda o `run` dela: quem pediu é que tira o pedido. O prazo é só mostrado: quem pediu decide o que acontece no fim. O que só diz como a guia está não é pedido: vai no selo do cabeçalho (`setHeadItem`, seção 17). Comando "Ir ao pedido da guia" (`pane.request`) leva o teclado a ele. `ui.panes.setBanner` é a forma antiga, de um pedido só, e desenha o mesmo cartão.

## 7. Guia (aba, tipo de guia)

- **O que é:** um painel com aba. O núcleo desenha toda aba (título, renomear, emblema, marcas, menu ⋯, ⤢ "Espiar"); o tipo só diz o que é e o que mostra. Tipos do núcleo: terminal (shell), guia vazia (o seletor), prévias e telas de sistema.
- **Como se usa:** declarar a identidade em `contributes.paneTypes` (`PaneTypeContribution`: `id`, `idPrefix`, `component`, `tabComponent`, `optionsOf`, `owns`, `placement` e `remote`, obrigatório: como a guia chega ao app remoto, seção 26) e registrar o lado vivo com `ui.panes.register(type: PaneType)`. Abrir, achar, focar, mover: `ui.panes.open/openOnDesk/find/focus/reveal/moveToDesk/close/rename/all/describe/onDidChangeActive`. Abrir arquivo por tipo: `ui.openers.register(opener)` e `ui.openers.open(path)`. Item no seletor "Novo painel": `contributes.chooser` + `ui.chooser.resolve(itemId, fn)`. Linhas na busca do alto, num grupo abaixo das guias: `ui.search.source({ label, noun, items(query), remote?, open(id) })` (`remote`: perguntado quando a digitação para; uma linha com o `paneId` de uma guia já listada não se repete).
- **Doc:** [como-fazer-uma-guia.md](./como-fazer-uma-guia.md) (obrigatório antes de criar ou mudar um tipo).

## 8. Quadro

- **O que é:** a célula de uma mesa ou de uma prancheta: um grupo de guias com sua faixa de abas (o dockview de cada célula). A mesa divide-se em quadros; o "+" nas bordas cria quadro novo.
- **Como se usa:** posição ao abrir guia (`ui.panes.open(options, { target, reference })`); comandos do núcleo `pane.go.*`, "Novo quadro vazio à direita". Pranchetas com quadros: `PadContribution.frames: true` e `ui.pads.frames(host)`; a árvore de quadros da prancheta do painel: `ui.pads.panelFrames`.

## 9. Mesa

- **O que é:** um espaço de trabalho inteiro (uma área de quadros), numerada e com cor, na fila da pessoa. Pode hibernar e acordar. Há ainda as **mesas de sistema** (fora da fila, com pílula própria) e a **gaveta** (⚡, Ctrl+`), uma mesa que abre por cima.
- **Como se usa:** `ui.desks.list/activeId/tree/create/rename/recolor/close/reveal/hibernate/wake/onDidChange`; menu da mesa `ui.desks.menu(provider)`; selo `ui.desks.setSeal(deskId, seal)`. Mesa de sistema: `contributes.systemDesks` (`SystemDeskContribution`) + `ui.systemDesks.addPane/setBadge/setEmptyState/setNewTab/toggle`. Pílula que leva a uma guia: `contributes.panePills` + `ui.panePills.toggle`. No daemon: `daemon.desks.map/deskOf/requestPane/placeForAgent`.

## 10. Pranchetas (pads das barras laterais)

- **O que é:** painéis das duas barras laterais, cada um com ícone na faixa, estado salvo e escopo `global`, `desk` (uma por mesa) ou `panel` (uma por painel em foco).
- **Como se usa:** `contributes.pads` (`PadContribution`: `id`, `title`, `icon`, `defaultSide`, `scope`, `frames`, `order`) + `ui.pads.register(type: PadType)` (o `create(host: PadHost)` devolve um `PadView`); `ui.pads.open(id)`, `ui.pads.setBadge(id, badge)`.
- **Doc:** [como-fazer-uma-prancheta.md](./como-fazer-uma-prancheta.md), [pranchetas-de-gestao.md](./pranchetas-de-gestao.md).
- **Quadros em prancheta:** o motor (`PadContribution.frames`) é núcleo; quais pranchetas o usam é de extensão.

## 11. Espiar (⤢) e prévias

- **Espiar:** cartão grande por cima, sem trocar de mesa, com a guia viva emprestada; Esc fecha. `ui.panes.peekPane(id, opts)`, `ui.panes.peekNew(typeId, spec)`, `ui.panes.peekScreen(typeId)`.
- **Prévias:** guias do núcleo para markdown, HTML e imagem (`md-preview`, `html-preview`, `image-preview`), e a prévia de link ao passar o mouse.

## 12. Links (`tether://` e links no texto)

- **O que é:** endereço de um lugar do app que qualquer um segue de qualquer lugar (o sistema operacional entrega ao tether, que traz a janela e revela o lugar): `tether://tab/<id>`, `tether://channel/<id>` e outros. Também caminhos e URLs viram links no terminal, nas notas e em qualquer texto, com menu de link.
- **Como se usa:** `ui.links.follow(target)`, `ui.links.element(target)`, `ui.links.linkify(text)`, `ui.links.showMenu(...)`, `ui.links.resolvePath(...)`; um tipo novo de alvo (ex.: id de frente `e_…`): `ui.links.registerKind(kind, handler)`. Copiar o link de uma guia: `ui.panes.copyLink(id)`. CLI: `tether link`, `tether focus`.

## 13. Verbos para agentes (VerbContribution) e a porta MCP

- **O que é:** um verbo registrado uma vez sai em dois lugares: na CLI (`tether <ns> <nome>`) e como ferramenta do servidor MCP `tether`, um por slot. O handler roda no tetherd e sabe quem chamou (`VerbCaller`: `slotId`, `via`, `proven`). A mesma porta entrega mensagens ao agente "por dentro" (canal).
- **Como se usa:** `daemon.verbs.register(verb: VerbContribution)` (`ns`, `name`, `description`, `help`, `input` em JSON Schema, `outputSchema`, `positional`, `exits: ['mcp' | 'cli']`, `run`); instruções do servidor: `daemon.verbs.instructions(text)`. Entregar mensagem: `daemon.delivery.enable()` e `daemon.delivery.deliver(slotId, msg)`.
- **Os verbos em si** vêm de extensões; com zero extensões a porta existe e não oferece verbo nenhum além dos `person_*` da seção 5 e 6.

## 14. Agentes e skills entregues a eles

- **Agentes:** com zero extensões só há shell: o núcleo não abre agente de IA sozinho. Cada motor de IA é uma extensão do próprio tether, e uma extensão de fora não acrescenta motor. O que ela tem é a leitura (`ui.agents.list/get/nameOf/onDidChange/focus`) e o plano de lançamento (`daemon.launch.use(middleware)`), que muda o que o agente recebe ao nascer.
- **Skills:** instruções escritas uma vez (`SKILL.md` com `name`, `description`, `agents:` e `extension:`), entregues a todo agente que o tether lança, no formato de cada CLI (plugin `tether` no Claude, pasta compartilhada no Soul, prompt do sistema nos outros). Uma skill com `extension: <id>` só vai enquanto a extensão está ativa. A biblioteca de skills é de extensão.

## 15. CLI `tether`

- **O que é:** cliente do tetherd, em português, com códigos de saída 0/1/2. Comandos do núcleo: `ls`, `show`, `new`, `open`, `add`, `attach`, `stop`, `restart`, `rm`, `rename`, `set`, `edit`, `status`, `focus`, `link`, `context`, `usage`, `trace`, `doctor`, `daemon`, `proc`, `profile`/`profiles`, `patrol`/`ronda` e todo verbo contribuído (`tether <ns> <nome>`).
- **Como se usa:** uma extensão põe comandos nela pelos verbos (seção 13).

## 16. Processos de fundo

- **O que é:** servidores, workers e loops que rodam fora do terminal do agente, sobrevivem ao painel, têm log limpo em disco, histórico, uso declarado com prazo e propósito, portas e problemas.
- **Como se usa:** `ui.procs.list/get/start/create/stop/restart/forget/use/release/info/ports/memory/attach/problems/onDidChange`; CLI `tether proc`.
- **Receitas de extensão:** `contributes.procRecipes` (`ProcRecipeContribution`: `id`, `label`, `command`, `args`, `env`, `cwd`, `port`, `lease`), dados com os marcadores `${port}` e `${home}`; o núcleo valida e guarda (`ui.procs.recipes/onDidChangeRecipes`), a prancheta Processos lista em "Receitas" e o processo só nasce no "Ligar" (`ui.procs.create(name, recipe, { lease })`).

## 17. Emblema

- **O que é:** um ícone com cor no chip da aba; a biblioteca vive no `layout.json` (os embutidos e os da pessoa), e a aba guarda só o id. O emblema e a cor de um agente moram no slot e sobrevivem à aba.
- **Como se usa:** `ui.panes.setEmblem(paneId, emblem: TabEmblem)` / `setEmblems`, `ui.panes.emblems`, `ui.panes.personEmblem`, `ui.panes.emblemMenu`; linha colorida da aba: `ui.panes.setTabLine`; item no cabeçalho: `ui.panes.setHeadItem` (na barra de status do terminal, que pode estar recolhida; com `pinned: true`, no fim da tira de abas, à vista enquanto a guia é a da frente: para o estado que a pessoa não pode deixar de notar).

## 18. Atenção e selos

- **O que é:** a atenção de uma guia (`done` = terminou o turno, `waiting` = espera a pessoa), que acende o selo da aba e, fora da janela, vira notificação. Uma extensão pode pôr selos próprios em qualquer guia (somem quando a guia é vista, ou só quando o dono resolve, se `sticky`), contadores nas pranchetas e pílulas, e selo na mesa. No daemon, a atenção de um slot pode ser desviada para outro agente (o dono) em vez da pessoa.
- **Como se usa:** `ui.attention.raise(opts: AttentionRaise)` → `AttentionHandle`; `ui.panes.attention(id)`; `ui.pads.setBadge`, `ui.systemDesks.setBadge`, `ui.desks.setSeal`; `ui.panes.slotFacts(paneId)`. No daemon: `daemon.attention.route/unroute/seen/signal`.
- **Estado único da guia:** cada guia está em um estado: `waiting` ("espera você"), `busy`, `idle` ("livre", com as marcas "terminou" e "encerrado"), `suspended` ("suspenso": suspensa para poupar recursos, processo parado, volta ao ser usada; pausa âmbar no seletor) e `asleep` ("hibernando"). `ui.desks.tree()` traz `suspended` em cada guia; a Regência tem um filtro por estado.

## 19. Ícones de status da barra de cima

- **O que é:** um ícone por status à esquerda do ícone de conexão, com contador opcional, dica e um popover que a extensão preenche.
- **Como se usa:** `contributes.status` (`StatusContribution`) + `ui.status.register(item)` → `StatusHandle`.

## 20. Ronda, hibernar e suspender

- **Ronda:** o cutucão periódico de um agente ocioso. `ui.agents.setRonda/offRonda`; CLI `tether patrol`.
- **Hibernar:** a guia ou a mesa dorme de propósito e só volta com "acordar". `ui.panes.hibernate`, `ui.desks.hibernate/wake`.
- **Suspender:** o app para o processo de um agente ocioso e o retoma sozinho quando algo o usa. `ui.panes.suspend`.
- **Pôr para dormir sem o app:** `daemon.slots.sleep(slotId, 'asleep' | 'suspended')` para o slot gravando a intenção (`want`) antes de matar o processo, o mesmo `stop` da hibernação e da suspensão do app, e funciona com o app fechado; o app aberto segue a intenção no layout. Recusa `with-user` (a pessoa está digitando na guia), `not-agent` (terminal) e `no-suspend` (suspender guia marcada "Não suspender"; hibernar segue permitido). O par é `daemon.slots.start`.

## 21. Sessões fechadas e reabrir

- **O que é:** o histórico do que se fechou, para reabrir no lugar ou numa mesa nova, e a busca nas sessões.
- **Como se usa:** `ui.sessions.closed/reopen/reopenInNewDesk/forget/hold/onDidChange`.

## 22. Pastas de projeto, perfis e hábitos

- **Pastas de projeto:** as pastas da janela (inferidas dos agentes e as fixadas). `ui.workspace.folders/open/togglePin/current/folderOf`, `ui.folders.recent/suggest/pickFolder/remember`.
- **Perfis de lançamento:** `profiles.json`. `ui.profiles.list/registerOption/edit`, `daemon.profiles.get/defaultFor/list`.
- **Hábitos:** onde a pessoa costuma pôr uma nota. `ui.habits.noteDestination/rememberNoteDestination`, `daemon.desks.habitsOf`.

## 23. Dados por objeto e superfícies nativas

- **Dados por objeto:** dados da extensão pendurados numa mesa ou guia, guardados pelo tetherd. `daemon.objects.set/onDidChange/onDidDrop`, espelho em `ui.objects` e `main.objects`.
- **Superfícies nativas:** uma view nativa do Electron (ex.: o navegador) colada a um elemento da guia. `main.surfaces` + `ui.surfaces.attach(surfaceId, el)`, `ui.surfaces.freezeWhile(reason)`.

## 24. Tema, ícones e marca

- **Tema:** claro/escuro e aparência do terminal. `ui.theme.scheme/onChange/appearance/onAppearance`. Cores só por token do tema.
- **Peças da interface:** `ui.kit` (`icon`, `setIcon`, `actionBar`, `select`, `sumWork`, `disposable`), as mesmas do app, para quem não pode importar o núcleo.
- **Ícones:** os nomes válidos de `icon` em todo manifest e menu.
- **Marca:** a identidade do produto, `ui`/`main`/`daemon` `.brand`.

## 25. Outras portas pequenas

- **Área de transferência e shell do sistema:** `ui.shell.writeClipboard/openPath/openExternal`, `main.shell.trash`.
- **Arquivos renomeados:** `ui.files.didRename/onDidRename`.
- **Disco no daemon:** `daemon.io` (a única porta de leitura e escrita de arquivo de uma extensão no daemon: texto e bytes; `writeBytes` com `was` não grava por cima do que outro programa mudou), `daemon.log`.
- **Contexto dos agentes:** `daemon.context` (quão cheia está a janela de cada slot).
- **Gancho de testes:** `ui.test.expose(name, value)`.

## 26. Uso remoto

- **O que é:** a declaração de como cada recurso chega ao app remoto (celular, tablet), feito de conversas e itens. `RemoteUse` tem quatro valores: `direct` (agente de terminal visto como conversa, o "Direto"), `chat` (sala onde agentes e a pessoa conversam), `item` (conteúdo sem geometria, que vira item no app) e `pc-only` (fica no PC: precisa da geometria da tela ou é do próprio PC). Os tipos do núcleo declaram `pc-only`: terminal (shell cru), guia vazia e a tela Extensões.
- **Como se usa:** todo tipo de guia responde em `PaneTypeContribution.remote` (obrigatório). O tipo que chega ao aparelho (`item` ou `chat`) também se nomeia: `remoteTitle`, o nome do tipo no plural como a pessoa lê na lista (Issues, Notas, Canais), e `remoteIcon`, nome Phosphor em kebab-case; `pc-only` dispensa os dois. O que não é tipo de guia vai em `contributes.remote` (`RemoteFeatureContribution`: `id`, `use`, `title`, `icon`).
- **O que está ligado:** `daemon.extensions.remoteCatalog()` devolve as entradas das extensões ligadas, fixas desde a ativação.

## 27. O que viaja entre máquinas

- **A pergunta que decide:** a pessoa espera ver isto noutra máquina? **Sim:** área sincronizada. **Não**, porque descreve a máquina (pid, janela, cache, log técnico, chave, porta, caminho absoluto): área local. Responda para cada dado que a feature guarda, antes de escolher onde gravar.
- **Como se guarda o que viaja:** uma pasta por extensão, um arquivo por coisa, identidade aleatória. O que duas máquinas mudam mora em arquivos diferentes, porque o mesmo arquivo mudado nas duas é sempre conflito, nunca junção por linhas; registro que só cresce tem um arquivo por máquina. Número curto (`#16`) só sai de um bloco reservado para esta máquina.
- **O que nunca viaja:** segredo em claro, campo com caminho absoluto e arquivo de mais de 95 MB (`too-big`). Referência a algo que ficou na outra máquina mostra "não existe nesta máquina".
- **O que viaja hoje:** perfis, configuração, atalhos, mesas, arranjo, painéis das mesas, hábitos e a pasta de cada extensão, pelo repositório git da pessoa. A guia tem o mesmo id nas duas máquinas; a mesa, não. O que a extensão guarda por `daemon.objects` (seção 23) fica nesta máquina.
- **Como se usa:** `daemon.synced`, a pasta da extensão que viaja (o anexo a chama de `api.synced`). Ler e gravar: `readText/tryReadText/readBytes/readdir/list/exists/write/appendLine/rm`; `write` com `was` não passa por cima do que a outra máquina escreveu; `writeNew` cria muitos arquivos de uma vez, o último da lista depois dos outros, e nunca muda um que existe. Gravar já pede a sincronização; o que chega vem por `onDidChange`, e ao ativar `list` diz o que mudou enquanto a extensão não ouvia. Para reservar algo entre as máquinas: `machine/connected/isSent/onDidSend`. Quando duas máquinas mudaram o mesmo arquivo, a que perdeu vê a sua versão por `conflicts/readLost` e a encerra com `settle`: a extensão mostra as duas, e a pessoa escolhe.
- **O que ainda não existe para extensões:** cifrar um campo. O anexo diz o que fazer enquanto isso.
- **Antes de guardar ou migrar qualquer dado, leia** [o-que-viaja-entre-maquinas.md](./o-que-viaja-entre-maquinas.md): formato das pastas, números, conflitos, migração, prova e armadilhas.

---

## Fora do núcleo (não é este inventário)

Só nomes: cada uma é uma extensão que vem com o tether, e a pessoa liga ou desliga. Para saber o que faz, use-a na tela.

- **Telas de sistema:** `keybindings-screen` (Atalhos de teclado), `settings-screen` (Configuração), `quick-actions` (Ações rápidas), `perf-screen`, `panel-pad-manager`, `frame-pads`.
- **Superfícies e dados da casa:** `channels`, `browser`, `computer`, `web-bridge`, `efforts`, `issues`, `regency`, `pause`, `explorer`, `search`, `note`, `sync`, `remote`, `quick-open`, `processes`, `context`, `skills`, `for-agents`, `boards`, `openclaw`.
- **Motores de agente:** `claude`, `codex`, `soul`, `hands`, `codewhale`, `hermes`, `omp`, `opencode`, `openclaude`, `qwen`, `grok`, `crush`, `aider`, e os condutores `conductor-*`.
