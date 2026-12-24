# Como fazer uma guia (um tipo de painel)

Leia antes de criar ou mudar um tipo de guia. O contrato são os tipos `PaneTypeContribution` (no manifesto), `PaneType` e `PaneTabSpec` (na janela), em [api/tether-ext.d.ts](./api/tether-ext.d.ts).

## 1. A regra

O núcleo desenha TODA aba. O tipo só declara dados e ações em `PaneType.tab` e nunca devolve elemento, classe nem cor. Assim toda aba tem a mesma altura, forma, menu, emblema e atenção, e a guia nova já nasce certa.

## 2. Passo a passo para um tipo novo

1. **Manifesto** (`contributes.paneTypes`): `id`, `idPrefix`, `component`, `tabComponent` (e `placement: 'main-area'` se ela só couber numa mesa) e `remote`, obrigatório: como a guia chega ao app remoto (`'item'` para conteúdo sem geometria, `'pc-only'` para o que precisa da tela do PC, `'chat'` para sala; ver a seção 26 de [core.md](./core.md)). `id`, `component` e `tabComponent` são o id da extensão ou começam por ele e um hífen; `idPrefix` é igual, com dois-pontos no fim. Esses nomes ficam salvos no layout da pessoa e NUNCA mudam.
2. **`ui.panes.register`** com os mesmos nomes do manifesto, `optionsOf`, `hasSlot: false`, `icon` (um `IconName`), `create` (o conteúdo, um `IContentRenderer`), `has` e `work` (o que se perde ao fechar: `{ none: 'por quê' }` quando nada, `'content'` quando há texto digitado; sem `work`, o tether sempre pergunta).
3. **`tab`** só se precisar de algo além do padrão (o ícone do tipo, o título do painel e o × "Fechar").
4. **Um comando que abre a guia,** com `ui.panes.open(optionsOf({ id }))`.

Mínimo, para uma extensão de id `memo` (a aba sai pronta):

```json
"contributes": {
  "commands": [{ "command": "memo.open", "title": "Abrir o memo", "category": "Memo", "icon": "note-pencil" }],
  "paneTypes": [{ "id": "memo", "idPrefix": "memo:", "component": "memo", "tabComponent": "memo-tab", "placement": "main-area", "remote": "pc-only" }]
}
```

```js
// renderer.js
const MEMO = { id: 'memo', idPrefix: 'memo:', component: 'memo', tabComponent: 'memo-tab', placement: 'main-area', remote: 'pc-only' }
const optionsOf = p => ({ id: p.id, component: 'memo', tabComponent: 'memo-tab', title: p.title ?? 'Memo', params: p.params ?? {} })
const live = new Set()

export function activate(ui) {
  const create = () => {
    const element = document.createElement('div')
    element.textContent = 'Olá'
    let id = ''
    return { element, init: p => { id = p.api.id; live.add(id) }, dispose: () => { live.delete(id) } }
  }
  return [
    ui.panes.register({ ...MEMO, optionsOf, hasSlot: false, icon: 'note-pencil', work: { none: 'só um texto fixo' }, create, has: id => live.has(id) }),
    ui.commands.registerCommand('memo.open', () => { ui.panes.open(optionsOf({ id: 'memo:1' })) }),
  ]
}
```

Uma aba completa (título, dica, marcas, repintura, ×, renomear), em que `memos` é o seu estado:

```js
/** @returns {PaneTabSpec} */
function memoTab(memos) {
  return {
    describe: pane => ({                         // leitura pura e barata: roda a cada repintura
      title: memos.titleOf(pane.id),
      tooltip: 'Memo: ' + memos.titleOf(pane.id),
      marks: [
        ...(memos.dirty(pane.id) ? [{ kind: 'saving' }] : []),
        ...(memos.pending(pane.id) > 0 ? [{ kind: 'count', count: memos.pending(pane.id), tip: 'Pedidos esperam por você' }] : []),
      ],
    }),
    onDidChange: (_id, changed) => memos.onDidChange(changed),   // devolve um Disposable; o núcleo o solta com a aba
    close: { label: 'Fechar memo', run: id => { memos.closeNow(id) } },
    rename: {
      begin: id => ({ value: memos.titleOf(id), aria: 'Nome do memo', placeholder: 'Memo' }),   // undefined: não agora
      commit: (id, value) => { memos.rename(id, value) },   // chega o texto aparado, só se mudou
    },
  }
}
// no registro: ui.panes.register({ ...MEMO, …, tab: memoTab(memos) })
```

## 3. O que o tipo declara

| Campo | O que faz | Padrão |
|---|---|---|
| `icon` | ícone desta aba (no `describe`) | `PaneType.icon` |
| `image` | imagem no lugar do ícone (favicon); o ícone cobre a que não carrega | nenhuma |
| `title` | texto da aba | título do painel, ou o id |
| `tooltip` | dica; as linhas de atenção vêm depois | o título |
| `muted` | ícone e título apagados (painel vazio) | falso |
| `fixed: { tip }` | guia que fica: alfinete com a dica, sem × | solta, com × |
| `status: { kind, tip? }` | ponto antes do ×: `queued starting exited unconfirmed error asleep suspended loading acting` (`running` não mostra nada) | nenhum |
| `marks` | lista de marcas (tabela abaixo) | nenhuma |
| `repaintAt` | `Date.now()` em que a aba muda sozinha; o núcleo guarda o único relógio | nunca |
| `tab.close` | `{ label, aria?, run(id) }`: dica e ação do × | "Fechar", fecha o painel |
| `tab.rename` | `begin` e `commit`: duplo clique e F2 | sem renomear |
| `tab.onDidChange` | avisa quando o `describe` pode mudar | só título e params |

Marcas (uma de cada tipo; o núcleo escolhe lugar e ordem):

| `kind` | Use quando |
|---|---|
| `unsafe` | o agente roda sem pedir permissão (escudo) |
| `ronda` (`tip`) | a ronda do agente está ligada |
| `no-suspend` | a pessoa marcou "Não suspender"; guia que fica sem × é `fixed`, outra coisa |
| `owner` (`agent, name, engine, tip, ended?`) | um agente tem o painel (emblema ou letra, motor no canto) |
| `person` (`name, tip`) | a pessoa tem um painel de tipo que agentes também têm |
| `afar` (`afar`) | visto ou digitado de longe; o núcleo redesenha quando acaba |
| `unread` (`tip`) | algo que ninguém viu: anel sem número |
| `count` (`count, tip`) | quantas coisas esperam pela pessoa; zero não aparece; fala no lugar do selo laranja |
| `saving` | o que se digitou ainda não foi salvo |
| `process` (`state: live/idle/warn, tip`) | estado de um processo |

O olho do cartão de prévia (`lent`) é só do núcleo.

## 4. O que o núcleo já faz em toda aba

Não refaça nada disto: menu de clique direito, ×, Alt+clique (prévia), emblema da pessoa e das extensões, selo de atenção (inclusive `routed` e `busy`), o "+N" da faixa, arrastar, nomes acessíveis (`aria-label` nas marcas e no ×), campo de renomear (Enter, Esc, sair salva) e não redesenhar sem mudança: cada escrita no DOM é pulada se o plano é igual, porque a faixa mede todas as abas de novo a cada registro do observador.

## 5. Repintar e dar foco

- Repinte pelo `onDidChange` do tipo (o núcleo assina e solta) ou, de fora, por `ui.panes.refreshTab(paneId)`. Título e params do painel repintam sozinhos.
- O teclado vai ao conteúdo por `PaneType.focus(id)`. Se você der foco por conta própria quando a guia fica ativa ou quando algo termina de carregar, espere o próximo quadro (`requestAnimationFrame`), confirme que ela ainda é a ativa (`api.isActive`) e não tire o teclado de um campo em que a pessoa digita: sem isso ela escreve o nome da aba e o foco foge para o conteúdo.
- Outras ações de `ui.panes`: `startRename(id)`, `showTabMenu(id, x, y)`, `close(id)`, `setEmblem(id, emblem)`, `attention(id)` (pulso que chama o olho para a aba).

## 6. A barra de ações da guia

`ui.kit.actionBar` com `tabRows: () => ui.panes.tabMenuEntries(paneId)`, para o ⋯ trazer também o menu da guia: [menu-e-barra-conceito.md](./menu-e-barra-conceito.md), seção 10.

## 7. Antes de entregar

- [ ] `id`, `component`, `tabComponent`, prefixo e `optionsOf` são fixos (novos e estáveis, ou intactos se o tipo já existia).
- [ ] O tipo não cria elemento, classe nem CSS de aba, e não estiliza a aba do tether; só `icon` e, se preciso, `tab`.
- [ ] `describe` é puro e barato; o que muda por fora avisa por `onDidChange` ou `refreshTab`.
- [ ] As marcas que pedem `tip` o trazem em português (as outras ganham o nome do núcleo); textos da tela em português, código em inglês.
- [ ] O × tem `label` que diz o que fecha; guia fixa tem `fixed.tip`.
- [ ] O foco automático segue a seção 5.
- [ ] `work` diz a verdade sobre o que se perde ao fechar.
