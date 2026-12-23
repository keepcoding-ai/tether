// The rows of a link's context menu (app/renderer/link-menu-rules.ts), pure: what each kind of link offers, the hints and the
// copy text.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { PLAIN_CLICK_DEFAULT, browserPlacement, isPeekClick, linkCopyText, linkMenuPlan, normalizePlainClick, paneOfLink, plainClickOf, relativeCopyText, relativeToFolder, type LinkMenuLine } from '../../app/renderer/link-menu-rules.ts'

const labels = (plan: LinkMenuLine[]): string[] => plan.map(l => (l === 'sep' ? '-' : 'heading' in l ? `# ${l.heading}` : 'note' in l ? `> ${l.note}` : l.hint ? `${l.label} [${l.hint}]` : l.label))
const actions = (plan: LinkMenuLine[]): string[] => plan.map(l => (l === 'sep' ? '-' : 'heading' in l ? `# ${l.heading}` : 'note' in l ? '>' : l.action))
const facts = { peekable: true, mac: false }

describe('link menu rows', () => {
  test('a pane link: open in a tab, peek, view, separator, copy', () => {
    const plan = linkMenuPlan({ kind: 'tether', url: 'tether://tab/abc123' }, facts)
    assert.deepEqual(labels(plan), ['Abrir em guia [Ctrl+clique]', 'Espiar [Ctrl+Alt+clique]', 'Visualizar [Ctrl+Shift+clique]', '-', 'Copiar link'])
    assert.deepEqual(plan.map(l => (l === 'sep' ? '-' : 'action' in l ? l.action : '?')), ['follow', 'peek', 'view', '-', 'copy'])
  })
  test('a pane link of a slot the app does not know cannot be peeked', () => {
    assert.deepEqual(labels(linkMenuPlan({ kind: 'tether', url: 'tether://tab/abc123' }, { ...facts, peekable: false })), ['Abrir em guia [Ctrl+clique]', '-', 'Copiar link'])
  })
  test('a note link: peek and view right after open', () => {
    assert.deepEqual(labels(linkMenuPlan({ kind: 'tether', url: 'tether://note?path=C%3A%2Fa%2Fb.md' }, facts)),
      ['Abrir em guia [Ctrl+clique]', 'Espiar [Ctrl+Alt+clique]', 'Visualizar [Ctrl+Shift+clique]', 'Abrir ao lado', '-', 'Copiar link'])
    assert.deepEqual(labels(linkMenuPlan({ kind: 'tether', url: 'tether://note?path=C%3A%2Fa%2Fb.md' }, { ...facts, peekable: false })), ['Abrir em guia [Ctrl+clique]', 'Abrir ao lado', '-', 'Copiar link'])
  })
  test('a channel link: open, peek, view, copy; without a preview only open and copy', () => {
    const plan = linkMenuPlan({ kind: 'channel', id: 'c1' }, facts)
    assert.deepEqual(labels(plan), ['Abrir em guia [Ctrl+clique]', 'Espiar [Ctrl+Alt+clique]', 'Visualizar [Ctrl+Shift+clique]', '-', 'Copiar link'])
    assert.deepEqual(plan.map(l => (l === 'sep' ? '-' : 'action' in l ? l.action : '?')), ['follow', 'peek', 'view', '-', 'copy'])
    assert.deepEqual(labels(linkMenuPlan({ kind: 'channel', id: 'c1' }, { ...facts, peekable: false })), ['Abrir em guia [Ctrl+clique]', '-', 'Copiar link'])
  })
  test('an external link with no browser connected to the Bridge: outside the tether and copy', () => {
    assert.deepEqual(labels(linkMenuPlan({ kind: 'external', url: 'http://localhost:9/x' }, facts)), ['Abrir fora do tether [botão do meio]', '-', 'Copiar link'])
    assert.deepEqual(labels(linkMenuPlan({ kind: 'external', url: 'https://a.b/' }, { ...facts, bridgeBrowser: '' })), ['Abrir fora do tether [botão do meio]', '-', 'Copiar link'])
  })
  test('an external link with a browser connected: the Bridge row after the system browser, named after it, before copy', () => {
    const plan = linkMenuPlan({ kind: 'external', url: 'https://a.b/c?d=1' }, { ...facts, mac: true, bridgeBrowser: 'Chrome' })
    assert.deepEqual(labels(plan), ['Abrir fora do tether [botão do meio]', 'Abrir no Chrome pelo Bridge', '-', 'Copiar link'])
    assert.deepEqual(plan.map(l => (l === 'sep' ? '-' : 'action' in l ? l.action : '?')), ['external', 'bridge', '-', 'copy'])
    assert.equal(labels(linkMenuPlan({ kind: 'external', url: 'http://x.y' }, { ...facts, bridgeBrowser: 'Edge' }))[1], 'Abrir no Edge pelo Bridge')
  })
  describe('an address with the tether browser: grouped by where it opens', () => {
    const link = { kind: 'external', url: 'https://a.b/' } as const
    // `on`: where a plain click opens (a channel's speeches), so the stars and the footer show; `quiet`: a note or a terminal.
    const quiet = { ...facts, tetherBrowser: true, bridgeBrowser: 'Brave' }
    const on = { ...quiet, plainOpens: true }
    test('no tether browser: no tab and no groups', () => {
      assert.ok(!labels(linkMenuPlan(link, facts)).some(l => l.startsWith('Abrir em guia') || l.startsWith('#')))
    })
    test('three groups in order, then copy and the footer', () => {
      const plan = linkMenuPlan(link, on)
      assert.deepEqual(actions(plan), ['# Nesta mesa', 'follow', 'browser-side', 'peek', 'view', '-', '# Na mesa Browser', 'browser', '-', '# Fora do tether', 'external', 'bridge', '-', 'copy', '>'])
      assert.deepEqual(labels(plan), ['# Nesta mesa', 'Abrir em guia [Ctrl+clique]', 'Abrir ao lado', 'Espiar [Ctrl+Alt+clique]', 'Visualizar [Ctrl+Shift+clique]', '-',
        '# Na mesa Browser', 'Abrir na mesa Browser', '-', '# Fora do tether', 'Navegador do sistema [botão do meio]', 'Brave, pelo Bridge', '-', 'Copiar link', '> Clique simples: Abrir em guia, nesta mesa'])
    })
    test('where the plain click belongs to the text (a note, a terminal): the same groups, no stars and no footer', () => {
      const plan = linkMenuPlan(link, { ...quiet, plainClick: 'browser' })
      assert.deepEqual(actions(plan), ['# Nesta mesa', 'follow', 'browser-side', 'peek', 'view', '-', '# Na mesa Browser', 'browser', '-', '# Fora do tether', 'external', 'bridge', '-', 'copy'])
      assert.ok(plan.every(l => typeof l !== 'object' || !('action' in l) || l.star === undefined))
      assert.equal(plainClickOf(link, { ...quiet, plainClick: 'external' }), 'follow')
    })
    test('no quick view and no Bridge: those rows are left out', () => {
      assert.deepEqual(actions(linkMenuPlan(link, { ...facts, peekable: false, tetherBrowser: true, plainOpens: true })), ['# Nesta mesa', 'follow', 'browser-side', '-', '# Na mesa Browser', 'browser', '-', '# Fora do tether', 'external', '-', 'copy', '>'])
    })
    test('"Abrir em guia" keeps its id and the Ctrl+click hint; the new rows carry no hint', () => {
      const rows = linkMenuPlan(link, on).filter((l): l is Extract<LinkMenuLine, { action: string }> => typeof l === 'object' && 'action' in l)
      assert.equal(rows.find(r => r.action === 'follow')!.hint, 'Ctrl+clique')
      assert.equal(rows.find(r => r.action === 'browser')!.hint, undefined)
      assert.equal(rows.find(r => r.action === 'bridge')!.hint, undefined)
    })
    test('the star is on "Abrir em guia" by default and moves to the saved row; the footer follows', () => {
      const starred = (plan: LinkMenuLine[]): string[] => plan.flatMap(l => (typeof l === 'object' && 'action' in l && l.star?.on ? [l.action] : []))
      assert.deepEqual(starred(linkMenuPlan(link, on)), ['follow'])
      const plan = linkMenuPlan(link, { ...on, plainClick: 'browser' })
      assert.deepEqual(starred(plan), ['browser'])
      assert.equal(labels(plan).at(-1), '> Clique simples: Abrir na mesa Browser')
      assert.equal(labels(linkMenuPlan(link, { ...on, plainClick: 'bridge' })).at(-1), '> Clique simples: Brave pelo Bridge, fora do tether')
    })
    test('a saved row the menu does not offer (no quick view, no Bridge, junk) falls back to "Abrir em guia"', () => {
      const off = { ...facts, peekable: false, tetherBrowser: true, plainOpens: true }
      for (const saved of ['peek', 'bridge', 'copy', 7, undefined]) assert.equal(plainClickOf(link, { ...off, plainClick: saved }), PLAIN_CLICK_DEFAULT, String(saved))
      assert.equal(normalizePlainClick('view'), 'view')
      assert.equal(normalizePlainClick('copy'), 'follow')
    })
    test('"Abrir em guia" opens in this desk; the Browser desk is its own row, as "Abrir em guia" used to do; beside stays beside', () => {
      assert.deepEqual(browserPlacement('follow'), { side: false, here: true })
      assert.deepEqual(browserPlacement('browser'), { side: false, here: false })
      assert.deepEqual(browserPlacement('browser-side'), { side: true, here: false })
    })
    test('the plain click takes the starred row on an address; any other link, and an address without the tether browser, just opens', () => {
      assert.equal(plainClickOf(link, { ...on, plainClick: 'external' }), 'external')
      assert.equal(plainClickOf(link, { ...facts, plainOpens: true, plainClick: 'external' }), 'follow')
      assert.equal(plainClickOf({ kind: 'channel', id: 'c1' }, { ...on, plainClick: 'external' }), 'follow')
    })
  })
  test('a link followed into the quick view first: "Abrir em guia" carries no Ctrl+clique, peek and view keep theirs', () => {
    assert.deepEqual(labels(linkMenuPlan({ kind: 'channel', id: 'c1' }, { ...facts, quickFirst: true })), ['Abrir em guia', 'Espiar [Ctrl+Alt+clique]', 'Visualizar [Ctrl+Shift+clique]', '-', 'Copiar link'])
  })
  test('an address she starred nothing for: the footer says the quick view and no row is starred; her star on "Abrir em guia" says this desk', () => {
    const link = { kind: 'external', url: 'https://a.b/' } as const
    const on = { ...facts, tetherBrowser: true, plainOpens: true, quickFirst: true }
    const starred = (plan: LinkMenuLine[]): string[] => plan.flatMap(l => (typeof l === 'object' && 'action' in l && l.star?.on ? [l.action] : []))
    assert.equal(labels(linkMenuPlan(link, on)).at(-1), '> Clique simples: Abrir na visão rápida')
    assert.deepEqual(starred(linkMenuPlan(link, on)), [])
    assert.ok(labels(linkMenuPlan(link, on)).includes('Abrir em guia'), 'no Ctrl+clique on the row')
    const mine = linkMenuPlan(link, { ...on, plainClick: 'follow' })
    assert.equal(labels(mine).at(-1), '> Clique simples: Abrir em guia, nesta mesa')
    assert.deepEqual(starred(mine), ['follow'])
    assert.equal(labels(linkMenuPlan(link, { ...on, plainClick: 'external' })).at(-1), '> Clique simples: Navegador do sistema, fora do tether')
  })
  test('the Bridge row belongs to http(s) links only', () => {
    const f = { ...facts, bridgeBrowser: 'Chrome' }
    for (const target of [{ kind: 'tether', url: 'tether://tab/abc' }, { kind: 'channel', id: 'c1' }, { kind: 'file', path: 'C:/a/b.ts' }] as const) {
      assert.ok(!labels(linkMenuPlan(target, f)).some(l => l.includes('Bridge')), target.kind)
    }
  })
  test('a file and a folder', () => {
    // No folder of reference, no explorer: only the rows that always make sense.
    assert.deepEqual(labels(linkMenuPlan({ kind: 'file', path: 'C:/a/b.ts' }, facts)),
      ['Abrir em guia [Ctrl+clique]', 'Espiar [Ctrl+Alt+clique]', 'Visualizar [Ctrl+Shift+clique]', 'Abrir ao lado', 'Abrir fora do tether [botão do meio]', '-', 'Mostrar na pasta do sistema', '-', 'Copiar caminho'])
    assert.deepEqual(labels(linkMenuPlan({ kind: 'file', path: 'C:/a/b.ts' }, { ...facts, peekable: false })),
      ['Abrir em guia [Ctrl+clique]', 'Abrir ao lado', 'Abrir fora do tether [botão do meio]', '-', 'Mostrar na pasta do sistema', '-', 'Copiar caminho'])
    assert.deepEqual(labels(linkMenuPlan({ kind: 'file', path: 'C:/a', isDirectory: true }, facts)), ['Abrir fora do tether [botão do meio]', '-', 'Copiar caminho'])
  })
  test('a file under the tab folder gets the full list, in the approved order', () => {
    const plan = linkMenuPlan({ kind: 'file', path: 'C:/proj/src/a.ts', position: { line: 4 } }, { ...facts, explorerRoots: ['C:/proj'], baseDir: 'C:\\proj' })
    assert.deepEqual(labels(plan), [
      'Abrir em guia [Ctrl+clique]', 'Espiar [Ctrl+Alt+clique]', 'Visualizar [Ctrl+Shift+clique]', 'Abrir ao lado', 'Abrir fora do tether [botão do meio]', '-', 'Mostrar no explorador do tether', 'Mostrar na pasta do sistema', '-', 'Copiar caminho', 'Copiar caminho relativo',
    ])
  })
  test('the relative row is absent with no folder, outside it, or on the folder itself', () => {
    const file = (path: string): LinkMenuLine[] => linkMenuPlan({ kind: 'file', path }, { ...facts, baseDir: 'C:/proj' })
    const has = (plan: LinkMenuLine[]): boolean => labels(plan).includes('Copiar caminho relativo')
    assert.equal(has(file('C:/proj/a.ts')), true)
    assert.equal(has(file('C:/other/a.ts')), false)
    assert.equal(has(file('C:/project/a.ts')), false, 'a sibling that shares a prefix is outside')
    assert.equal(has(file('C:/proj')), false)
    assert.equal(has(linkMenuPlan({ kind: 'file', path: 'C:/proj/a.ts' }, facts)), false)
  })
  test('a folder link gets no new rows', () => {
    assert.deepEqual(labels(linkMenuPlan({ kind: 'file', path: 'C:/proj/src', isDirectory: true }, { ...facts, explorerRoots: ['C:/proj'], baseDir: 'C:/proj' })), ['Abrir fora do tether [botão do meio]', '-', 'Copiar caminho'])
  })
  test('the explorer row shows only when a folder the explorer shows holds the file', () => {
    const has = (path: string, roots: readonly string[] | undefined, caseInsensitive = false): boolean =>
      labels(linkMenuPlan({ kind: 'file', path }, { ...facts, ...(roots ? { explorerRoots: roots } : {}), caseInsensitive })).includes('Mostrar no explorador do tether')
    assert.equal(has('C:/proj/a.ts', ['C:/proj']), true)
    assert.equal(has('C:/other/a.ts', ['C:/proj']), false, 'outside every folder')
    assert.equal(has('C:/project/a.ts', ['C:/proj']), false, 'a sibling that shares a prefix')
    assert.equal(has('C:/proj', ['C:/proj']), false, 'the folder itself')
    assert.equal(has('C:/x/b.ts', ['C:/proj', 'C:/x']), true, 'any of the folders')
    assert.equal(has('C:/proj/a.ts', []), false, 'no folders')
    assert.equal(has('C:/proj/a.ts', undefined), false, 'explorer off')
    assert.equal(has('C:/PROJ/a.ts', ['C:/proj'], true), true)
    assert.equal(has('C:/PROJ/a.ts', ['C:/proj'], false), false)
  })
  test('macOS reads Cmd and Option', () => {
    const plan = labels(linkMenuPlan({ kind: 'tether', url: 'tether://tab/abc123' }, { peekable: true, mac: true }))
    assert.deepEqual(plan.slice(0, 3), ['Abrir em guia [Cmd+clique]', 'Espiar [Cmd+Opção+clique]', 'Visualizar [Cmd+Shift+clique]'])
  })
  test('what is not followed has no menu', () => {
    assert.deepEqual(linkMenuPlan({ kind: 'anchor', id: 'x' }, facts), [])
    assert.deepEqual(linkMenuPlan({ kind: 'ignore' }, facts), [])
    assert.deepEqual(linkMenuPlan({ kind: 'tether', url: 'tether://nowhere' }, facts), [])
  })
})

describe('what the menu reads of a link', () => {
  test('the pane a link names', () => {
    assert.equal(paneOfLink({ kind: 'tether', url: 'tether://tab/abc123' }), 'abc123')
    assert.equal(paneOfLink({ kind: 'tether', url: 'tether://note?path=C%3A%2Fa.md' }), undefined)
    assert.equal(paneOfLink({ kind: 'external', url: 'http://x.y/z' }), undefined)
  })
  test('the copy text is the link or the path', () => {
    assert.equal(linkCopyText({ kind: 'external', url: 'http://x.y/z' }), 'http://x.y/z')
    assert.equal(linkCopyText({ kind: 'file', path: 'C:/a/b.ts', position: { line: 3 } }), 'C:/a/b.ts')
    assert.equal(linkCopyText({ kind: 'anchor', id: 'x' }), undefined)
  })
})

describe('relative paths', () => {
  test('under the folder, with / separators; case only matters where the system says so', () => {
    assert.equal(relativeToFolder('C:\\Proj\\', 'C:\\Proj\\src\\a.ts', false), 'src/a.ts')
    assert.equal(relativeToFolder('C:/proj', 'C:/Proj/a.ts', true), 'a.ts')
    assert.equal(relativeToFolder('C:/proj', 'C:/Proj/a.ts', false), undefined)
    assert.equal(relativeCopyText({ kind: 'file', path: '/w/x/y.md' }, { baseDir: '/w' }), 'x/y.md')
    assert.equal(relativeCopyText({ kind: 'external', url: 'http://a.b' }, { baseDir: '/w' }), undefined)
  })
})

describe('Alt+click on a tab', () => {
  const ev = (o: Partial<{ button: number; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }>) =>
    ({ button: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...o })
  test('Alt alone with the main button peeks; any other combination is another gesture', () => {
    assert.equal(isPeekClick(ev({ altKey: true })), true)
    assert.equal(isPeekClick(ev({})), false)
    assert.equal(isPeekClick(ev({ altKey: true, ctrlKey: true })), false)
    assert.equal(isPeekClick(ev({ altKey: true, metaKey: true })), false)
    assert.equal(isPeekClick(ev({ altKey: true, shiftKey: true })), false)
    assert.equal(isPeekClick(ev({ altKey: true, button: 2 })), false)
  })
})
