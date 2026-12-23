// The acts on one issue that another extension reads (renderer/issue-acts-feed.ts): off, on, dispose, and the card's menu made of
// the rows the issue's pane really builds with no tab: its order, its blocks and what is left of it when the issue cannot be read.
// The wiring of renderer.ts (the held pane, peekNew, the clipboard) is proven only in the app.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { ContextMenuItem, ContextMenuRow } from '../../app/renderer/ext-api.ts'
import { cardMenu, createIssueActs, runInPane, type CardActs, type IssueActsSource, type PaneRunPorts } from '../../extensions/issues/renderer/issue-acts-feed.ts'
import { MAX_LOOSE, widestBlock } from '../../extensions/issues/renderer/menu-groups.ts'
import { refusal, setupActs, tick } from './issues-acts-rig.ts'
import { Scene } from './issues-screen-fixture.ts'

const isItem = (r: ContextMenuRow): r is ContextMenuItem => r !== 'sep' && !('heading' in r)
const idsOf = (rows: readonly ContextMenuRow[]): string[] => rows.map((r) => (r === 'sep' ? '|' : 'heading' in r ? '#' : r.id ?? '?'))
const item = (rows: readonly ContextMenuRow[], id: string): ContextMenuItem => {
  const r = rows.filter(isItem).find((x) => x.id === id)
  assert.ok(r, `row ${id}`)
  return r
}
const none: CardActs = { open: () => {}, peek: () => {}, copy: () => {}, discuss: () => {}, inPane: () => {} }

/** The rows the pane gives a card: its own, with no tab, with everything the app's host offers. */
async function paneRows(scene: Scene): Promise<ContextMenuRow[]> {
  const rig = await setupActs(scene, { host: {
    ownPads: { can: () => true, put: () => {} },
    workflows: { open: () => {}, openAll: () => {} },
    files: { pickFile: async () => undefined, pathOf: () => '', open: () => {}, openFolder: async () => '' } as never,
  } })
  return rig.pane.menuRows({ tab: false }) as ContextMenuRow[]
}

const recorder = (): { source: IssueActsSource; calls: string[] } => {
  const calls: string[] = []
  return {
    calls,
    source: {
      menu: async (id) => { calls.push(`menu ${id}`); return ['sep'] },
      discuss: (id) => { calls.push(`discuss ${id}`) },
      peek: (id) => { calls.push(`peek ${id}`) },
      copyLink: (id) => { calls.push(`copy ${id}`) },
    },
  }
}

describe('the feed', () => {
  test('off: no menu row, and every act answers false', async () => {
    const feed = createIssueActs()
    assert.equal(feed.active, false)
    assert.deepEqual(await feed.menu('i_1'), [])
    assert.deepEqual([feed.discuss('i_1'), feed.peek('i_1'), feed.copyLink('i_1')], [false, false, false])
  })

  test('on: each call reaches the source; dispose turns it off, an old handle does not undo a newer one', async () => {
    const feed = createIssueActs()
    const first = recorder()
    const handle = feed.publish(first.source)
    assert.equal(feed.active, true)
    assert.equal((await feed.menu('i_1')).length, 1)
    assert.deepEqual([feed.discuss('i_1'), feed.peek('i_1'), feed.copyLink('i_1')], [true, true, true])
    assert.deepEqual(first.calls, ['menu i_1', 'discuss i_1', 'peek i_1', 'copy i_1'])
    const second = feed.publish(recorder().source)
    handle.dispose()
    assert.equal(feed.active, true)
    second.dispose()
    assert.equal(feed.active, false)
    assert.deepEqual(await feed.menu('i_1'), [])
    assert.equal(feed.peek('i_1'), false)
  })
})

describe('the menu of a card', () => {
  test('the order: heading, Abrir, Espiar, to discuss, the link, then the issue\'s own groups', async () => {
    const own = await paneRows(new Scene())
    const menu = cardMenu(own, { ...none, title: '#1 Levantar a planta' })
    assert.deepEqual(menu[0], { heading: '#1 Levantar a planta' })
    assert.equal(menu.filter((r) => r !== 'sep' && 'heading' in r).length, 1, 'who runs it is not the heading here')
    assert.deepEqual(idsOf(menu).slice(0, 8), ['#', 'issues.card-open', 'issues.card-peek', '|', 'issues.discuss', 'issues.discuss-other', 'issues.copy-link', '|'])
    const rest = idsOf(menu).slice(8)
    assert.equal(rest[0], 'issues.rename')
    assert.equal(rest.at(-1), 'issues.close')
    assert.ok(!rest.includes('issues.discuss') && !rest.includes('issues.flip') && !rest.includes('issues.description'))
    assert.deepEqual([item(menu, 'issues.card-open').hint, item(menu, 'issues.card-peek').hint], ['Clique', 'Alt+clique'])
    assert.equal(item(menu, 'issues.discuss').hint, own.filter(isItem).find((r) => r.id === 'issues.discuss')!.hint, 'the issue\'s own words')
    // The link at the top is the issue's own, loose; the same one stays inside "Pasta e link ›".
    assert.equal(item(menu, 'issues.copy-link').run, own.filter(isItem).find((r) => r.id === 'issues.copy-link')!.run)
    assert.equal(item(menu, 'issues.copy-link').group, undefined)
    const inside = menu.filter(isItem).flatMap((r) => r.children ?? []).filter(isItem).map((r) => r.id)
    assert.ok(inside.includes('issues.copy-link') && inside.includes('issues.activity') && inside.includes('issues.suspend') && inside.includes('issues.mine'))
  })

  test('"Discutir" and the rows that draw in the pane go through the card\'s acts, submenus included; the others are the issue\'s own', () => {
    const calls: string[] = []
    const own = (id: string, children?: ContextMenuItem[]): ContextMenuItem => ({ id, icon: 'x', label: id, run: () => { calls.push(`own ${id}`) }, ...(children ? { children } : {}) })
    const menu = cardMenu(
      [own('issues.discuss'), own('issues.tags'), own('issues.workflow', [own('issues.wf-write'), own('issues.wf-apply')]), own('issues.mine'), own('issues.attach'), own('issues.folder'), own('issues.activity')],
      { ...none, discuss: () => { calls.push('discuss') }, inPane: (id) => { calls.push(`pane ${id}`) } },
    )
    const all = (rows: readonly ContextMenuRow[]): ContextMenuItem[] => rows.filter(isItem).flatMap((r) => (r.children ? all(r.children) : [r]))
    for (const r of all(menu)) if (!r.id!.startsWith('issues.card-') && r.id !== 'issues.copy-link') r.run()
    assert.deepEqual(calls.sort(), ['discuss', 'own issues.attach', 'own issues.folder', 'own issues.tags', 'own issues.wf-apply', 'pane issues.activity', 'pane issues.mine', 'pane issues.wf-write'])
  })

  test('Abrir, Espiar run what they are given', () => {
    const calls: string[] = []
    const menu = cardMenu([], { ...none, open: () => { calls.push('open') }, peek: () => { calls.push('peek') }, copy: () => { calls.push('copy') } })
    for (const r of menu.filter(isItem)) r.run()
    assert.deepEqual(calls, ['open', 'peek', 'copy'])
  })

  test('no block has more than six loose rows, open or closed', async () => {
    for (const close of [false, true]) {
      const scene = new Scene()
      if (close) scene.close()
      const menu = cardMenu(await paneRows(scene), none)
      assert.ok(widestBlock(menu) <= MAX_LOOSE, `${close ? 'closed' : 'open'}: ${idsOf(menu).join(' ')}`)
    }
  })

  test('an issue that cannot be read keeps Abrir, Espiar and Copiar link', () => {
    // What the pane gives with no document: the link alone, with its group.
    const calls: string[] = []
    const menu = cardMenu([{ id: 'issues.copy-link', icon: 'link-simple', label: 'Copiar link', group: 'folder', run: () => { calls.push('own') } }], none)
    assert.deepEqual(idsOf(menu), ['issues.card-open', 'issues.card-peek', '|', 'issues.copy-link'])
    item(menu, 'issues.copy-link').run()
    assert.deepEqual(calls, ['own'])
  })
})

describe('a row that draws inside the pane', () => {
  type Pane = NonNullable<ReturnType<PaneRunPorts['pane']>>
  /** A pane whose row `issues.mine` (in a submenu) counts its runs. */
  const paneOf = (calls: string[], disabled = false): Pane => ({ menuRows: () => ['sep', { id: 'sub', icon: 'x', label: 's', run: () => {}, children: [{ id: 'issues.mine', icon: 'x', label: 'm', disabled, run: () => { calls.push('run') } }] }] })
  const ports = (calls: string[], o: Partial<PaneRunPorts>): PaneRunPorts => ({
    inFront: () => false, show: () => { calls.push('show') }, read: async () => true, pane: () => undefined, say: (t) => { calls.push(`say ${t}`) }, ...o,
  })

  test('not in front: the pane is shown, and once it read the issue its row runs, once', async () => {
    const calls: string[] = []
    let pane: Pane | undefined
    await runInPane(ports(calls, { show: () => { calls.push('show'); pane = paneOf(calls) }, read: async () => { calls.push('read'); return true }, pane: () => pane }), 'issues.mine')
    assert.deepEqual(calls, ['show', 'read', 'run'])
  })

  test('in front: nothing is shown', async () => {
    const calls: string[] = []
    const pane = paneOf(calls)
    await runInPane(ports(calls, { inFront: () => true, pane: () => pane }), 'issues.mine')
    assert.deepEqual(calls, ['run'])
  })

  test('closed or replaced meanwhile: nothing runs', async () => {
    for (const later of [undefined, paneOf([])]) {
      const calls: string[] = []
      let pane: Pane | undefined = paneOf(calls)
      await runInPane(ports(calls, { pane: () => pane, read: async () => { pane = later; return true } }), 'issues.mine')
      assert.deepEqual(calls, ['show'])
    }
  })

  test('unread, gone or locked: it says so', async () => {
    for (const [o, id] of [[{ read: async () => false }, 'issues.mine'], [{}, 'issues.nothing']] as const) {
      const calls: string[] = []
      const pane = paneOf(calls)
      await runInPane(ports(calls, { pane: () => pane, ...o }), id)
      assert.equal(calls.length, 2)
      assert.ok(calls[1]!.startsWith('say '))
    }
    const calls: string[] = []
    const pane = paneOf(calls, true)
    await runInPane(ports(calls, { pane: () => pane }), 'issues.mine')
    assert.ok(!calls.includes('run') && calls[1]!.startsWith('say '))
  })
})

describe('a refusal in a pane nobody sees', () => {
  test('the daemon\'s words go out as a notice from the held pane; a tab keeps them in its header', async () => {
    for (const unseen of [true, false]) {
      const rig = await setupActs(new Scene(), { visible: !unseen, host: unseen ? { unseen: true } : {} })
      rig.daemon.handler = () => { throw refusal('refused', 'A issue está travada. Tente de novo.') }
      const close = (rig.pane.menuRows({ tab: false }) as ContextMenuRow[]).filter(isItem).find((r) => r.id === 'issues.close')!
      close.run()
      await tick()
      await tick()
      assert.equal(rig.daemon.named('close').length, 1)
      // The client's sentence around the daemon's words, the same the header shows.
      assert.deepEqual(rig.said, unseen ? ['Não consegui fechar a issue (i_abc1234): A issue está travada. Tente de novo.'] : [])
      rig.pane.dispose()
    }
  })
})
