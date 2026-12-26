// The issue and its channel: the strip in the channel's header (which issue is in focus and what moves it, the others behind "+N", the
// line "now", the reading kept by events and told per channel), the bar's word, the ⋯ rows of each state and their requests, and "Discutir" taking the
// issue or an item, quoted with its link, to the channel's door (the quick view when the door says no). Counts and calls, never time.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { refusal, setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { ISSUE_ID, Scene } from './issues-screen-fixture.ts'
import { channelNameFor, channelRowIds, channelWord, currentOf, discussIn, isNewTie, issueQuote, startOf } from '../../extensions/issues/renderer/channel-rules.ts'
import { ChannelDirectory } from '../../extensions/issues/renderer/channel-directory.ts'
import { ChannelStrips, CLOSED_PAGE, MOST_CHANNELS, nowText, type StripClient } from '../../extensions/issues/renderer/channel-strip.ts'
import type { ListArgs } from '../../extensions/issues/renderer/client.ts'
import { propsOf } from '../../extensions/issues/renderer/view-rules.ts'
import type { Summary } from '../../extensions/issues/schema.ts'

/** A summary by hand: only what the strip reads is named. */
function sum(id: string, o: Partial<Summary> = {}): Summary {
  return {
    id, number: id.charCodeAt(0) - 96, title: `Issue ${id}`, stage: 'doing', to: 'user', toName: 'Você', openedBy: 'user', openedByName: 'Você', tags: [],
    created: '2026-12-12T09:00:00.000Z', updated: '2026-12-12T10:00:00.000Z', withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
    counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...o,
  }
}
const at = (m: number): string => new Date(Date.parse('2026-12-12T10:00:00.000Z') + m * 60_000).toISOString()

describe('which issue the channel shows', () => {
  test('it starts on the open one tied last, whatever changed since; the other open ones are behind +N, last tied first; closed ones are not there', () => {
    const a = sum('a', { channelAt: at(1), updated: at(9) }), b = sum('b', { channelAt: at(5) }), c = sum('c', { channelAt: at(9), stage: 'closed', closedAt: at(9) }), d = sum('d', { channelAt: at(3) })
    const r = currentOf([a, b, c, d])
    assert.equal(r?.current.id, 'b')
    assert.deepEqual(r?.others.map((s) => s.id), ['d', 'a'])
    assert.equal(currentOf([]), undefined)
    assert.equal(currentOf([sum('a', { created: at(7) }), b])?.current.id, 'a', 'no tie time: counts from the creation')
    assert.equal(startOf([a, b])?.id, 'b')
  })

  test('the focus wins while it is there, open or closed; with no open one, the one closed last', () => {
    const a = sum('a', { channelAt: at(1) }), b = sum('b', { channelAt: at(5) })
    assert.equal(currentOf([a, b], 'a')?.current.id, 'a')
    assert.deepEqual(currentOf([a, b], 'a')?.others.map((s) => s.id), ['b'])
    const closedA = { ...a, stage: 'closed' as const, closedAt: at(8), updated: at(8) }
    const closedB = { ...b, stage: 'closed' as const, closedAt: at(6), updated: at(20) }
    assert.deepEqual([currentOf([closedA, b], 'a')?.current.id, currentOf([closedA, b], 'a')?.others.map((s) => s.id)], ['a', ['b']])
    assert.equal(currentOf([closedB, closedA])?.current.id, 'a', 'by the closing, not by the last change')
    assert.deepEqual(currentOf([closedB, closedA])?.others, [])
  })

  test('`within` is left out of the view: the open one tied last stands in, and a closed one only where no issue is open', () => {
    const a = sum('a', { channelAt: at(9) }), b = sum('b', { channelAt: at(5) }), c = sum('c', { stage: 'closed', closedAt: at(2) })
    assert.equal(currentOf([a, b, c], 'a', 'a')?.current.id, 'b')
    assert.equal(currentOf([a, c], 'a', 'a'), undefined, 'the channel has an open issue: no closed one stands in')
    assert.equal(currentOf([{ ...a, stage: 'closed', closedAt: at(3) }, c], 'a', 'a')?.current.id, 'c')
  })

  test('a new tie is an open issue whose tie is newer than every other held', () => {
    const a = sum('a', { channelAt: at(5) }), b = sum('b', { channelAt: at(7) })
    assert.equal(isNewTie(b, undefined, [a], at(6)), true)
    assert.equal(isNewTie(b, b, [a, b], at(6)), false, 'held with that tie: a change or a reopening')
    assert.equal(isNewTie(sum('c', { channelAt: at(3) }), undefined, [a], at(0)), false)
    assert.equal(isNewTie({ ...b, stage: 'closed', closedAt: at(8) }, undefined, [a], at(6)), false)
    assert.equal(isNewTie(b, undefined, [a], at(7)), false, 'tied before the reading: reopened or woken, held or not')
  })

  test('a closed one says who closed it and with whose approval', () => {
    const closed = { stage: 'closed' as const, closedAt: at(1) }
    assert.equal(nowText(sum('a', { ...closed, owner: 'a1', ownerName: 'ana' })), 'Encerrada por ana com o seu aval')
    assert.equal(nowText(sum('a', { ...closed, owner: 'a1', ownerName: 'ana', to: 'rita', toName: 'Rita' })), 'Encerrada por ana com o aval de Rita')
    assert.equal(nowText(sum('a', closed)), 'Encerrada com o seu aval')
  })

  test('"now" is the line the issue tab shows: who does what, plus how many others are being done; nothing when nothing is', () => {
    assert.equal(nowText(sum('a', { owner: 'a1', ownerName: 'ana', now: 'ler a planta', counts: { planned: 0, doing: 3, blocked: 0, done: 0, parked: 0 } })), 'ana faz: ler a planta +2')
    assert.equal(nowText(sum('b', { now: 'sem dono', counts: { planned: 0, doing: 1, blocked: 0, done: 0, parked: 0 } })), 'sem dono')
    assert.equal(nowText(sum('c', { now: 'x' })), 'Nada em curso.', 'no leaf doing: the header says it is idle, so does the strip')
    const doing = { planned: 0, doing: 2, blocked: 0, done: 0, parked: 0 }
    assert.equal(nowText(sum('d', { questions: 1, delivered: 2, withYou: 3 })), 'com você: 1 pergunta, 2 entregas')
    assert.equal(nowText(sum('d', { questions: 1, choices: 2, withYou: 3 })), 'com você: 1 pergunta, 2 versões para escolher')
    assert.equal(nowText(sum('e', { to: 'rita', toName: 'Rita', delivered: 2 })), 'Rita confere 2 entregas')
    assert.equal(nowText(sum('f', { pause: { kind: 'suspended', at: at(0) } as Summary['pause'] })), 'Parada: ninguém mexe nela até voltar.')
    assert.equal(nowText(sum('g', { pause: { kind: 'hibernated', at: at(0) } as Summary['pause'] })), 'Dormindo: ninguém mexe nela até voltar.')
    assert.equal(nowText(sum('h', { to: 'rita', toName: 'Rita', delivered: 1, questions: 1, withYou: 1, owner: 'a1', ownerName: 'ana', now: 'passo', counts: doing })), 'com você: 1 pergunta · ana faz: passo +1 · Rita confere 1 entrega')
  })
})

describe('the strip provider', () => {
  /** A client over a table of lists, counting the readings; the events are fired by the test. */
  function rig(table: Record<string, Summary[]>) {
    const asked: ListArgs[] = []
    const gates: (() => void)[] = []
    let hold = false
    const seen = new Set<(id: string, s: Summary | undefined) => void>()
    const client: StripClient = {
      list: (args) => {
        asked.push(args)
        const closed = args.stage?.includes('closed') === true
        const all = (table[args.channel ?? ''] ?? []).filter((s) => (s.closedAt !== undefined) === closed && (closed || (s.pause?.kind === 'hibernated') === (args.pause === 'hibernated')))
        if (closed) all.sort((a, b) => (a.updated < b.updated ? 1 : -1))
        const from = Number(args.cursor ?? 0), to = from + (args.limit ?? 50)
        const page = { issues: all.slice(from, to), ...(all.length > to ? { next: String(to) } : {}) }
        return hold ? new Promise((res) => { gates.push(() => { res(page) }) }) : Promise.resolve(page)
      },
      onSeen: (l) => { seen.add(l); return { dispose: () => { seen.delete(l) } } },
    }
    const opened: string[] = []
    const discussed: { issue: string; channel: string }[] = []
    const strips = new ChannelStrips(client, { open: (i) => { opened.push(i) }, discuss: (i, c) => { discussed.push({ issue: i.id, channel: c }) } }, () => new Date(at(0)))
    const told: (readonly string[] | undefined)[] = []
    strips.onDidChange((ids) => { told.push(ids) })
    return {
      strips, asked, opened, discussed, told, table, seen: () => seen.size,
      emit: (id: string, s: Summary | undefined) => { for (const l of [...seen]) l(id, s) },
      hold: (on: boolean) => { hold = on }, release: () => { for (const g of gates.splice(0)) g() },
    }
  }

  test('focusOf says the issue in focus without reading, without touching the order of the held channels, and follows "+N"', async () => {
    const a = sum('a', { channel: 'c1', updated: at(1) }), b = sum('b', { channel: 'c1', updated: at(5) })
    const r = rig({ c1: [a, b], c2: [sum('c', { channel: 'c2' })] })
    assert.equal(r.strips.focusOf('c1'), undefined, 'not read yet')
    assert.deepEqual(r.asked, [], 'asking focus reads nothing')
    r.strips.stripOf('c1'); await tick(); r.strips.stripOf('c2'); await tick()
    const order = (): string[] => [...(r.strips as unknown as { held: Map<string, unknown> }).held.keys()]
    assert.deepEqual(order(), ['c1', 'c2'])
    assert.equal(r.strips.focusOf('c1')?.id, 'b')
    assert.deepEqual(order(), ['c1', 'c2'], 'c1 did not become the most recent')
    r.strips.stripOf('c1')!.switchTo?.('a')
    assert.equal(r.strips.focusOf('c1')?.id, 'a')
    assert.equal(r.asked.length, 4)
  })

  test('holds says whether the channel still has the issue, reading nothing', async () => {
    const a = sum('a', { channel: 'c1' }), b = sum('b', { channel: 'c1' })
    const r = rig({ c1: [a, b] })
    assert.equal(r.strips.holds('c1', 'a'), false, 'not read yet')
    r.strips.stripOf('c1'); await tick()
    assert.equal(r.strips.holds('c1', 'a'), true)
    r.emit('a', sum('a', { channel: 'c9', updated: at(20) }))
    assert.equal(r.strips.holds('c1', 'a'), false)
    assert.equal(r.strips.holds('c1', 'b'), true)
    assert.equal(r.strips.holds('c2', 'b'), false)
    assert.equal(r.asked.length, 2)
  })

  test('the first ask reads the channel once (list {channel}) and says nothing yet; the answer tells that channel and the strip appears', async () => {
    const a = sum('a', { channel: 'c1', updated: at(1), stage: 'planning' }), b = sum('b', { channel: 'c1', updated: at(5), owner: 'a1', ownerName: 'ana', now: 'passo 2', counts: { planned: 0, doing: 1, blocked: 0, done: 0, parked: 0 }, withYou: 2, questions: 2 })
    const r = rig({ c1: [a, b] })
    assert.equal(r.strips.stripOf('c1'), undefined)
    assert.equal(r.strips.stripOf('c1'), undefined, 'asked again while reading: still one reading')
    assert.deepEqual(r.asked, [{ channel: 'c1', limit: 200 }, { channel: 'c1', pause: 'hibernated', open_only: true, limit: 200 }])
    await tick()
    assert.deepEqual(r.told, [['c1']])
    const s = r.strips.stripOf('c1')!
    assert.equal(s.flag, 'andando')
    assert.equal(s.title, '#2 Issue b')
    assert.equal(s.now, 'com você: 2 perguntas · ana faz: passo 2')
    assert.deepEqual(s.others, [{ id: 'a', title: '#1 Issue a' }])
    s.open()
    s.discuss?.()
    assert.deepEqual(r.opened, ['b'])
    assert.deepEqual(r.discussed, [{ issue: 'b', channel: 'c1' }])
    assert.equal(r.asked.length, 2, 'drawing again reads nothing')
  })

  test('an issue with something waiting for the person is hot in the +N', async () => {
    const r = rig({ c1: [sum('a', { channel: 'c1', updated: at(1), withYou: 1 }), sum('b', { channel: 'c1', updated: at(5) })] })
    r.strips.stripOf('c1'); await tick()
    assert.deepEqual(r.strips.stripOf('c1')?.others, [{ id: 'a', title: '#1 Issue a', hot: true }])
  })

  test('inside the issue\'s own tab its strip is gone: the others alone, and the "+N" counts them alone', async () => {
    const r = rig({ c1: [sum('a', { channel: 'c1', updated: at(1) })] })
    r.strips.stripOf('c1', 'a'); await tick()
    assert.equal(r.strips.stripOf('c1', 'a'), undefined, 'the only issue of the channel: nothing to show')
    r.emit('b', sum('b', { channel: 'c1', channelAt: at(4) }))
    assert.deepEqual([r.strips.stripOf('c1', 'a')?.title, r.strips.stripOf('c1', 'a')?.others], ['#2 Issue b', undefined])
    r.emit('c', sum('c', { channel: 'c1', channelAt: at(3) }))
    assert.deepEqual(r.strips.stripOf('c1', 'a')?.others, [{ id: 'c', title: '#3 Issue c' }])
    assert.deepEqual(r.strips.stripOf('c1')?.others, [{ id: 'c', title: '#3 Issue c' }, { id: 'a', title: '#1 Issue a' }], 'anywhere else it is as it was')
    r.strips.stripOf('c1')!.switchTo!('a')
    assert.deepEqual([r.strips.stripOf('c1')?.title, r.strips.stripOf('c1', 'a')?.title], ['#1 Issue a', '#2 Issue b'], 'chosen in the channel, it still does not come back to its own tab')
  })

  test('an event of a held channel tells that channel only; an event of a channel nobody asked about costs nothing (no list, no tell)', async () => {
    const r = rig({ c1: [sum('a', { channel: 'c1', updated: at(1) })], c2: [sum('x', { channel: 'c2' })] })
    r.strips.stripOf('c1'); await tick(); r.told.length = 0
    r.emit('a', sum('a', { channel: 'c1', updated: at(7), title: 'Novo título' }))
    assert.deepEqual(r.told, [['c1']])
    assert.equal(r.strips.stripOf('c1')?.title, '#1 Novo título')
    r.told.length = 0
    r.emit('x', sum('x', { channel: 'c2', updated: at(8) }))
    r.emit('z', sum('z', { updated: at(8) }))
    r.emit('gone', undefined)
    assert.deepEqual(r.told, [])
    assert.deepEqual(r.asked.map((q) => q.channel), ['c1', 'c1'], 'c2 was never asked about')
    assert.equal(r.strips.channels, 1)
  })

  test('an issue moved from a channel to another leaves the first and enters the second (when held); unlinked, it only leaves', async () => {
    const r = rig({ c1: [sum('a', { channel: 'c1', updated: at(1) })], c2: [sum('b', { channel: 'c2', updated: at(2) })] })
    r.strips.stripOf('c1'); r.strips.stripOf('c2'); await tick(); r.told.length = 0
    r.emit('a', sum('a', { channel: 'c2', channelAt: at(9), updated: at(9) }))
    assert.deepEqual(r.told.map((t) => [...(t ?? [])].sort()), [['c1', 'c2']])
    assert.equal(r.strips.stripOf('c1'), undefined)
    assert.equal(r.strips.stripOf('c2')?.title, '#1 Issue a')
    await tick(); r.told.length = 0
    r.emit('a', sum('a', { updated: at(10) }))
    assert.deepEqual(r.told, [['c2']])
    assert.equal(r.strips.stripOf('c2')?.title, '#2 Issue b')
  })

  test('an event that comes while the reading is out is not lost: it is laid over the answer', async () => {
    const r = rig({ c1: [sum('a', { channel: 'c1', updated: at(1), title: 'Velho' })] })
    r.hold(true)
    r.strips.stripOf('c1')
    r.emit('a', sum('a', { channel: 'c1', channelAt: at(9), updated: at(9), title: 'Novo' }))
    r.emit('b', sum('b', { channel: 'c1', updated: at(3) }))
    r.release(); await tick()
    const s = r.strips.stripOf('c1')!
    assert.equal(s.title, '#1 Novo')
    assert.deepEqual(s.others?.map((o) => o.id), ['b'])
  })

  test('+N switches the strip to that issue, telling only the channel; an id that is not behind +N does nothing', async () => {
    const r = rig({ c1: [sum('a', { channel: 'c1', updated: at(1) }), sum('b', { channel: 'c1', updated: at(5) })] })
    r.strips.stripOf('c1'); await tick(); r.told.length = 0
    r.strips.stripOf('c1')!.switchTo?.('nope')
    assert.deepEqual(r.told, [])
    r.strips.stripOf('c1')!.switchTo?.('a')
    assert.deepEqual(r.told, [['c1']])
    const s = r.strips.stripOf('c1')!
    assert.equal(s.title, '#1 Issue a')
    assert.deepEqual(s.others?.map((o) => o.id), ['b'])
  })

  test('the channels kept are bounded; dispose drops the listening and everything held', async () => {
    const table: Record<string, Summary[]> = {}
    for (let i = 0; i < MOST_CHANNELS + 5; i++) table[`k${i}`] = [sum(`i${i}`, { channel: `k${i}` })]
    const r = rig(table)
    for (const c of Object.keys(table)) { r.strips.stripOf(c); await tick() }
    assert.equal(r.strips.channels, MOST_CHANNELS)
    assert.equal(r.seen(), 1)
    r.strips.dispose()
    assert.equal(r.seen(), 0)
    assert.equal(r.strips.channels, 0)
  })

  test('a reading that fails leaves nothing held: the next ask reads again', async () => {
    let fail = true
    const seen = new Set<unknown>()
    const client: StripClient = {
      list: () => (fail ? Promise.reject(new Error('sem conexão')) : Promise.resolve({ issues: [sum('a', { channel: 'c1' })] })),
      onSeen: (l) => { seen.add(l); return { dispose: () => {} } },
    }
    const strips = new ChannelStrips(client, { open: () => {}, discuss: () => {} })
    const warn = console.warn
    const said: string[] = []
    console.warn = (m: string) => { said.push(m) }
    try { strips.stripOf('c1'); await tick() } finally { console.warn = warn }
    assert.equal(said.length, 1)
    assert.match(said[0]!, /c1.*sem conexão/)
    fail = false
    strips.stripOf('c1'); await tick()
    assert.equal(strips.stripOf('c1')?.title, '#1 Issue a')
  })
})

describe('the issues open again after a while with none readable', () => {
  test('a refused channel comes back with nobody touching it, and a held one keeps its strip while it is read once more', async () => {
    let shut = false
    let title = 'Antes'
    let asked = 0
    const strips = new ChannelStrips({
      list: (args) => { asked++; return shut ? Promise.reject(new Error('sendo levadas')) : Promise.resolve({ issues: args.pause || args.stage ? [] : [sum('a', { channel: args.channel!, title })] }) },
      onSeen: () => ({ dispose: () => {} }),
    }, { open: () => {}, discuss: () => {} })
    // A view as the channel's header is: told of its channel, or of all, it asks.
    const shown = new Map<string, string | undefined>()
    const paint = (c: string): void => { shown.set(c, strips.stripOf(c)?.title) }
    strips.onDidChange((ids) => { for (const c of shown.keys()) if (!ids || ids.includes(c)) paint(c) })
    const warn = console.warn
    console.warn = () => {}
    try {
      paint('c1'); await tick()
      assert.equal(shown.get('c1'), '#1 Antes')
      shut = true
      paint('c2'); await tick()
      assert.equal(shown.get('c2'), undefined)
      const before = asked
      await tick(); await tick()
      assert.equal(asked, before, 'refused, it is not asked again by itself')
      // Another is still being read when they open, and is refused after.
      paint('c3')
      shut = false
      title = 'Depois'
      strips.again()
      assert.equal(shown.get('c1'), '#1 Antes')
      await tick(); await tick()
      assert.deepEqual([...shown], [['c1', '#1 Depois'], ['c2', '#1 Depois'], ['c3', '#1 Depois']])
      const after = asked
      await tick()
      assert.equal(asked, after)
    } finally { console.warn = warn; strips.dispose() }
  })
})

describe('the focus of a channel', () => {
  const open = (id: string, tied: number, o: Partial<Summary> = {}): Summary => sum(id, { channel: 'c1', channelAt: at(tied), updated: at(tied), ...o })
  const closed = (id: string, tied: number, when: number, o: Partial<Summary> = {}): Summary => open(id, tied, { stage: 'closed', closedAt: at(when), updated: at(when), ...o })

  /** A channel's strips over the daemon's two lists: the open ones, and the closed ones by last change, in pages. */
  async function rig(issues: Summary[], readAt = 0) {
    const asked: ListArgs[] = []
    const kept: (boolean | undefined)[] = []
    let listener: (id: string, s: Summary | undefined) => void = () => {}
    let table = issues
    const client: StripClient = {
      list: (args, o) => {
        asked.push(args); kept.push(o?.keep)
        const shut = args.stage?.includes('closed') === true
        const all = table.filter((s) => s.channel === args.channel && (s.closedAt !== undefined) === shut && (shut || (s.pause?.kind === 'hibernated') === (args.pause === 'hibernated'))).sort((a, b) => (a.updated < b.updated ? 1 : -1))
        const from = Number(args.cursor ?? 0), to = from + (args.limit ?? 50)
        return Promise.resolve({ issues: all.slice(from, to), ...(all.length > to ? { next: String(to) } : {}) })
      },
      onSeen: (l) => { listener = l; return { dispose: () => {} } },
    }
    const strips = new ChannelStrips(client, { open: () => {}, discuss: () => {} }, () => new Date(at(readAt)))
    const strip = async (within?: string) => { strips.stripOf('c1', within); await tick(); return strips.stripOf('c1', within) }
    const emit = (s: Summary): void => { table = [...table.filter((o) => o.id !== s.id), s]; listener(s.id, s) }
    const gone = (id: string): void => { table = table.filter((o) => o.id !== id); listener(id, undefined) }
    await strip()
    return { strips, asked, kept, strip, emit, gone, now: (): string | undefined => strips.focusOf('c1')?.id }
  }

  test('a change of another issue, or of the focused one, does not move it', async () => {
    const r = await rig([open('a', 1), open('b', 5)])
    assert.equal(r.now(), 'b')
    r.emit(open('a', 1, { updated: at(30), title: 'mudou' }))
    r.emit(open('b', 5, { updated: at(31) }))
    assert.equal(r.now(), 'b')
    assert.equal(r.asked.length, 2, 'open ones there: the closed ones are not asked for')
  })

  test('closing the focused one keeps it, with the words of who closed it', async () => {
    const r = await rig([open('a', 1), open('b', 5)])
    r.emit(closed('b', 5, 10, { owner: 'a1', ownerName: 'ana' }))
    const s = (await r.strip())!
    assert.deepEqual([s.flag, s.title, s.now, s.others?.map((o) => o.id)], ['encerrada', '#2 Issue b', 'Encerrada por ana com o seu aval', ['a']])
    r.emit(closed('a', 1, 11))
    assert.equal(r.now(), 'b', 'the last open one closed: it stays where it was')
    assert.equal(r.asked.length, 2)
  })

  test('a new tie, or a birth in the channel, takes it over the choice of the person', async () => {
    const r = await rig([open('a', 1), open('b', 5)])
    ;(await r.strip())!.switchTo!('a')
    r.emit(open('b', 5, { updated: at(12) }))
    assert.equal(r.now(), 'a', 'a change keeps the choice')
    r.emit(open('c', 20))
    assert.equal(r.now(), 'c')
  })

  test('a reopening or a change of an old closed one is no new tie', async () => {
    const r = await rig([open('a', 1), open('b', 5)])
    r.emit(closed('b', 5, 10))
    ;(await r.strip())!.switchTo!('a')
    r.emit(open('b', 5, { updated: at(15) }))
    assert.equal(r.now(), 'a', 'reopened: held with its old tie')
    r.emit(closed('c', 0, 3, { updated: at(16) }))
    r.emit(open('d', 0, { updated: at(17) }))
    assert.equal(r.now(), 'a', 'old ties that show up by an event')
  })

  const asleep = { pause: { kind: 'hibernated' as const, by: 'user', byName: 'Você', at: at(2) } }

  test('tied late, closed before the reading and reopened after it: the focus stays', async () => {
    const r = await rig([open('a', 1), closed('b', 5, 7)], 10)
    r.emit(open('b', 5, { updated: at(15) }))
    assert.equal(r.now(), 'a')
  })

  test('woken or changed after the reading, tied before it and not held: the focus stays', async () => {
    const r = await rig([open('a', 1)], 10)
    r.emit(open('b', 5, { updated: at(15) }))
    assert.equal(r.now(), 'a')
    r.emit(open('c', 12))
    assert.equal(r.now(), 'c', 'tied after the reading')
  })

  test('only a hibernated one: the strip shows it, paused, and the closed ones are not read', async () => {
    const r = await rig([open('a', 1, asleep), closed('b', 2, 9)])
    const s = (await r.strip())!
    assert.deepEqual([s.title, s.now], ['#1 Issue a', 'Dormindo: ninguém mexe nela até voltar.'])
    assert.deepEqual(r.asked, [{ channel: 'c1', limit: 200 }, { channel: 'c1', pause: 'hibernated', open_only: true, limit: 200 }])
  })

  test('a sleeping one is behind +N with the others, and going to sleep does not move the focus', async () => {
    const r = await rig([open('a', 1, asleep), open('b', 5)])
    assert.deepEqual((await r.strip())!.others?.map((o) => o.id), ['a'])
    r.emit(open('b', 5, { ...asleep, updated: at(20) }))
    assert.equal(r.now(), 'b')
  })

  test('an issue tied while the first reading is out takes the focus', async () => {
    let answer = (): void => {}
    const gate = new Promise<void>((res) => { answer = res })
    let listener: (id: string, s: Summary | undefined) => void = () => {}
    const strips = new ChannelStrips({
      list: (args) => gate.then(() => ({ issues: args.pause ? [] : [open('a', 1)] })),
      onSeen: (l) => { listener = l; return { dispose: () => {} } },
    }, { open: () => {}, discuss: () => {} }, () => new Date(at(10)))
    strips.stripOf('c1')
    listener('b', open('b', 12))
    answer(); await tick()
    assert.equal(strips.focusOf('c1')?.id, 'b')
  })

  test('the focused one untied, moved or deleted: the starting rule again', async () => {
    for (const leave of ['untie', 'move', 'delete']) {
      const r = await rig([open('a', 1), open('b', 3), open('c', 5)])
      ;(await r.strip())!.switchTo!('a')
      if (leave === 'delete') r.gone('a')
      else r.emit(sum('a', { updated: at(40), ...(leave === 'move' ? { channel: 'c9', channelAt: at(40) } : {}) }))
      assert.equal(r.now(), 'c', leave)
    }
  })

  test('no open one: a second reading finds the one closed last, not kept in the client', async () => {
    const r = await rig([closed('a', 1, 4), closed('b', 2, 9), closed('c', 3, 6, { updated: at(50) })])
    assert.equal(r.now(), 'b')
    assert.deepEqual(r.asked, [{ channel: 'c1', limit: 200 }, { channel: 'c1', pause: 'hibernated', open_only: true, limit: 200 }, { channel: 'c1', stage: ['closed'], limit: CLOSED_PAGE }])
    assert.deepEqual(r.kept, [undefined, undefined, false])
    const s = (await r.strip())!
    assert.deepEqual([s.title, s.others], ['#2 Issue b', undefined])
    assert.equal(r.asked.length, 3)
  })

  test('closed ones changed after closing: it pages only while a later closing could follow', async () => {
    const many = Array.from({ length: CLOSED_PAGE * 3 }, (_, n) => sum(`i${n}`, { number: n + 1, channel: 'c1', stage: 'closed', closedAt: at(n === 0 ? 500 : 1), updated: at(n === 0 ? 500 : 600 + n) }))
    const r = await rig(many)
    assert.equal(r.now(), 'i0')
    assert.equal(r.asked.length, 5, 'the open ones, then every page: the last closed is the oldest change')
    const first = await rig(many.map((s, n) => ({ ...s, closedAt: at(n), updated: at(n) })))
    assert.equal(first.now(), `i${CLOSED_PAGE * 3 - 1}`)
    assert.equal(first.asked.length, 3, 'one page of closed is enough')
  })

  test('a channel with no issue is read once, however often it is drawn', async () => {
    const r = await rig([])
    assert.equal(await r.strip(), undefined)
    assert.equal(await r.strip(), undefined)
    assert.equal(r.asked.length, 3)
  })

  test('the last open one leaves: the closed ones are read then; a closed one that leaves makes them be read again', async () => {
    const r = await rig([open('z', 30), closed('a', 1, 4), closed('b', 2, 9)])
    assert.equal(r.asked.length, 2)
    r.gone('z')
    assert.equal((await r.strip())?.title, '#2 Issue b')
    assert.equal(r.asked.length, 3)
    r.gone('b')
    assert.equal((await r.strip())?.title, '#1 Issue a')
    assert.equal(r.asked.length, 4)
  })

  test('the issue of the tab that hosts the channel is left out of that view and the focus stays', async () => {
    const r = await rig([open('a', 1), open('b', 5)])
    assert.equal((await r.strip('b'))?.title, '#1 Issue a')
    assert.equal(r.now(), 'b')
    assert.equal((await r.strip())?.title, '#2 Issue b')
  })
})

describe('the channels the bar names', () => {
  test('the directory tells a channel only when its name or its closing changed, not at every mark that moves', () => {
    const list = [{ id: 'c1', name: 'obra', closed: undefined as { at: string; by: string } | undefined }, { id: 'c2', name: 'outro', closed: undefined as { at: string; by: string } | undefined }]
    const feed = new Set<() => void>()
    const dir = new ChannelDirectory({ list: () => list, onDidChange: (l) => { feed.add(l); return { dispose: () => { feed.delete(l) } } } })
    assert.equal(feed.size, 0, 'nobody listens: the feed is not heard')
    const one: string[] = []
    const two: string[] = []
    const a = dir.onDidChange('c1', () => { one.push('c1') })
    dir.onDidChange('c2', () => { two.push('c2') })
    assert.equal(feed.size, 1, 'one hearing of the feed for all')
    for (const l of [...feed]) l()
    assert.deepEqual([one, two], [[], []], 'a mark moved: nothing changed')
    list[0]!.closed = { at: 'x', by: 'user' }
    for (const l of [...feed]) l()
    assert.deepEqual([one, two], [['c1'], []])
    list[1]!.name = 'renomeado'
    for (const l of [...feed]) l()
    assert.deepEqual([one, two], [['c1'], ['c2']])
    a.dispose()
    assert.equal(feed.size, 1)
  })

  test('the word: #name, #name (fechado), the id when the channels do not know it', () => {
    assert.equal(channelWord('c1', { id: 'c1', name: 'obra' }), '#obra')
    assert.equal(channelWord('c1', { id: 'c1', name: 'obra', closed: { at: 'x' } }), '#obra (fechado)')
    assert.equal(channelWord('c_9', undefined), '#c_9')
  })

  test('the bar value follows the mold of the others: the channel when tied, the way to tie one when not', () => {
    const tied = propsOf(sum('a', { channel: 'c1' }), () => ({ id: 'c1', name: 'obra', closed: true }))
    const p = tied.find((x) => x.key === 'channel')
    assert.deepEqual(p?.value, { kind: 'channel', id: 'c1', word: '#obra (fechado)' })
    assert.equal(p?.main, true)
    const free = propsOf(sum('b')).find((x) => x.key === 'channel')
    assert.deepEqual([free?.value, free?.main], [{ kind: 'channel', word: 'associar ou criar canal' }, true], 'tied to none: the row stays, to tie one')
  })

  test('which ⋯ rows exist for each state, and the name a created channel takes', () => {
    assert.deepEqual(channelRowIds(false), ['issues.channel-link', 'issues.channel-create'])
    assert.deepEqual(channelRowIds(true), ['issues.channel-swap', 'issues.channel-unlink'])
    assert.equal(channelNameFor({ number: 12, title: 'Levantar a planta, já!' }), 'issue-12-levantar-a-planta-ja')
    assert.ok(channelNameFor({ number: 3, title: 'x'.repeat(200) }).length <= 40)
    assert.equal(channelNameFor({ number: 4, title: '???' }), 'issue-4')
  })
})

describe('the issue tab and its channel', () => {
  const tied = (id = 'c_1'): Scene => { const s = new Scene('a\nb'); s.issue.channel = id; return s }
  const barWords = (r: ActsRig): string[] => r.el.querySelectorAll('.is-pr').map((e) => e.textContent ?? '')
  const open = (r: ActsRig): string[] => { r.el.querySelector('.is-more')!.fire('click', { clientX: 1, clientY: 1 }); return r.menuIds() }

  test('the bar says #name, #name (fechado) or nothing', async () => {
    const r = await setupActs(tied())
    assert.ok(barWords(r).includes('#obra'))
    const closed = await setupActs(tied('c_2'))
    assert.ok(barWords(closed).includes('#velho (fechado)'))
    const none = await setupActs(new Scene('a'))
    assert.equal(barWords(none).some((w) => w.startsWith('#')), false)
  })

  test('an unlinked issue offers "Ligar a um canal…" and "Criar canal"; a linked one "Trocar de canal…" and "Desligar do canal"', async () => {
    const none = await setupActs(new Scene('a'))
    const ids = open(none)
    assert.ok(ids.includes('issues.channel-link') && ids.includes('issues.channel-create'))
    assert.ok(!ids.includes('issues.channel-swap') && !ids.includes('issues.channel-unlink'))
    assert.equal(none.menuRow('issues.channel-link').label, 'Ligar a um canal…')
    const r = await setupActs(tied())
    const linked = open(r)
    assert.ok(linked.includes('issues.channel-swap') && linked.includes('issues.channel-unlink'))
    assert.ok(!linked.includes('issues.channel-link') && !linked.includes('issues.channel-create'))
    assert.equal(r.menuRow('issues.channel-swap').label, 'Trocar de canal…')
    assert.equal(r.menuRow('issues.channel-unlink').label, 'Desligar do canal')
  })

  test('linking lists the open channels and asks the daemon for the one picked; picking the current one asks nothing', async () => {
    const r = await setupActs(new Scene('a'))
    open(r)
    r.picked.push({ value: 'c_1' })
    r.menuRow('issues.channel-link').run()
    await tick()
    assert.deepEqual((r.picks[0]!.items as { value: string }[]).map((i) => i.value), ['c_1'], 'the closed channel is not offered')
    assert.deepEqual(r.daemon.named('channel').map((c) => c.args), [{ issue: ISSUE_ID, channel: 'c_1' }])
    const t = await setupActs(tied())
    open(t)
    t.picked.push({ value: 'c_1' })
    t.menuRow('issues.channel-swap').run()
    await tick()
    assert.deepEqual(t.daemon.named('channel'), [])
  })

  test('unlinking sends the empty channel; a refusal stays in the header line', async () => {
    const r = await setupActs(tied())
    open(r)
    r.menuRow('issues.channel-unlink').run()
    await tick()
    assert.deepEqual(r.daemon.named('channel').map((c) => c.args), [{ issue: ISSUE_ID, channel: '' }])
    assert.deepEqual(r.said, ['Sem canal: associe ou crie quando quiser'])
    const bad = await setupActs(tied())
    bad.daemon.handler = () => { throw Object.assign(new Error('o tetherd recusou'), { code: 'bad-arg' }) }
    open(bad)
    bad.menuRow('issues.channel-unlink').run()
    await tick()
    assert.match(bad.el.querySelector('.is-ne-t')?.textContent ?? '', /ligar a issue ao canal.*o tetherd recusou/)
    assert.deepEqual(bad.said, [])
  })

  /** Opens the channel menu of the properties bar (an issue with no channel lists the open ones). */
  const pressChannel = (r: ActsRig): void => {
    r.el.querySelector('.is-pb-x')!.fire('click')
    r.el.querySelector('[data-pv-menu]')!.fire('click')
  }

  test('tying to an existing channel says where the owner is; a refusal says nothing', async () => {
    const r = await setupActs(new Scene('a'))
    pressChannel(r); await tick(); await tick()
    r.menuRow('issues.channel-tie:c_1').run()
    await tick()
    assert.deepEqual(r.daemon.named('channel').map((c) => c.args), [{ issue: ISSUE_ID, channel: 'c_1' }])
    assert.deepEqual(r.said, ['ana está em #obra'])
    const bad = await setupActs(new Scene('a'))
    bad.daemon.handler = () => { throw Object.assign(new Error('o tetherd recusou'), { code: 'bad-arg' }) }
    pressChannel(bad); await tick(); await tick()
    bad.menuRow('issues.channel-tie:c_1').run()
    await tick()
    assert.deepEqual(bad.said, [])
  })

  test('creating makes a channel named after the issue, then ties the issue to it; a refused name creates no link', async () => {
    const r = await setupActs(new Scene('a'))
    open(r)
    r.menuRow('issues.channel-create').run()
    await tick()
    assert.deepEqual(r.chan.created, ['issue-1-levantar-a-planta'])
    assert.deepEqual(r.daemon.named('channel').map((c) => c.args), [{ issue: ISSUE_ID, channel: 'c_9' }])
    assert.deepEqual(r.said, ['#issue-1-levantar-a-planta criado, com ana'])
    const bad = await setupActs(new Scene('a'))
    bad.chan.createAnswer = { refusal: 'Já existe um canal com esse nome.' }
    open(bad)
    bad.menuRow('issues.channel-create').run()
    await tick()
    assert.deepEqual(bad.daemon.named('channel'), [])
    assert.deepEqual(bad.said, [])
    assert.match(bad.el.querySelector('.is-ne-t')?.textContent ?? '', /Já existe um canal com esse nome.*Ligar a um canal/)
  })

  test('Discutir on the issue takes `#N`, its link and its title to the channel by the door; on an item, the item and its link', async () => {
    const scene = tied()
    const r = await setupActs(scene)
    await r.pane.discuss()
    const first = r.chan.quotes[0]!
    assert.equal(first.how, 'peek')
    assert.equal(first.channel, 'c_1')
    assert.deepEqual(first.quote, { label: '#1', link: `tether://issue/${ISSUE_ID}`, text: 'Levantar a planta', card: { title: '#1 Levantar a planta', part: '', state: 'planejando', to: 'a1' } })
    const item = scene.items.plan[0]!
    await r.pane.discuss(item.id)
    const second = r.chan.quotes[1]!
    assert.equal(second.quote?.link, `tether://issue/${ISSUE_ID}?item=${item.id}`)
    assert.equal(second.quote?.text, item.text)
    assert.match(second.quote?.label ?? '', /^#1 · /)
    assert.equal(r.chan.quotes.length, 2, 'the quick view took both: no new tab')
  })

  test('the quick view is the only door; when it says no, the person is told what to do', async () => {
    const r = await setupActs(tied())
    await r.pane.discuss()
    assert.deepEqual(r.chan.quotes.map((q) => q.how), ['peek'])
    r.chan.door.peek = false
    await r.pane.discuss()
    assert.match(r.said.at(-1) ?? '', /Não consegui abrir o canal #obra.*Trocar de canal/)
  })

  test('with no channel, Discutir asks where to talk: to create one, then the open channels with how many issues each has', async () => {
    const r = await setupActs(new Scene('a'))
    r.chan.list.push({ id: 'c_3', name: 'vazio' })
    r.daemon.handler = (name, args) => (name === 'list' ? { issues: [], total: args.channel === 'c_1' ? 2 : 0 } : { acted: true })
    await r.pane.discuss()
    assert.deepEqual(r.menus.at(-1)!.rows[0], { heading: 'Esta issue ainda não tem canal. Onde vocês conversam?' })
    assert.deepEqual(r.menuIds(), ['issues.talk-create', '-', 'issues.talk-in:c_1', 'issues.talk-in:c_3'], 'a closed channel is not offered')
    assert.deepEqual([r.menuRow('issues.talk-in:c_1').hint, r.menuRow('issues.talk-in:c_3').hint], ['2 issues', 'sem issue'])
    assert.deepEqual(r.chan.quotes, [])
    assert.deepEqual(r.daemon.named('channel'), [], 'nothing is tied by opening it')
  })

  test('the choice ties the issue and the discussion goes on with the same item; a refused tie quotes nothing', async () => {
    const scene = new Scene('a')
    const r = await setupActs(scene)
    const item = scene.items.plan[0]!
    await r.pane.discuss(item.id)
    r.menuRow('issues.talk-in:c_1').run()
    await tick(); await tick()
    assert.deepEqual(r.daemon.named('channel').map((c) => c.args), [{ issue: ISSUE_ID, channel: 'c_1' }])
    assert.deepEqual(r.chan.quotes.map((q) => [q.how, q.channel, q.quote?.link]), [['peek', 'c_1', `tether://issue/${ISSUE_ID}?item=${item.id}`]])
    r.daemon.handler = () => { throw refusal('closed-channel', 'o canal está encerrado') }
    await r.pane.discuss()
    r.menuRow('issues.talk-create').run()
    await tick(); await tick()
    assert.equal(r.chan.quotes.length, 1)
    assert.match(r.el.querySelector('.is-ne-t')?.textContent ?? '', /encerrado/)
  })

  test('an item that is no longer in the issue says so and quotes nothing', async () => {
    const r = await setupActs(tied())
    await r.pane.discuss('p99')
    assert.deepEqual(r.chan.quotes, [])
    assert.match(r.said.at(-1) ?? '', /p99/)
  })

  test('the tab listens to its channel only while tied; out of sight a change repaints nothing, and shows once on return', async () => {
    const none = await setupActs(new Scene('a'))
    assert.equal(none.chan.heard.size, 0, 'unlinked: no listening')
    const r = await setupActs(tied())
    assert.equal(r.chan.heard.get('c_1')?.size, 1)
    r.show(false)
    const before = r.pane.snapshot().paints
    r.chan.list[0]!.name = 'novo'
    for (const l of [...r.chan.heard.get('c_1')!]) l()
    assert.equal(r.pane.snapshot().paints, before, 'hidden: no redraw')
    assert.equal(r.pane.snapshot().stale, true)
    assert.ok(barWords(r).includes('#obra'), 'the old word stays until it shows')
    r.show(true)
    assert.equal(r.pane.snapshot().paints, before + 1)
    assert.ok(barWords(r).includes('#novo'))
    r.pane.dispose()
    assert.equal(r.chan.heard.get('c_1')?.size, 0, 'the listening goes with the tab')
  })

  test('the quotes are the ones the rules make (the address is the one "Copiar link" gives)', () => {
    const s = sum('i_x1', { number: 12, title: 'Seletor' })
    assert.deepEqual(issueQuote(s), { label: '#12', link: 'tether://issue/i_x1', text: 'Seletor', card: { title: '#12 Seletor', part: '' } })
    const calls: string[] = []
    assert.equal(discussIn({ openWithQuote: () => { calls.push('o'); return true }, peek: () => { calls.push('p'); return true } } as never, 'c', issueQuote(s)), true)
    assert.deepEqual(calls, ['p'], 'the quick view is the only door: the new tab is not opened first')
  })
})
