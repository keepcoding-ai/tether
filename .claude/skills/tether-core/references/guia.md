# Uma guia, no código do tether

O contrato, as tabelas e as regras estão em [como-fazer-uma-guia.md](../../../../extensions/skills/library/tether-dev/references/como-fazer-uma-guia.md): leia primeiro. Aqui está o que só o repositório tem.

## O que muda numa extensão do repositório

- O contrato vive em `app/renderer/pane-tab-rules.ts`; a aba é desenhada em `app/renderer/pane-tab.ts`, com o visual em `app/renderer/tab.css`. `RemoteUse` está em `extensions/types.ts`.
- O manifesto é `manifest.ts`: exporte o layout (`PaneTypeContribution`, com `optionsOf`) e reuse-o no registro, em vez de repetir os nomes:

```ts
// manifest.ts
export const MEMO_LAYOUT: PaneTypeContribution = {
  id: 'memo', placement: 'main-area', idPrefix: 'memo:', component: 'memo', tabComponent: 'memo-tab', remote: 'item', remoteTitle: 'Memos', remoteIcon: 'note-pencil',
  optionsOf: p => ({ id: p.id, component: 'memo', tabComponent: 'memo-tab', title: p.title ?? 'Memo', params: p.params ?? {} }),
}
// renderer.ts
ui.panes.register({ ...MEMO_LAYOUT, hasSlot: false, icon: 'note-pencil', create: () => new MemoView(), has: id => open.has(id) })
```

- **Foco ao ativar:** no `init` do conteúdo, `followActive(params.api, () => this.focus())` (`app/renderer/focus-follow.ts`); para um foco avulso, `focusIfStillActive(api, focus)`. Os dois esperam o próximo quadro, confirmam que o painel ainda é o ativo e respeitam o campo de renomear (`mayAutoFocus`). Não chame `.focus()` direto numa ativação.
- **Exemplos reais:** `extensions/efforts/renderer/tabs.ts` (simples e fixada), `extensions/channels/renderer/channel-tab-rules.ts` com `local-panes.ts` (marcas), `extensions/browser/renderer/web-tab.ts` (imagem, dono, estado).

## Precisa de algo que não existe?

Acrescente uma opção ao contrato em `pane-tab-rules.ts`: dado e ação, desenhada no núcleo (`pane-tab.ts`, `tab.css`), útil a todos os tipos, com teste unitário. Nunca faça DOM, classe ou CSS de aba na extensão, nem regra por tipo (`[data-pane-type]`).

Barra de ações, menu ⋯, alfinete e estrela de uma guia: [barras-e-menus.md](./barras-e-menus.md) (toda barra de guia passa o menu da guia em `tabRows`).

## O que o teste barra

`node --test test/unit/arch.pane-tab.test.ts` (roda também em `npm test`). Barra: (A) desenhar aba fora de `pane-tab.ts`; (B) extensão que nomeia ou muda a aba (`tether-tab`, `dv-tab`, `.tab-*`, `data-pane-type`); (C) elemento, estilo, HTML ou cor livre no contrato (ações são funções e continuam valendo); (D) CSS de extensão que alcança a aba; (E) CSS do núcleo que estiliza a aba por tipo; (F) `PaneType` com outro jeito de dar aba que não seja `tab`. A mensagem de falha diz o conserto.

Prova por imagem: `test/e2e/app.tab-gallery.test.ts` abre os tipos lado a lado e mede cada aba contra a do terminal. Um tipo novo precisa entrar ali. Rode só ele: `node --test test/e2e/app.tab-gallery.test.ts`.

## Antes de entregar

Além da lista do contrato:

- [ ] O foco automático passa por `followActive` ou `focusIfStillActive`.
- [ ] Passam `npm run typecheck`, os unitários do que você tocou e `node --test test/unit/arch.pane-tab.test.ts`; `npm run app:typecheck` não ganha erro novo.
- [ ] O tipo entrou em `test/e2e/app.tab-gallery.test.ts`.
