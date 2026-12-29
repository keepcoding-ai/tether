// The owner of a board as one piece: the whole composition is the target, and its gestures (click, Alt+click, right click) lead to
// the agent. The page is a stand-in: layout, hover and the app's real menu are not proven here.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { ContextMenuItem, ContextMenuRow, TetherUi } from '../../app/renderer/ext-api.ts'
import { identityOf } from '../../app/renderer/agent-identity-rules.ts'
import { agentPiece, DrawnOwners, ownerLinks, whoOf, type OwnerLinks } from '../../extensions/boards/renderer/agent-piece.ts'
import { buildCard, buildWho, cardSig, cardView } from '../../extensions/boards/renderer/card.ts'
import { reconcile } from '../../extensions/boards/renderer/dom.ts'
import { shareBeings } from '../../extensions/for-agents/renderer/owner-name.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { FakeElement, page } from './support/channel-dom.ts'

page.body = new FakeElement('body')
Object.assign(globalThis, { document: page })
Object.assign(page, { createElementNS: (_ns: string, tag: string) => new FakeElement(tag) })

const EMBLEM = { name: 'Regente', color: 'yellow', icon: 'crown' } as const

function rig(o: { placed?: false; alive?: boolean; known?: boolean; emblem?: boolean } = {}) {
  const log: string[] = []
  const menus: { x: number; y: number; rows: readonly ContextMenuRow[] }[] = []
  const pane = o.known === false ? undefined : { kind: 'claude', paneId: 's_a', alive: o.alive ?? true, ...(o.placed === false ? { placed: false as const } : {}) }
  const ui = {
    agents: { get: () => pane, nameOf: () => 'Nilo', focus: (s: string) => { log.push(`focus ${s}`); return true } },
    desks: { tree: () => ({ desks: [] }), wake: async () => {} },
    panes: {
      personEmblem: () => (o.emblem ? EMBLEM : undefined),
      peek: (s: string) => { log.push(`peek ${s}`) },
      identityMenu: (id: string, opts?: { at?: { x: number; y: number } }) => {
        log.push(`identity ${id} ${JSON.stringify(opts?.at)}`)
        return ['pane.rename', 'tab.emblem', 'tab.hue'].map((x) => ({ id: x, icon: 'tag', label: x, run: () => {} }))
      },
    },
    menus: { context: (x: number, y: number, rows: readonly ContextMenuRow[]) => { menus.push({ x, y, rows }) } },
    shell: { writeClipboard: (t: string) => { log.push(`clip ${t}`) } },
    toast: { show: (t: { text: string }) => { log.push(`toast ${t.text}`) } },
  } as unknown as TetherUi
  const links = ownerLinks(ui)
  const who = whoOf('s_a', 'Antigo', links)
  const piece = agentPiece('s_a', who.face!, who.ownerLink as 'link' | 'gone', links) as unknown as FakeElement
  return { log, menus, links, who, piece }
}
const parts = (piece: FakeElement): string[] => piece.children.map((c) => c.className.split(' ')[0]!)
const click = (at: FakeElement, init: Record<string, unknown> = {}): void => { at.fire('click', init) }

describe('the composition', () => {
  test('a button: engine, emblem, name; the name is the live one and a reader hears it once', () => {
    const { piece, who } = rig({ emblem: true })
    assert.equal(who.owner, 'Nilo')
    assert.equal(piece.tagName, 'BUTTON')
    assert.equal(piece.className.split(' ').slice(0, 2).join(' '), 'bd-who ag')
    assert.deepEqual(parts(piece), ['ch-em', 'emb-chip', 'ch-agent'])
    // No engine is registered here, so the engine's label is its kind.
    assert.equal(piece.getAttribute('aria-label'), 'claude, emblema Regente: Nilo')
    assert.deepEqual(piece.children.slice(0, 2).map((c) => c.getAttribute('aria-hidden')), ['true', 'true'])
    assert.equal(piece.title, 'Nilo\nClique: ir para a guia · Alt+clique ou botão direito: espiar')
    assert.equal(piece.getAttribute('tabindex'), null)
    assert.equal(piece.getAttribute('role'), null)
  })
  test('without an emblem, the letter', () => {
    assert.deepEqual(parts(rig().piece), ['ch-em', 'aid-letter', 'ch-agent'])
  })
  test('one target: the engine, the emblem and the name each lead to the agent', () => {
    const { piece, log } = rig({ emblem: true })
    for (const part of piece.children) click(part)
    assert.deepEqual(log, ['focus s_a', 'focus s_a', 'focus s_a'])
  })
  test('Alt+click peeks; an agent with no pane peeks on the plain click and says so', () => {
    const open = rig()
    click(open.piece, { altKey: true })
    assert.deepEqual(open.log, ['peek s_a'])
    const loose = rig({ placed: false })
    assert.equal(loose.piece.title, 'Nilo\nSem mesa. Clique ou botão direito: espiar')
    click(loose.piece)
    assert.deepEqual(loose.log, ['peek s_a'])
  })
  test('gone: the same composition, dim, no button, no click and no menu of its own', () => {
    const { piece, log, menus } = rig({ placed: false, alive: false })
    assert.equal(piece.tagName, 'SPAN')
    assert.ok(piece.classList.contains('gone'))
    assert.deepEqual(parts(piece), ['ch-em', 'aid-letter', 'ch-agent'])
    assert.equal(piece.title, 'não está mais aberto')
    let above = 0
    const card = new FakeElement('article')
    card.addEventListener('contextmenu', () => { above++ })
    card.append(piece)
    piece.fire('contextmenu', { clientX: 1, clientY: 1 })
    click(piece)
    assert.deepEqual([above, log.length, menus.length], [1, 0, 0])
  })
  test('gone and unknown: only the letter and the issue\'s name', () => {
    const { piece, who } = rig({ known: false })
    assert.equal(who.ownerLink, 'gone')
    assert.deepEqual(parts(piece), ['aid-letter', 'ch-agent'])
    assert.equal(piece.children[0]!.textContent, 'A')
    assert.equal(piece.getAttribute('aria-label'), 'Antigo')
  })
  test('a being that is there: its circle and its name, no engine, not gone and nothing to click', () => {
    const marks: Record<string, unknown> = { 'being-ana': { name: 'Ana Luz', type: 'soul' } }
    const objects = { get: (_kind: string, id: string) => marks[id], onDidChange: () => ({ dispose() {} }) }
    const shared = shareBeings({ objects } as unknown as Parameters<typeof shareBeings>[0])
    try {
      const { links, log } = rig({ known: false })
      const who = whoOf('being-ana', 'Antigo', links)
      assert.equal(who.ownerLink, 'being')
      assert.equal(who.owner, 'Ana Luz')
      const card = buildWho(who, links) as unknown as FakeElement
      assert.equal(card.tagName, 'SPAN')
      assert.deepEqual(parts(card), ['aid-letter', 'ch-agent'])
      assert.ok(card.children[0]!.classList.contains('aid-round'))
      assert.equal(card.classList.contains('gone'), false)
      click(card)
      assert.deepEqual(log, [])
      assert.equal(whoOf('being-bia', 'Bia', links).ownerLink, 'gone', 'a removed being is gone')
    } finally { for (const d of shared) d.dispose() }
  })
  test('no owner, the person, or no links: no face', () => {
    const links: OwnerLinks = { get: () => ({ alive: true }), focus: () => true }
    assert.equal(whoOf(undefined, 'sem dono', links).face, undefined)
    assert.equal(whoOf('user', 'Você', links).face, undefined)
    assert.equal(whoOf('s_a', 'Ana', undefined).face, undefined)
  })
})

describe('an identity that changes while drawn', () => {
  const sum = (n: number, owner: string): Summary => ({
    id: `i_${n}`, number: n, title: `Issue ${n}`, stage: 'doing', owner, ownerName: owner, to: 'user', toName: 'Você', openedBy: 's', openedByName: 'S', tags: [],
    created: '2026-12-01T10:00:00.000Z', updated: '2026-12-02T10:00:00.000Z', withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
    counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 },
  })

  test('only that agent\'s cards are rebuilt; a change of state alone rebuilds nothing', () => {
    const names: Record<string, string> = { s_a: 'Ana', s_b: 'Bia' }
    const drawn = new DrawnOwners()
    const links: OwnerLinks = {
      get: () => ({ alive: true }), focus: () => true,
      identity: (s) => identityOf({ kind: 'claude', name: names[s]!, seed: s }),
    }
    const noting: OwnerLinks = { ...links, drew: (s, k) => { drawn.note(s, k) } }
    const column = new FakeElement('div')
    const items = [sum(1, 's_a'), sum(2, 's_b'), sum(3, 's_a')]
    const paint = (): number => reconcile(column as unknown as HTMLElement, items.map((s) => cardView(s, 0, noting)), (v) => v.id, cardSig, (v) => buildCard(v, noting)).length
    assert.equal(paint(), 3)
    assert.equal(drawn.stale('s_a', links), false)
    assert.equal(drawn.stale(undefined, links), false)
    assert.equal(drawn.has('s_zz'), false)
    names.s_a = 'Alice'
    assert.equal(drawn.stale('s_b', links), false)
    assert.equal(drawn.stale(undefined, links), true)
    assert.equal(paint(), 2)
    assert.equal(drawn.stale(undefined, links), false)
  })
})

describe('the menu of the name', () => {
  const ids = (rows: readonly ContextMenuRow[]): string[] => rows.map((r) => (r === 'sep' ? '|' : 'heading' in r ? `# ${r.heading}` : r.id!))
  const run = (rows: readonly ContextMenuRow[], id: string): void => { (rows.find((r) => typeof r !== 'string' && 'id' in r && r.id === id) as ContextMenuItem).run() }

  test('at the pointer, in the order of the study', () => {
    const { piece, menus, log } = rig()
    piece.fire('contextmenu', { clientX: 4, clientY: 6 })
    assert.equal(menus.length, 1)
    assert.deepEqual([menus[0]!.x, menus[0]!.y], [4, 6])
    assert.deepEqual(ids(menus[0]!.rows), ['# Nilo', 'boards.agent-go', 'boards.agent-peek', 'pane.rename', 'tab.emblem', 'tab.hue', '|', 'boards.agent-copy'])
    assert.deepEqual(log, ['identity s_a {"x":4,"y":6}'])
    log.length = 0
    for (const id of ['boards.agent-go', 'boards.agent-peek', 'boards.agent-copy']) run(menus[0]!.rows, id)
    assert.deepEqual(log, ['focus s_a', 'peek s_a', 'clip tether://tab/s_a', 'toast Link copiado'])
  })
  test('the menu key gives no coordinates: under the piece; with no pane there is no "go"', () => {
    const { piece, menus } = rig({ placed: false })
    piece.fire('contextmenu', { clientX: 0, clientY: 0 })
    assert.deepEqual([menus[0]!.x, menus[0]!.y], [0, 0])
    assert.equal(ids(menus[0]!.rows).includes('boards.agent-go'), false)
  })
})
