# Como fazer uma guia (um tipo de painel)

> Os caminhos de código citados aqui (`app/`, `src/`, `extensions/`, `test/`, `docs/`) são do repositório do tether: só com o clone. Sem ele, use a API e as regras, e não procure os arquivos.

Leia antes de criar ou mudar um tipo de guia. O contrato vive em `app/renderer/pane-tab-rules.ts`.

## 1. A regra

O núcleo desenha TODA aba (`app/renderer/pane-tab.ts`, o visual em `app/renderer/tab.css`). O tipo só declara dados e ações em `PaneType.tab` e nunca devolve elemento, classe nem cor. A regra existe por causa do que acontecia antes: cada guia nova inventava a própria aparência, porque nada obrigava a usar o componente comum. Agora toda aba tem a mesma altura, forma, menu, emblema e atenção, e a guia nova já nasce certa.

## 2. Passo a passo para um tipo novo

1. **Manifesto** (`contributes.paneTypes`, um `PaneTypeContribution`): `id`, `idPrefix`, `component`, `tabComponent`, `optionsOf` (e `placement: 'main-area'` se couber) e `remote`, obrigatório: como a guia chega ao app remoto (`'item'` para conteúdo sem geometria, `'pc-only'` para o que precisa da tela do PC, `'chat'` para sala; ver `RemoteUse` em `extensions/types.ts` e a seção 26 de [core.md](./core.md)). Esses nomes ficam salvos no `layout.json` da pessoa e NUNCA mudam.
2. **`ui.panes.register`** com o layout do manifesto, `hasSlot`, `icon` (um `IconName` de `icons.ts`), `create` (o conteúdo, um `IContentRenderer`) e `has`.
3. **`tab`** só se precisar de algo além do padrão (o ícone do tipo, o título do painel e o × "Fechar").

Mínimo (a aba sai pronta):

```ts
// manifest.ts
export const MEMO_LAYOUT: PaneTypeContribution = {
  id: 'memo', placement: 'main-area', idPrefix: 'memo:', component: 'memo', tabComponent: 'memo-tab', remote: 'item',
  optionsOf: p => ({ id: p.id, component: 'memo', tabComponent: 'memo-tab', title: p.title ?? 'Memo', params: p.params ?? {} }),
}
// renderer.ts
ui.panes.register({ ...MEMO_LAYOUT, hasSlot: false, icon: 'note-pencil', create: () => new MemoView(), has: id => open.has(id) })
```

Completo (título, dica, marcas, repintura, ×, renomear):

```ts
function memoTab(memos: Memos): PaneTabSpec {   // tipos de app/renderer/ext-api.ts
  return {
    describe: pane => ({                         // leitura pura e barata: roda a cada repintura
      title: memos.titleOf(pane.id),
      tooltip: 'Memo: ' + memos.titleOf(pane.id),
      marks: [
        ...(memos.dirty(pane.id) ? [{ kind: 'saving' } as const] : []),
        ...(memos.pending(pane.id) > 0 ? [{ kind: 'count', count: memos.pending(pane.id), tip: 'Pedidos esperam por você' } as const] : []),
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
// ui.panes.register({ ...MEMO_LAYOUT, hasSlot: false, icon: 'note-pencil', create: ..., has: ..., tab: memoTab(memos) })
```

Exemplos reais: `extensions/efforts/renderer/tabs.ts` (simples e fixada), `extensions/channels/renderer/channel-tab-rules.ts` com `local-panes.ts` (marcas), `extensions/browser/renderer/web-tab.ts` (imagem, dono, estado).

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

Não refaça nada disto: menu de clique direito (`showTabMenu`), ×, Alt+clique (prévia), emblema da pessoa e das extensões, selo de atenção (inclusive `routed` e `busy`), o "+N" da faixa, arrastar, nomes acessíveis (`aria-label` nas marcas e no ×), campo de renomear (Enter, Esc, sair salva) e não redesenhar sem mudança: cada escrita no DOM é pulada se o plano é igual, porque a faixa mede todas as abas de novo a cada registro do observador.

## 5. Repintar e dar foco

- Repinte pelo `onDidChange` do tipo (o núcleo assina e solta) ou, de fora, por `ui.panes.refreshTab(paneId)`. Título e params do painel repintam sozinhos.
- Foco ao ativar: no `init` do conteúdo, `followActive(params.api, () => this.focus())` (`app/renderer/focus-follow.ts`). Para um foco avulso, `focusIfStillActive(api, focus)`. Os dois esperam o próximo quadro, confirmam que o painel ainda é o ativo e não tiram o teclado do campo de renomear da aba (`mayAutoFocus`); sem isso a pessoa digita o nome e o foco foge para o conteúdo. Não chame `.focus()` direto numa ativação.
- Outras ações de `ui.panes`: `startRename(id)`, `showTabMenu(id, x, y)`, `close(id)`, `setEmblem(id, emblem)`, `attention(id)` (pulso que chama o olho para a aba).

## 6. Precisa de algo que não existe?

Acrescente uma opção ao contrato em `pane-tab-rules.ts`: dado e ação, desenhada no núcleo (`pane-tab.ts`, `tab.css`), útil a todos os tipos, com teste unitário. Nunca faça DOM, classe ou CSS de aba na extensão, nem regra por tipo (`[data-pane-type]`).

Barra de ações, menu ⋯, alfinete e estrela de uma guia: [barras-e-menus.md](./barras-e-menus.md) (toda barra de guia passa o menu da guia em `tabRows`).

## 7. O que o teste barra

`node --test test/unit/arch.pane-tab.test.ts` (roda também em `npm test`). Barra: (A) desenhar aba fora de `pane-tab.ts`; (B) extensão que nomeia ou muda a aba (`tether-tab`, `dv-tab`, `.tab-*`, `data-pane-type`); (C) elemento, estilo, HTML ou cor livre no contrato (ações são funções e continuam valendo); (D) CSS de extensão que alcança a aba; (E) CSS do núcleo que estiliza a aba por tipo; (F) `PaneType` com outro jeito de dar aba que não seja `tab`. A mensagem de falha diz o conserto.

Prova por imagem: `test/e2e/app.tab-gallery.test.ts` abre os tipos lado a lado e mede cada aba contra a do terminal. Um tipo novo precisa entrar ali. Rode só ele: `node --test test/e2e/app.tab-gallery.test.ts`.

## 8. Antes de entregar

- [ ] `component`, `tabComponent`, prefixo e `optionsOf` são fixos (novos e estáveis, ou intactos se o tipo já existia).
- [ ] O tipo não cria elemento, classe nem CSS de aba; só `icon` e, se preciso, `tab`.
- [ ] `describe` é puro e barato; o que muda por fora avisa por `onDidChange` ou `refreshTab`.
- [ ] As marcas que pedem `tip` o trazem em português (as outras ganham o nome do núcleo); textos da tela em português, código em inglês.
- [ ] O × tem `label` que diz o que fecha; guia fixa tem `fixed.tip`.
- [ ] Foco automático passa por `followActive` ou `focusIfStillActive`.
- [ ] Passam `npm run typecheck`, os unitários do que você tocou e `node --test test/unit/arch.pane-tab.test.ts`; `npm run app:typecheck` não ganha erro novo.
- [ ] O tipo entrou em `test/e2e/app.tab-gallery.test.ts`.
