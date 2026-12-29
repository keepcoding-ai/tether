// The Direto's face on the PC as data (extensions/for-agents/renderer/direct-model.ts): dedupe by id between the page and the
// feed, the cursor walking back, the card state, the draft kept on a refusal, and the window of the DOM. No DOM, no tetherd.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  cardOf, DirectModel, grown, itemOf, shifted, slideDown, slideUp, tailSpan, WINDOW_CAP, WINDOW_STEP,
} from '../../extensions/for-agents/renderer/direct-model.ts'
import { direct, directEngines, hasDirect } from '../../extensions/for-agents/renderer/direct.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'
import { FakeElement, loadView, page } from './support/channel-dom.ts'

const ev = (id: string, kind = 'agent', text = id): Record<string, unknown> => ({ id, kind, text })
const ids = (m: DirectModel): string[] => m.items.map(e => e.id)

describe('for-agents: the Direto face model', () => {
  test('an event keeps the known fields and drops the unknown; a bad one is no event', () => {
    assert.deepEqual(itemOf({ id: 'a', kind: 'me', text: 'oi', at: '2026-12-13T10:00:00Z', turn: 3, extra: { x: 1 } }), { id: 'a', kind: 'me', text: 'oi', at: '2026-12-13T10:00:00Z' })
    assert.equal(itemOf({ id: 'a', kind: 'weird', text: '' }), undefined)
    assert.equal(itemOf({ kind: 'me', text: '' }), undefined)
    assert.equal(itemOf(null), undefined)
  })

  test('the feed dedupes against the page, and early feed events merge after the first page', () => {
    const m = new DirectModel()
    // Opened first: the feed may speak before the page is read.
    assert.deepEqual(m.feed([ev('c'), ev('d')]).added, [])
    assert.equal(m.items.length, 0)
    m.page([ev('a'), ev('b'), ev('c')], 'cur-1', false)
    assert.deepEqual(ids(m), ['a', 'b', 'c', 'd'], 'c is in the page; d came early')
    const r = m.feed([ev('d'), ev('e'), ev('e')])
    assert.deepEqual(r.added.map(e => e.id), ['e'])
    assert.deepEqual(r.updated, [], 'the same content again changes nothing')
    assert.deepEqual(ids(m), ['a', 'b', 'c', 'd', 'e'])
  })

  test('a reply that grows comes again under the same id: it replaces the event in its place', () => {
    const m = new DirectModel()
    // Before the first page, the last of an id wins.
    m.feed([ev('r', 'agent', 'Começo'), ev('r', 'agent', 'Começo e meio')])
    m.page([ev('a'), ev('r', 'agent', 'Começo')], null, false)
    assert.deepEqual(m.items.map(e => e.text), ['a', 'Começo e meio'])
    m.feed([ev('b')])
    const r = m.feed([ev('r', 'agent', 'Começo e meio e fim'), { ...ev('b'), turn: 'end' }])
    assert.deepEqual(r.added, [])
    assert.deepEqual(r.updated.map(e => e.text), ['Começo e meio e fim'])
    assert.deepEqual(ids(m), ['a', 'r', 'b'], 'the grown reply keeps its place')
    assert.equal(m.items[m.indexOf('r')!]!.text, 'Começo e meio e fim')
    // New in a batch and grown in the same batch: one added, with the last text.
    const r2 = m.feed([ev('n', 'agent', 'x'), ev('n', 'agent', 'xy')])
    assert.deepEqual(r2.added.map(e => e.text), ['xy'])
    assert.deepEqual(r2.updated, [])
    // After a page back the places are known again.
    m.older([ev('z')], null)
    assert.equal(m.indexOf('r'), 2)
    m.feed([ev('r', 'agent', 'final')])
    assert.equal(m.items[2]!.text, 'final')
    // An image is a text mark, drawn as text.
    assert.equal(itemOf({ id: 'i', kind: 'me', text: 'olha [imagem]' })?.text, 'olha [imagem]')
  })

  test('older pages prepend through the cursor, never repeating, until the start', () => {
    const m = new DirectModel()
    m.page([ev('c'), ev('d')], 'cur-1', false)
    assert.equal(m.atStart, false)
    assert.equal(m.older([ev('a'), ev('b'), ev('c')], 'cur-0'), 2)
    assert.deepEqual(ids(m), ['a', 'b', 'c', 'd'])
    assert.equal(m.cursor, 'cur-0')
    assert.equal(m.older([ev('z')], null), 1)
    assert.equal(m.atStart, true)
    assert.deepEqual(ids(m), ['z', 'a', 'b', 'c', 'd'])
  })

  test('a reset forgets the page until it is read again; degraded is kept', () => {
    const m = new DirectModel()
    m.page([ev('a')], null, false)
    m.reset(true)
    assert.equal(m.loaded, false)
    assert.equal(m.degraded, true)
    assert.equal(m.items.length, 0)
    m.feed([ev('x')])
    m.page([ev('y')], null, false)
    assert.deepEqual(ids(m), ['y', 'x'])
  })

  test('the card: permission, question and dialog are cards; busy, idle and unknown are none', () => {
    const m = new DirectModel()
    m.setCard({ state: 'question', card: { title: 'Qual cor?', text: 'Qual cor?\n1. Azul', options: [{ id: '1', label: 'Azul' }, { id: '2', label: 'Verde' }] } })
    const asked = m.card
    assert.equal(asked.state, 'question')
    assert.deepEqual(asked.state === 'question' ? asked.card.options.map(o => o.id) : [], ['1', '2'])
    for (const state of ['busy', 'idle', 'unknown']) assert.deepEqual(cardOf({ state }), { state: 'none' })
    assert.deepEqual(cardOf({ state: 'permission' }), { state: 'none' }, 'no card body: nothing to answer')
    // An answer that went: the card is gone until the next one is read.
    m.answered({ ok: true })
    assert.equal(m.card.state as string, 'none')
    // `no-request`: the card is gone, with a note.
    m.setCard({ state: 'permission', card: { title: 'Rodar?', text: '', options: [{ id: 'yes', label: 'Sim' }] } })
    m.answered({ ok: false, reason: 'no-request' })
    assert.equal(m.card.state as string, 'none')
    assert.equal(m.note?.kind, 'no-request')
    // `with-user` keeps the card.
    m.setCard({ state: 'permission', card: { title: 'Rodar?', text: '', options: [{ id: 'yes', label: 'Sim' }] } })
    m.answered({ ok: false, reason: 'with-user' })
    assert.equal(m.card.state as string, 'permission')
    assert.equal(m.note?.kind, 'answer-with-user')
  })

  test('send: a refusal keeps the text as the draft with its note; a send clears it', () => {
    const m = new DirectModel()
    m.sent('olá', { ok: false, reason: 'with-user' })
    assert.equal(m.draft, 'olá')
    assert.equal(m.note?.kind, 'with-user')
    m.sent('olá', { ok: false, reason: 'busy' })
    assert.equal(m.note?.kind, 'busy')
    m.sent('olá', { ok: false, reason: 'something-new' })
    assert.deepEqual(m.note, { kind: 'failed', detail: 'something-new' })
    m.sendFailed('olá', 'sem conexão')
    assert.equal(m.draft, 'olá')
    m.sent('olá', { ok: true })
    assert.equal(m.draft, '')
    assert.equal(m.note, undefined)
  })

  test('the window holds at most WINDOW_CAP events and slides by WINDOW_STEP', () => {
    assert.deepEqual(tailSpan(1000), { start: 1000 - WINDOW_CAP, end: 1000 })
    assert.deepEqual(tailSpan(10), { start: 0, end: 10 })
    const w = tailSpan(1000)
    const up = slideUp(w)
    assert.equal(up.start, w.start - WINDOW_STEP)
    assert.ok(up.end - up.start <= WINDOW_CAP)
    assert.deepEqual(slideDown(up, 1000), w)
    // Prepended items move the indexes, not the rows on screen.
    assert.deepEqual(shifted({ start: 0, end: 10 }, 5), { start: 5, end: 15 })
    // At the end it follows (cut at the top); scrolled up it stays.
    assert.deepEqual(grown({ start: 0, end: WINDOW_CAP }, WINDOW_CAP, WINDOW_CAP + 3), { start: 3, end: WINDOW_CAP + 3 })
    const up2 = { start: 10, end: 60 }
    assert.equal(grown(up2, 200, 205), up2)
  })

  test('the engines that declare the Direto are the ones whose manifest says remote use direct', () => {
    const e = directEngines(manifests)
    assert.ok(e.has('claude') && e.has('codex'), [...e].join(','))
    assert.ok(!e.has('shell'))
  })

  test('a derived agent has the Direto when its base declares it, and only then', () => {
    const engines = new Set(['claude', 'codex'])
    const bases: Record<string, string> = { portia: 'claude', other: 'gemini' }
    const baseOf = (k: string): string | undefined => bases[k]
    assert.equal(hasDirect(engines, 'claude', baseOf), true)
    assert.equal(hasDirect(engines, 'portia', baseOf), true, 'derived from claude')
    assert.equal(hasDirect(engines, 'other', baseOf), false, 'its base does not declare it (or its extension is off)')
    assert.equal(hasDirect(engines, 'shell', baseOf), false)
    assert.equal(hasDirect(engines, undefined, baseOf), false)
  })

  test('the engines come from the extensions that are on in the window, not from the whole catalog', () => {
    const outside = (id: string): ExtensionManifest => ({ id, displayName: id, contributes: { remote: [{ id: `${id}-engine`, use: 'direct', title: id }] } }) as unknown as ExtensionManifest
    const enginesOf = (on: readonly ExtensionManifest[]): string[] => {
      let probe: (() => { engines: string[] }) | undefined
      const none = (): { dispose(): void } => ({ dispose() {} })
      const ui = {
        extensions: { on: () => on },
        panes: { registerFace: none, tabMenu: none },
        commands: { registerCommand: none },
        test: { expose: (_name: string, read: () => { engines: string[] }) => { probe = read } },
      }
      for (const d of direct(ui as never)) d.dispose()
      return probe!().engines
    }
    assert.deepEqual(enginesOf([outside('off-one')]), ['off-one-engine'])
    assert.deepEqual(enginesOf([]), [])
    assert.deepEqual(enginesOf(manifests.filter(m => m.id === 'claude')).includes('off-one-engine'), false)
  })

  test('with the Canais extension off the Direto is still offered, and it mounts the channel\'s view itself (no clip)', async () => {
    const tick = (): Promise<void> => new Promise(resolve => { setImmediate(resolve) })
    // A bundle of its own: the channels' feed in it was never published (the Canais extension off).
    const mod = await loadView<{ direct: typeof direct }>('extensions/for-agents/renderer/direct.ts')
    type Spec = { mount(host: FakeElement, paneId: string): { focus(): void; dispose(): void }; toggle(paneId: string): { label: string } | undefined }
    let spec: Spec | undefined
    const asked: string[] = []
    let released: string | undefined
    const none = (): { dispose(): void } => ({ dispose() {} })
    const ui = {
      extensions: { on: () => manifests },
      panes: {
        registerFace: (_id: string, s: Spec) => { spec = s; return none() }, tabMenu: none, describe: () => ({ agent: 'claude' }),
        faceOf: () => undefined, setFace() {}, personEmblem: () => undefined, onDidChangeMarks: none, peek() {}, identityMenu() {},
      },
      agents: { get: () => undefined, nameOf: () => 'ana' },
      commands: { registerCommand: none, run: async () => 'ran' },
      daemon: {
        request: async (name: string) => { asked.push(name); return name === 'direct.read' ? { events: [{ id: 'a', kind: 'agent', text: 'Olá', pos: 1024, at: '2026-12-15T10:00:00.000Z' }], cursor: null } : name === 'direct.open' && released ? { released } : {} },
        onEvent: none,
      },
      settings: { get: () => undefined },
      desks: { tree: () => ({ desks: [] }), onDidChangeTree: none },
      links: { follow() {}, resolvePath: () => undefined, showMenu() {}, element: () => new FakeElement('a') },
      menus: { context() {} }, dialogs: { ask: async () => ({}) }, toast: { show() {} }, shell: { writeClipboard() {} },
      keybindings: { table: () => ({ bindingsOf: () => [], hint: () => '' }) },
      test: { expose() {} },
    }
    // The app's hover bar (the core's action bar) asks main for the menus' state: a stand-in that never answers.
    const win = ((globalThis as { window?: object }).window ?? globalThis) as { tether?: unknown }
    const hadTether = win.tether
    win.tether = { onUi() {}, getUi: () => new Promise(() => {}) }
    const ds = mod.direct(ui as never)
    assert.equal(spec!.toggle('p1')?.label, 'Abrir o Direto', 'offered with the Canais extension off')
    page.body.replaceChildren()
    const where = new FakeElement('div')
    page.body.append(where)
    const face = spec!.mount(where, 'p1')
    await tick(); await tick(); await tick()
    const pane = where.querySelector('.ch-pane')
    assert.ok(pane, 'the channel\'s view, the same piece')
    assert.ok(pane.classList.contains('fa-direct'))
    assert.match(pane.querySelector('.ch-msg')?.textContent ?? '', /Olá/)
    assert.ok(pane.querySelector('.ch-say .ch-field'), 'the box')
    assert.equal(pane.querySelector('.ch-say .ch-clip'), null, 'no clip: the files need the channels\' main side')
    assert.equal(where.querySelector('.fa-direct-off'), null, 'never the old "not available" note')
    assert.ok(asked.includes('direct.open') && asked.includes('direct.read'))
    // Another one opened, and the house let this one go for it: it stays drawn, says so, and a click opens it again.
    released = 'p1'
    const other = new FakeElement('div')
    page.body.append(other)
    const second = spec!.mount(other, 'p2')
    await tick(); await tick(); await tick()
    released = undefined
    const bar = pane.querySelector('.fa-stopped')
    assert.match(bar?.textContent ?? '', /parou de se atualizar/)
    assert.match(pane.querySelector('.ch-msg')?.textContent ?? '', /Olá/, 'what was in sight stays')
    assert.equal(other.querySelector('.fa-stopped'), null)
    const opens = asked.filter(n => n === 'direct.open').length
    bar!.querySelector('button')!.click()
    await tick(); await tick()
    assert.equal(pane.querySelector('.fa-stopped'), null)
    assert.equal(asked.filter(n => n === 'direct.open').length, opens + 1)
    second.dispose()
    face.dispose()
    assert.ok(asked.includes('direct.close'), 'closed with its face')
    for (const d of ds) d.dispose()
    win.tether = hadTether
  })
})
