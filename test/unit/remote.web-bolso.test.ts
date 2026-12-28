// The pocket app's shell on the web (tether de bolso, M5 5a): its pure rules (remote/web/src/bolso-rules.ts) and the two
// readings of the list over a made-up session (remote/web/src/chats.ts). No DOM, no wire.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { EVT, opByName, RES_STATUS } from '../../src/remote/index.ts'
import { chatsCatalog, chatsList } from '../../src/remote/projection.ts'
import { remoteCatalog } from '../../app/shared/remote-catalog.ts'
import { manifest as boardsManifest } from '../../extensions/boards/manifest.ts'
import { manifest as channelsManifest } from '../../extensions/channels/manifest.ts'
import { manifest as claudeManifest } from '../../extensions/claude/manifest.ts'
import { manifest as issuesManifest } from '../../extensions/issues/manifest.ts'
import {
  cardKindOf, catalogOf, chatsOf, conversationRows, engineTitles, itemRowsOf, layoutOf, openNow, portalRefusal, readRefusal, thinkingOf, turnAfter,
  workAfterCard, workAfterFeed, workAfterPage,
  type CatalogEntry, type Chats,
} from '../../remote/web/src/bolso-rules.ts'
import { createChats } from '../../remote/web/src/chats.ts'
import { kindOfRow } from '../../remote/web/src/items-rules.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'

const entry = (extension: string, id: string, use: CatalogEntry['use'], more: Partial<CatalogEntry> = {}): CatalogEntry =>
  ({ extension, kind: 'paneType', id, use, ...more })

const chats = (o: Partial<Chats> = {}): Chats => ({ directs: [], directsMore: 0, rooms: [], roomsMore: 0, channels: true, direct: true, ...o })

describe('pocket app: the layout', () => {
  test('one screen at a time under 768 px, two columns from there on', () => {
    assert.equal(layoutOf(390), 'phone')
    assert.equal(layoutOf(767), 'phone')
    assert.equal(layoutOf(768), 'tablet')
    assert.equal(layoutOf(1024), 'tablet')
    assert.equal(layoutOf(2560), 'tablet')
  })
})

describe('pocket app: the bodies of the house', () => {
  test('the catalog as the house projects it is read whole; an entry of the wrong shape is dropped', () => {
    const wire = chatsCatalog({ entries: remoteCatalog([claudeManifest, channelsManifest, issuesManifest, boardsManifest]) })
    const read = catalogOf(wire as unknown as Record<string, unknown>)
    assert.ok(read)
    assert.deepEqual(read, wire.entries)
    assert.equal(catalogOf({}), undefined, 'not a catalog')
    assert.deepEqual(catalogOf({ entries: [{ extension: 'x', kind: 'paneType', id: 'y', use: 'pc-only' }, { extension: 'x', kind: 'odd', id: 'y', use: 'item' }, 7, null] }), [])
    assert.deepEqual(catalogOf({ entries: [{ extension: 'x', kind: 'feature', id: 'y', use: 'item', title: '  Coisas  ', icon: 'Bad Icon' }] }), [{ extension: 'x', kind: 'feature', id: 'y', use: 'item', title: 'Coisas' }])
  })

  test('the list as the house projects it is read whole; a body that is not a list is refused', () => {
    const wire = chatsList({
      slots: [
        { slotId: 's1', kind: 'claude', name: 'conferente', status: 'running', turn: 'busy', desk: { id: 'd1', name: 'Obra' } },
        { slotId: 's2', kind: 'claude', name: 'revisor', status: 'running', attention: 'waiting' },
      ],
      direct: new Set(['claude']),
      marks: { channels: [{ channel: 'c1', name: 'obra', unread: 3, toMe: 1 }], more: 0 } as never,
    })
    assert.deepEqual(chatsOf(wire as unknown as Record<string, unknown>), wire)
    assert.equal(chatsOf({ directs: [] }), undefined)
    const odd = chatsOf({ directs: [{ id: 'a b', engine: 'claude' }, { id: 's9', engine: 'claude', state: 'weird' }], rooms: [{ id: 'c9', unread: -1 }, 3] })
    assert.deepEqual(odd?.directs, [{ id: 's9', name: 'claude', engine: 'claude', state: 'idle' }])
    assert.deepEqual(odd?.rooms, [{ id: 'c9', name: 'c9', kind: 'channel', unread: 0, toMe: 0 }])
  })
})

describe('pocket app: "Conversas"', () => {
  const catalog = [entry('claude', 'claude', 'direct', { kind: 'feature', title: 'Claude' })]

  test('who calls the person comes first in each group, then by name; every name is a title the house sent', () => {
    const rows = conversationRows(chats({
      directs: [
        { id: 's1', name: 'zeta', engine: 'claude', state: 'busy', desk: { id: 'd', name: 'Obra' } },
        { id: 's2', name: 'alfa', engine: 'claude', state: 'idle' },
        { id: 's3', name: 'meio', engine: 'codex', state: 'asks' },
      ],
      rooms: [
        { id: 'c1', name: 'obra', kind: 'channel', unread: 4, toMe: 0 },
        { id: 'c2', name: 'zz', kind: 'channel', unread: 2, toMe: 2 },
        { id: 'c3', name: 'aviso', kind: 'broadcast', unread: 0, toMe: 0 },
      ],
    }), catalog)
    assert.deepEqual(rows.directs.map(r => r.name), ['meio', 'alfa', 'zeta'])
    assert.deepEqual(rows.directs.map(r => [r.key, r.sub, r.state, r.calls]), [
      ['direct:s3', 'codex', 'espera você', true], ['direct:s2', 'Claude', '', false], ['direct:s1', 'Claude · Obra', 'trabalhando…', false],
    ])
    assert.deepEqual(rows.rooms.map(r => [r.key, r.name, r.sub, r.state, r.count]), [
      ['room:c2', '#zz', '', '2 falas para você', 2], ['room:c3', '#aviso', 'Broadcast', '', 0], ['room:c1', '#obra', '', '', 4],
    ])
    assert.deepEqual([...engineTitles(catalog)], [['claude', 'Claude']])
  })

  test('a device without the scope of the Diretos lists them by name, closed', () => {
    const rows = conversationRows(chats({ direct: false, directs: [{ id: 's1', name: 'a', engine: 'claude', state: 'asks' }] }), catalog)
    assert.equal(rows.directs[0]!.closed, true)
    assert.equal(rows.directs[0]!.state, 'sem permissão para abrir')
  })
})

describe('pocket app: "Itens"', () => {
  test('one row per extension that declares an item, in the catalog\'s order; nothing declared, nothing shown', () => {
    assert.deepEqual(itemRowsOf([]), [])
    assert.deepEqual(itemRowsOf([entry('claude', 'claude', 'direct'), entry('channels', 'channel', 'chat')]), [])
    const t = (title: string): Partial<CatalogEntry> => ({ title })
    const rows = itemRowsOf([
      entry('boards', 'board', 'item', t('Quadros')), entry('issues', 'issues-issue', 'item', t('Issues')), entry('issues', 'issues-workflow', 'item', t('Fluxos')),
      entry('note', 'note', 'item', t('Notas')), entry('note', 'md-preview', 'item', t('Prévias')),
    ])
    assert.deepEqual(rows.map(r => [r.key, r.title, r.types]), [
      ['item:boards', 'Quadros', ['board']], ['item:issues', 'Issues', ['issues-issue', 'issues-workflow']], ['item:note', 'Notas', ['note']],
      // The note's previews only read: a row of their own.
      ['item:note.previews', 'Prévias', ['md-preview']],
    ])
  })

  test('the real catalog of the product gives its items, each named and drawn by its own declaration', () => {
    const real = catalogOf(chatsCatalog({ entries: remoteCatalog([claudeManifest, channelsManifest, issuesManifest, boardsManifest]) }) as unknown as Record<string, unknown>)!
    assert.deepEqual(itemRowsOf(real).map(r => [r.title, r.icon]), [['Quadros', 'columns'], ['Issues', 'clipboard-text']])
    // Every product extension: each row of "Itens" carries the title and the icon a declaration of its own brought.
    const all = catalogOf(chatsCatalog({ entries: remoteCatalog(manifests as unknown as readonly ExtensionManifest[]) }) as unknown as Record<string, unknown>)!
    for (const r of itemRowsOf(all)) {
      const own = all.filter(e => e.use === 'item' && r.types.includes(e.id))
      assert.ok(own.some(e => e.title === r.title), `${r.key}: the title "${r.title}" is a declaration's`)
      assert.ok(own.some(e => e.icon === r.icon), `${r.key}: the icon "${r.icon}" is a declaration's`)
    }
  })

  test('pronto 7: a new feature declares `remote: \'item\'` in its manifest and "Itens" shows it, by its title and icon, with the generic screen', () => {
    // A feature the app has never heard of, as a pane type and as a feature that is not a pane type.
    const sheets = {
      id: 'time-sheets', name: 'Planilhas', version: '0.0.0',
      contributes: {
        paneTypes: [{ id: 'time-sheet', idPrefix: 'sheet:', component: 'sheet', tabComponent: 'sheet-tab', remote: 'item', remoteTitle: 'Planilhas', remoteIcon: 'chart-bar' }],
        remote: [{ id: 'time-report', use: 'item', title: 'Relatórios de horas', icon: 'timer' }],
      },
    } as unknown as ExtensionManifest
    const before = itemRowsOf(catalogOf(chatsCatalog({ entries: remoteCatalog(manifests as unknown as readonly ExtensionManifest[]) }) as unknown as Record<string, unknown>)!)
    const wire = chatsCatalog({ entries: remoteCatalog([...(manifests as unknown as readonly ExtensionManifest[]), sheets]) })
    const after = itemRowsOf(catalogOf(wire as unknown as Record<string, unknown>)!)
    const added = after.filter(r => !before.some(b => b.key === r.key))
    assert.deepEqual(added, [{ key: 'item:time-sheets', title: 'Planilhas', icon: 'chart-bar', types: ['time-sheet', 'time-report'] }])
    // No list of its own in this app: the row opens the generic screen (bolso.ts mountItem), never a list.
    assert.equal(kindOfRow('item:time-sheets'), undefined)
    assert.equal(openNow({ kind: 'item', id: 'time-sheets' }, undefined, after), 'there')
    // A declaration with no title shows by its extension's id; nothing is hidden.
    const fresh = itemRowsOf([entry('time-sheets', 'sheet', 'item')])
    assert.deepEqual(fresh.map(r => [r.key, r.title, r.icon]), [['item:time-sheets', 'Time sheets', 'squares-four']])
  })
})

describe('pocket app: what is open follows the lists', () => {
  const items = itemRowsOf([entry('issues', 'issues-issue', 'item')])
  const l = chats({ directs: [{ id: 's1', name: 'a', engine: 'claude', state: 'idle' }], rooms: [{ id: 'c1', name: 'obra', kind: 'channel', unread: 0, toMe: 0 }] })

  test('a Direto whose agent stopped stays to be read; a room or an item that left closes', () => {
    assert.equal(openNow(undefined, l, items), 'none')
    assert.equal(openNow({ kind: 'direct', id: 's1' }, l, items), 'there')
    assert.equal(openNow({ kind: 'direct', id: 's2' }, l, items), 'ended')
    assert.equal(openNow({ kind: 'room', id: 'c1' }, l, items), 'there')
    assert.equal(openNow({ kind: 'room', id: 'c2' }, l, items), 'gone')
    assert.equal(openNow({ kind: 'item', id: 'issues' }, l, items), 'there')
    assert.equal(openNow({ kind: 'item', id: 'boards' }, l, items), 'gone')
    assert.equal(openNow({ kind: 'room', id: 'c2' }, undefined, items), 'there', 'before the list is read nothing closes')
  })
})

describe('pocket app: "pensando…" in a Direto', () => {
  test('the newest turn mark wins; events without a mark keep the one held', () => {
    assert.equal(turnAfter(undefined, []), undefined)
    assert.equal(turnAfter(undefined, [{ id: 'a', turn: 'start' }, { id: 'b' }]), 'start')
    assert.equal(turnAfter('start', [{ id: 'c' }, { id: 'd', turn: 'end' }, { id: 'e' }]), 'end')
    assert.equal(turnAfter('end', [{ id: 'f' }, 3, null]), 'end')
    assert.equal(turnAfter('end', [{ id: 'g', turn: 'odd' }]), 'end')
  })

  test('the card of the screen: asking, busy, idle, or unknown', () => {
    assert.equal(cardKindOf({ state: 'permission', card: {} }), 'asking')
    assert.equal(cardKindOf({ state: 'question' }), 'asking')
    assert.equal(cardKindOf({ state: 'dialog' }), 'asking')
    assert.equal(cardKindOf({ state: 'busy' }), 'busy')
    assert.equal(cardKindOf({ state: 'idle' }), 'idle')
    assert.equal(cardKindOf({ state: 'odd' }), 'unknown')
    assert.equal(cardKindOf(undefined), 'unknown')
  })

  test('the last sign wins: the feed\'s turn marks and the screen read again; a page of history only while the screen has not spoken', () => {
    const start = [{ id: 'a', turn: 'start' }]
    const end = [{ id: 'b', turn: 'end' }]
    assert.equal(workAfterPage(undefined, start, 'unknown'), true)
    assert.equal(workAfterPage(undefined, end, 'unknown'), false)
    assert.equal(workAfterPage(undefined, [{ id: 'c' }], 'unknown'), undefined, 'an engine that marks no turns')
    assert.equal(workAfterPage(false, start, 'idle'), false, 'the screen already said idle: the page is of before')
    assert.equal(workAfterPage(true, end, 'busy'), true)
    assert.equal(workAfterFeed(false, start), true, 'the person wrote: the turn started')
    assert.equal(workAfterFeed(true, end), false)
    assert.equal(workAfterFeed(true, [{ id: 'd' }]), true, 'an event with no mark keeps what was held')
    assert.equal(workAfterCard(true, 'idle'), false)
    assert.equal(workAfterCard(false, 'busy'), true)
    assert.equal(workAfterCard(true, 'asking'), true)
    assert.equal(workAfterCard(true, 'unknown'), true)
  })

  test('"pensando…" never while the agent asks; else what the signs say; without any, what the list says', () => {
    assert.equal(thinkingOf({ work: true, card: 'asking', listed: 'busy' }), false)
    assert.equal(thinkingOf({ work: true, card: 'unknown', listed: 'asks' }), false)
    assert.equal(thinkingOf({ work: true, card: 'unknown', listed: 'idle' }), true)
    assert.equal(thinkingOf({ work: false, card: 'idle', listed: 'busy' }), false)
    assert.equal(thinkingOf({ work: undefined, card: 'unknown', listed: 'busy' }), true)
    assert.equal(thinkingOf({ work: undefined, card: 'unknown', listed: 'idle' }), false)
    assert.equal(thinkingOf({ work: undefined, card: 'unknown', listed: undefined }), false)
  })

  test('a refusal of the portal is said in words, never by its code', () => {
    for (const why of ['no-credential', 'no-scope', 'slow-down', 'gone', 'failed'] as const) assert.match(portalRefusal(why), /^[a-zà-ú]/)
    for (const why of ['no-scope', 'not-found', 'limit', 'gone', 'failed'] as const) assert.match(readRefusal(why), /^[a-zà-ú]/)
    assert.match(portalRefusal('no-credential'), /no computador, em Aparelhos/)
  })
})

describe('pocket app: the readings of the list over a session', () => {
  const CATALOG = opByName('chats.catalog')!.code
  const LIST = opByName('chats.list')!.code
  const TREE = opByName('regency.tree')!.code
  const tick = (): Promise<void> => new Promise(r => setTimeout(r, 0))

  function house() {
    const asked: number[] = []
    let list: Record<string, unknown> = { directs: [{ id: 's1', name: 'a', engine: 'claude', state: 'idle' }], rooms: [], directsMore: 0, roomsMore: 0, channels: true, direct: true }
    let status: number = RES_STATUS.ok
    let gate: Promise<void> | undefined
    return {
      asked,
      set: (l: Record<string, unknown>) => { list = l },
      status: (s: number) => { status = s },
      hold: () => { let open = (): void => {}; gate = new Promise(r => { open = r }); return () => { gate = undefined; open() } },
      session: {
        request: async (op: number) => {
          asked.push(op)
          if (op === CATALOG) return { status: RES_STATUS.ok, body: { entries: [{ extension: 'issues', kind: 'paneType', id: 'issues-issue', use: 'item' }] } }
          if (gate) await gate
          return status === RES_STATUS.ok ? { status, body: list } : { status, body: {} }
        },
      },
    }
  }

  test('the catalog once and the list once at the start; nothing of the Regency is asked', async () => {
    const h = house()
    const c = createChats(h.session)
    let changes = 0
    c.onChange(() => { changes++ })
    assert.equal(c.loaded, false)
    c.start()
    c.start()
    await tick()
    assert.deepEqual(h.asked.sort(), [CATALOG, LIST].sort())
    assert.ok(!h.asked.includes(TREE))
    assert.equal(c.loaded, true)
    assert.equal(c.list?.directs[0]?.id, 's1')
    assert.equal(itemRowsOf(c.catalog).length, 1)
    assert.ok(changes >= 2)
  })

  test('`chats.changed` reads the list again, once per notice; a burst while a reading flies costs one more reading', async () => {
    const h = house()
    const c = createChats(h.session)
    c.start()
    await tick()
    assert.equal(c.reads, 1)
    assert.equal(c.heard(EVT.channelsChanged.code, {}), false, 'another family\'s notice is not taken')
    assert.equal(c.heard(EVT.chatsChanged.code, { directs: true, rooms: false }), true)
    await tick()
    assert.equal(c.reads, 2)
    const open = h.hold()
    c.heard(EVT.chatsChanged.code, { directs: true })
    await tick()
    for (let i = 0; i < 10; i++) c.heard(EVT.chatsChanged.code, { directs: true })
    h.set({ directs: [], rooms: [], channels: true, direct: true })
    open()
    await tick()
    await tick()
    assert.equal(c.reads, 4, 'the one in flight and one more for the ten notices')
    assert.deepEqual(c.list?.directs, [])
  })

  test('without the scope the list says so and holds nothing; a locked session is told and nothing is drawn; disposed, nothing more is read', async () => {
    const h = house()
    h.status(RES_STATUS.noScope)
    const c = createChats(h.session)
    c.start()
    await tick()
    assert.equal(c.problem, 'no-scope')
    assert.equal(c.list, undefined)

    const h2 = house()
    h2.status(RES_STATUS.locked)
    let locked = 0
    const c2 = createChats(h2.session, { onLocked: () => { locked++ } })
    c2.start()
    await tick()
    assert.equal(locked, 1)
    assert.equal(c2.loaded, false)
    c2.dispose()
    c2.heard(EVT.chatsChanged.code, {})
    await tick()
    assert.equal(c2.reads, 1)
  })
})
