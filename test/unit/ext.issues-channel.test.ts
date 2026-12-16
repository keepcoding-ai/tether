// The issue and its channel: the strip in the channel's header (which issue is current, the others behind "+N", the line "now", the
// reading kept by events and told per channel), the bar's word, the ⋯ rows of each state and their requests, and "Discutir" taking the
// issue or an item, quoted with its link, to the channel's door (the quick view when the door says no). Counts and calls, never time.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { refusal, setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { ISSUE_ID, Scene } from './issues-screen-fixture.ts'
import { channelNameFor, channelRowIds, channelWord, currentOf, discussIn, issueQuote } from '../../extensions/issues/renderer/channel-rules.ts'
import { ChannelDirectory } from '../../extensions/issues/renderer/channel-directory.ts'
import { ChannelStrips, MOST_CHANNELS, nowText, type StripClient } from '../../extensions/issues/renderer/channel-strip.ts'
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
  test('the open one changed most recently is current; the other open ones are behind +N; closed ones are not there', () => {
    const a = sum('a', { updated: at(1) }), b = sum('b', { updated: at(5) }), c = sum('c', { updated: at(9), stage: 'closed', closedAt: at(9) }), d = sum('d', { updated: at(3) })
    const r = currentOf([a, b, c, d])
    assert.equal(r?.current.id, 'b')
    assert.deepEqual(r?.others.map((s) => s.id), ['d', 'a'])
    assert.equal(currentOf([c]), undefined, 'only closed: no strip')
    assert.equal(currentOf([]), undefined)
  })

  test('the one the person chose wins while it is open; a closed choice falls back to the newest', () => {
    const a = sum('a', { updated: at(1) }), b = sum('b', { updated: at(5) })
    assert.equal(currentOf([a, b], 'a')?.current.id, 'a')
    assert.deepEqual(currentOf([a, b], 'a')?.others.map((s) => s.id), ['b'])
    const closedA = { ...a, stage: 'closed' as const, closedAt: at(6) }
    assert.equal(currentOf([closedA, b], 'a')?.current.id, 'b')
  })

  test('"now" is the line the issue tab shows: who does what, plus how many others are being done; nothing when nothing is', () => {
    assert.equal(nowText(sum('a', { owner: 'a1', ownerName: 'ana', now: 'ler a planta', counts: { planned: 0, doing: 3, blocked: 0, done: 0, parked: 0 } })), 'ana faz: ler a planta +2')
    assert.equal(nowText(sum('b', { now: 'sem dono', counts: { planned: 0, doing: 1, blocked: 0, done: 0, parked: 0 } })), 'sem dono')
    assert.equal(nowText(sum('c', { now: 'x' })), 'Nada em curso.', 'no leaf doing: the header says it is idle, so does the strip')
    const doing = { planned: 0, doing: 2, blocked: 0, done: 0, parked: 0 }
    assert.equal(nowText(sum('d', { questions: 1, delivered: 2, withYou: 3 })), 'com você: 1 pergunta, 2 entregas')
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
        const page = { issues: [...(table[args.channel ?? ''] ?? [])] }
        return hold ? new Promise((res) => { gates.push(() => { res(page) }) }) : Promise.resolve(page)
      },
      onSeen: (l) => { seen.add(l); return { dispose: () => { seen.delete(l) } } },
    }
    const opened: string[] = []
    const discussed: { issue: string; channel: string }[] = []
    const strips = new ChannelStrips(client, { open: (i) => { opened.push(i) }, discuss: (i, c) => { discussed.push({ issue: i.id, channel: c }) } })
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
    assert.equal(r.asked.length, 2)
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
    assert.equal(r.asked.length, 1)
  })

  test('the first ask reads the channel once (list {channel}) and says nothing yet; the answer tells that channel and the strip appears', async () => {
    const a = sum('a', { channel: 'c1', updated: at(1), stage: 'planning' }), b = sum('b', { channel: 'c1', updated: at(5), owner: 'a1', ownerName: 'ana', now: 'passo 2', counts: { planned: 0, doing: 1, blocked: 0, done: 0, parked: 0 }, withYou: 2, questions: 2 })
    const r = rig({ c1: [a, b] })
    assert.equal(r.strips.stripOf('c1'), undefined)
    assert.equal(r.strips.stripOf('c1'), undefined, 'asked again while reading: still one reading')
    assert.deepEqual(r.asked, [{ channel: 'c1', limit: 200 }])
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
    assert.equal(r.asked.length, 1, 'drawing again reads nothing')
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
    r.emit('b', sum('b', { channel: 'c1', updated: at(4) }))
    assert.deepEqual([r.strips.stripOf('c1', 'a')?.title, r.strips.stripOf('c1', 'a')?.others], ['#2 Issue b', undefined])
    r.emit('c', sum('c', { channel: 'c1', updated: at(3) }))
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
    assert.deepEqual(r.asked.map((q) => q.channel), ['c1'], 'c2 was never asked about')
    assert.equal(r.strips.channels, 1)
  })

  test('a new issue tied to a held channel enters it; one closed or deleted leaves the strip', async () => {
    const r = rig({ c1: [sum('a', { channel: 'c1', updated: at(1) })] })
    r.strips.stripOf('c1'); await tick(); r.told.length = 0
    r.emit('b', sum('b', { channel: 'c1', updated: at(4) }))
    assert.equal(r.strips.stripOf('c1')?.title, '#2 Issue b')
    r.emit('b', sum('b', { channel: 'c1', updated: at(6), stage: 'closed', closedAt: at(6) }))
    assert.equal(r.strips.stripOf('c1')?.title, '#1 Issue a')
    r.emit('a', undefined)
    assert.equal(r.strips.stripOf('c1'), undefined, 'no open issue left')
    assert.deepEqual(r.told, [['c1'], ['c1'], ['c1']])
  })

  test('an issue moved from a channel to another leaves the first and enters the second (when held); unlinked, it only leaves', async () => {
    const r = rig({ c1: [sum('a', { channel: 'c1', updated: at(1) })], c2: [sum('b', { channel: 'c2', updated: at(2) })] })
    r.strips.stripOf('c1'); r.strips.stripOf('c2'); await tick(); r.told.length = 0
    r.emit('a', sum('a', { channel: 'c2', updated: at(9) }))
    assert.deepEqual(r.told.map((t) => [...(t ?? [])].sort()), [['c1', 'c2']])
    assert.equal(r.strips.stripOf('c1'), undefined)
    assert.equal(r.strips.stripOf('c2')?.title, '#1 Issue a')
    r.told.length = 0
    r.emit('a', sum('a', { updated: at(10) }))
    assert.deepEqual(r.told, [['c2']])
    assert.equal(r.strips.stripOf('c2')?.title, '#2 Issue b')
  })

  test('an event that comes while the reading is out is not lost: it is laid over the answer', async () => {
    const r = rig({ c1: [sum('a', { channel: 'c1', updated: at(1), title: 'Velho' })] })
    r.hold(true)
    r.strips.stripOf('c1')
    r.emit('a', sum('a', { channel: 'c1', updated: at(9), title: 'Novo' }))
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
