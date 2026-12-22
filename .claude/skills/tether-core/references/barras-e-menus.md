# Barras, menu ⋯, alfinete e estrela

Este doc mostra **como** uma barra de guia e o seu ⋯ ficam de acordo no código do tether. O conceito, e quando usar barra ou menu, está em [menu-e-barra-conceito.md](../../../../extensions/skills/library/tether-dev/references/menu-e-barra-conceito.md): leia-o primeiro. A regra é uma só, para todo tipo de guia: **a barra desenha os alfinetes contra a mesma lista que o ⋯ mostra**. Quando a barra e o ⋯ leem listas diferentes, um item fixado acende o alfinete e nunca vira botão.

## Onde mora

- A base pura (esquema, marcas, ordem de recolher): `app/shared/actions/`.
- O estado vivo: `app/renderer/menu-state.ts`. A árvore: `app/renderer/menu-tree.ts`.
- A barra: `app/renderer/action-bar.ts`. O menu do fixado: `app/renderer/pin-menu.ts`. As linhas com controle: `app/renderer/menu-control.ts`. O que uma extensão de fora recebe: `app/renderer/ext-kit.ts`.
- O editor "Ações rápidas…": `extensions/quick-actions/`.

## A barra

- `createActionBar` (`app/renderer/action-bar.ts`) é a única barra de ações. Ela recebe:
  - `entries()`: as linhas próprias da barra, que são linhas de menu (`ContextMenuEntry`) com `id`, `icon`, `label`, `run` e, se for o caso, `pin`;
  - `tabRows()`: o menu da guia, quando a barra é a barra de uma guia;
  - `surface`: a superfície em que as marcas da pessoa ficam gravadas;
  - `openMenu`: abre o ⋯ e o submenu de um grupo fixado.
- `barRowsOf(o)` (`app/renderer/bar-menu-rows.ts`) monta as linhas da barra: primeiro as próprias, depois as do menu da guia, por `barMenuRows`. Uma linha da guia com o mesmo `id` de uma linha própria aparece uma vez só, no lugar da própria. As linhas da guia entram **sem** o seu `pin`, exceto o Espiar (`tab.peek`).
- `barStrip(linhas, gravado, superfície)` resolve os alfinetes dessas linhas contra o que está gravado (`menuTree` + `stateFor`) e devolve `strip`, os botões a desenhar, e `preset`, os pré-fixados. Todo item fixado vira um botão com o ícone e o `run` da própria linha do menu.
- `ActionBar.preset()` devolve os pré-fixados que a barra resolveu no último `refresh`.
- `homes` leva o botão de um alfinete para outro lugar do mesmo cabeçalho, pelo id da linha. A issue usa isso para o sinal de copiar o link, ao lado do título: a linha `issues.copy-link` nasce fixada (`pin: 'icon'`), e soltar o alfinete tira o sinal. Linha, marcas, menu do alfinete e ⋯ continuam sendo os da barra.

## O menu ⋯

- **Cada guia tem um só ⋯ com o menu da guia.** É o ⋯ da barra da guia. Outro ⋯ na mesma guia, como o da navegação do navegador, lista só as próprias linhas.
- Numa barra com `tabRows`, o ⋯ chama `openMenu(x, y, opener, barRowsOf(o))`: o menu mostra exatamente as linhas da barra, na superfície da barra, sem a faixa (a barra é a faixa) e com `preset: true`.
- O cabeçalho do painel (`tab-strip.ts`) é a exceção de forma, não de regra. O ⋯ dele mostra o menu inteiro do painel (linhas iniciais do quadro, submenu da prancheta, bloco de identidade), mas recebe os pré-fixados da barra (`this.bar.preset()` → `MenuSurface.preset` em lista, em `main.ts`). Assim nada acende ali que a barra não desenhe.

## O alfinete

- **Onde grava:** no documento de marcas (`ui.menus` nas preferências, via `app/renderer/menu-state.ts`), por superfície: `menus[<superfície>].pins`, e `'*'` vale para todas. As superfícies são, por exemplo:
  - `ext:browser:bar`, `ext:browser:nav`;
  - `panel-status` (terminal e agente);
  - `pane-header`;
  - `ext:note:note-strip`, `ext:boards:board`, `ext:issues:issue`, `ext:issues:item`;
  - `ext:channels:pane-bar`.
- **O padrão:** enquanto a pessoa não gravou nada na superfície, valem os `pin` que as linhas declaram (`presetPins`). No menu da guia, só o **Espiar** fica fixado por padrão (na barra da issue não: `headTabRows`, em `extensions/issues/renderer/flip-rules.ts`, entrega a linha sem o alfinete, e ele fica no ⋯). **Link** (`pane.copy-link`) e **fechar** (`pane.close`, `tab.close`) não ficam, a não ser que sejam linhas próprias da barra (o link e o ✕ da barra do navegador).
- **O gravado prevalece:** os alfinetes gravados vêm primeiro, na ordem deles (`stateFor`: superfície, depois `'*'`), e depois os do padrão que a pessoa não tirou. O que ela tirou fica em `unpinned` e continua fora: se tirou o Espiar, ele não volta.
- O nível da superfície (`fixo`, `marcar`, `ajustar`, `completo`) decide se ela aceita alfinete. Sem alfinete, vale só o padrão.

## A estrela

- A estrela (`starred`, gravada por superfície como o alfinete) leva a linha para as **linhas rápidas no topo do próprio menu**, logo abaixo da faixa (`menu-tree.ts`: faixa, estrelas, corpo, ajustes, fechar).
- **Diferença:** o alfinete acrescenta um botão na barra (ou na faixa do menu de clique direito) e deixa a ação no seu lugar do menu; a estrela não cria botão e leva a ação para o alto do menu. A estrela não tem padrão declarado pelo tipo. As linhas de fechar só aceitam alfinete: nunca são ocultadas nem estreladas.

## Quem declara o quê

- **O tipo** declara as linhas próprias da barra, com `pin` quando quer um botão de fábrica, e as linhas do menu da sua guia (`tabMenu`), usando `sameAs` quando a linha é a forma dele de uma ação do núcleo (`pane.copy-link`, `pane.move`, `pane.rename`, `pane.close`).
- **O núcleo** monta o menu da guia: as linhas do tipo, Renomear…, a identidade, Espiar, Mover…, o link e o fechar. Ele também entrega esse menu como dados (`ui.panes.tabMenuEntries(paneId)`, `tabMenuRowsOf` em `main.ts`), guarda as marcas e desenha a barra.

## Um tipo novo de guia, com uma linha

Na barra da guia (`createActionBar`), passe o menu da guia:

```ts
tabRows: () => ui.panes.tabMenuEntries(paneId),
```

e deixe o `openMenu` mostrar `rows` quando vierem: `ui.menus.context(x, y, rows ?? <linhas>, opener, { menu, label, strip: false, preset: true })`. A barra passa a desenhar todo item que a pessoa fixar no ⋯, com o ícone e a ação da linha, e o Espiar aparece sem nada gravado. Se a barra nasce antes de a guia ser conhecida (antes do `init`), leia o `paneId` de forma preguiçosa e chame `bar.changed()` no `init` (como em `extensions/boards/renderer/board-pane.ts`).

## Uma lista de valores

Um menu que só escolhe um valor (as opções de um ajuste, como os chips do agente no Direto) não é uma superfície de ações: passe `{ menu, plain: true }` e as linhas saem como vieram, sem marcas, sem faixa de alfinetes e sem "Ações rápidas…". Com `above: true`, o `y` é a borda de cima de quem abriu e o menu abre para cima, deixando à vista o que está embaixo dele.

## Nunca

- A barra resolver os alfinetes contra uma lista diferente da que o ⋯ mostra.
- O ⋯ acender um pré-fixado que a barra não desenha. O ⋯ que lista outras linhas recebe o `preset()` da barra.
- Dois ⋯ com o menu da guia na mesma guia.
- Caso por tipo: toda barra de guia passa por `tabRows` → `barRowsOf` → `barStrip`. Nenhuma compõe à mão nem trata um tipo à parte.
- `refresh()` de barra fora de vista para algo que muda sem gesto: use `changed()`, que marca a barra como velha e só paga quando ela aparece. Cada leitura de `tabRows` monta o menu inteiro da guia.

## Os testes que barram isso

- `test/unit/app.guide-bar-pins.test.ts`: navegador, terminal, nota e canal. Prova que um item fixado vira botão com o ícone e o `run` da linha; que, sem nada gravado, aparecem o padrão próprio e o Espiar, e Link e fechar do menu da guia não; e que uma barra sem `tabRows` fica só com as próprias linhas. Também confere no código que a barra lê por `barRowsOf` e o ⋯ abre essas linhas, que toda barra de guia (navegador, terminal, quadro, issue, processo, canal) declara `tabRows`, e que a navegação do navegador lista só as próprias linhas.
- `test/unit/app.header-bar-pins.test.ts`: o cabeçalho do painel, com a faixa de verdade (`support/tab-strip-rig.ts`). Prova que um item fixado vira botão; que o Espiar aparece e Link e fechar não; e que o ⋯ entrega ao menu o `preset()` da barra, e que esse pré-fixado vence o `pin` das linhas.
- `test/unit/app.bar-pins.test.ts`: a faixa da nota, com o `NotePanel` de verdade (`support/note-panel-rig.ts`). Prova que Renomear… e Espiar fixados viram botões, que o ⋯ lista as mesmas linhas da barra, que o gravado vence o padrão e que as prévias HTML e de imagem usam `barMenuRows`.
- `test/unit/app.bar-menu-rows.test.ts`: a junção das linhas próprias com as da guia, uma vez cada `id`, no lugar da própria.
