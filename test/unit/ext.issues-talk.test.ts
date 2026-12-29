// "Discutir esse assunto" (with the caret "Discutir com outro canal ou agente") and "Copiar link" on everything an issue has. The
// kinds and their states are read from the schema, never listed here: a list, a state or a required field the schema gains makes this
// file fail until every place that draws it gives it the two acts. Then where the citation goes, and what the person's pins change.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { issueUrl, attachmentItem } from '../../app/shared/tether-url.ts'
import { barStrip } from '../../app/renderer/bar-menu-rows.ts'
import { channelPaneId } from '../../extensions/channels/manifest.ts'
import type { OutsideQuote } from '../../extensions/channels/renderer/embed.ts'
import { ID_LETTER } from '../../extensions/issues/rules.ts'
import { IssueDocument, LISTS, type List } from '../../extensions/issues/schema.ts'
import type { IssueHost } from '../../extensions/issues/renderer/issue-pane.ts'
import { MENU_SIGN, type ItemPins } from '../../extensions/issues/renderer/item-strip.ts'
import type { ActMenuEntry, ActMenuRow } from '../../extensions/issues/renderer/acts.ts'
import { copyAndTell } from '../../extensions/issues/renderer/copy-link.ts'
import { itemFacts, quoteView } from '../../extensions/issues/renderer/quote-rules.ts'
import { PlanAccordion } from '../../extensions/issues/renderer/plan-view.ts'
import { FNode, setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { ISSUE_ID, Scene, stampOf } from './issues-screen-fixture.ts'

class Still { observe(): void {} unobserve(): void {} disconnect(): void {} }
Object.assign(globalThis, { ResizeObserver: Still, IntersectionObserver: Still })

interface Case { name: string; list: List | 'attachment'; id: string; value: Record<string, unknown> }

/** One item per kind and state. `unwrap` and the shape are the schema's: what it asks beyond these fields fails in the parse below. */
interface Shape { shape: Record<string, { options?: readonly string[]; isOptional(): boolean }> }
const elementOf = (list: List): Shape => {
  const field = IssueDocument.shape[list] as unknown as { element?: Shape; unwrap?: () => { element: Shape } }
  return field.element ?? field.unwrap!().element
}
const at = stampOf(0)
function casesOf(): Case[] {
  let n = 1
  const out: Case[] = []
  for (const list of LISTS) {
    const { shape } = elementOf(list)
    const states: Record<string, unknown>[] = shape.state ? shape.state.options!.map((state) => ({ state })) : shape.done ? [{ done: false }, { done: true }] : [{}]
    for (const more of states) {
      const id = `${ID_LETTER[list]}${n++}`
      const value = { id, text: `texto de ${id}`, at: at.at, by: at.by, byName: at.byName, updated: at.at, ...(shape.round ? { round: 1 } : {}), ...(shape.passlist ? { passlist: [] } : {}), ...(shape.why!.isOptional() ? {} : { why: 'porque sim' }), ...more }
      out.push({ name: `${list} ${Object.values(more)[0] ?? ''}`.trim(), list, id, value })
    }
  }
  // A step: the plan's second level, under a milestone of its own.
  const milestone = { ...out.find((c) => c.list === 'plan')!, id: `${ID_LETTER.plan}${n++}`, name: 'plan milestone' }
  milestone.value = { ...milestone.value, id: milestone.id, text: 'um marco' }
  const step: Case = { name: 'plan step', list: 'plan', id: `${ID_LETTER.plan}${n++}`, value: {} }
  step.value = { ...milestone.value, id: step.id, text: 'uma etapa', parent: milestone.id }
  out.push(milestone, step)
  out.push({ name: 'attachment', list: 'attachment', id: attachmentItem('planta 1.pdf'), value: { name: 'planta 1.pdf', size: 10, at: at.at, by: at.by, byName: at.byName } })
  return out
}
const CASES = casesOf()

function sceneOf(cases: readonly Case[], channel: string | undefined = 'c_1'): Scene {
  const s = new Scene()
  if (channel) s.issue.channel = channel
  const of = (list: Case['list']): never[] => cases.filter((c) => c.list === list).map((c) => c.value) as never[]
  s.items = { ...s.items, next: 100, ...Object.fromEntries(LISTS.map((l) => [l, of(l)])) }
  const files = of('attachment')
  if (files.length > 0) s.attachments = files
  IssueDocument.parse(s.document())
  return s
}

interface BarSeen { entries: readonly ActMenuRow[]; homes: Readonly<Record<string, HTMLElement>>; group(id: string): unknown }
interface Talk extends ActsRig { bars: BarSeen[] }
async function open(scene: Scene, o: { visible?: boolean; host?: Partial<IssueHost> } = {}): Promise<Talk> {
  const bars: BarSeen[] = []
  const r = await setupActs(scene, {
    ...o, host: {
      mountPlan: (options) => new PlanAccordion(options),
      files: { pickFile: () => Promise.resolve(undefined), pathOf: () => '', open: () => {}, openFolder: () => {} } as never,
      bar: (b) => { bars.push({ get entries() { return b.entries() }, homes: b.homes ?? {}, group: (id) => b.groupRows?.(id) }); return { element: new FNode('button') as never, dispose: () => {} } },
      ...o.host,
    },
  })
  return Object.assign(r, { bars })
}
/** Opens everything that is folded, as the person would. */
function unfold(r: Talk): void {
  for (let i = 0; i < 12; i++) {
    const shut = r.el.all().filter((e) => e.getAttribute('aria-expanded') === 'false' && !e.hidden && (e.tag === 'button' || e.dataset.key !== undefined) && !e.classList.contains('is-dsc') && e.closest('.is-ia') === null)
    if (shut.length === 0) return
    for (const e of shut) (e.dataset.key === undefined ? e : e.querySelector('[data-fold]') ?? e).fire('click')
  }
}
const rowOf = (r: Talk, c: Case): FNode | undefined => r.el.all().find((e) => e.dataset.id === c.id || e.dataset.key === c.id || (c.list === 'attachment' && e.dataset.name !== undefined && attachmentItem(e.dataset.name) === c.id))
const strip = (row: FNode): FNode[] => row.querySelector('.is-ia')?.children ?? []
const signs = (row: FNode): string[] => strip(row).flatMap((b) => (b.dataset.do && b.dataset.do !== MENU_SIGN ? [b.dataset.do] : []))
const press = (row: FNode, act: string): void => { const b = strip(row).find((x) => x.dataset.do === act); assert.ok(b, act); b.fire('click') }
const BOTH = ['issues.discuss', 'issues.discuss-other', 'issues.copy-link']

function proves(r: Talk, c: Case): void {
  const row = rowOf(r, c)
  assert.ok(row, `${c.name} (${c.id}) has a row in the tab`)
  assert.deepEqual(signs(row), BOTH, `${c.name}: the signs of its row`)
  assert.equal(strip(row).at(-1)!.dataset.do, MENU_SIGN, `${c.name}: the "…" closes them`)
  assert.deepEqual(strip(row).slice(0, -1).map((b) => [b.title, b.hidden]), [['Discutir esse assunto', false], ['Discutir com outro canal ou agente', false], ['Copiar link', false]])
  row.fire('contextmenu', { clientX: 1, clientY: 1 })
  const ids = r.menuIds()
  for (const id of BOTH) assert.equal(ids.filter((x) => x === id).length, 1, `${c.name}: ${id} in its menu`)
  assert.equal(r.menus.at(-1)!.surface, 'item')
  assert.deepEqual([r.menuRow('issues.discuss').pin, r.menuRow('issues.copy-link').pin], ['icon', 'icon'], 'pinned by default')
  press(row, 'issues.copy-link')
  assert.deepEqual(r.copied.at(-1), { issue: ISSUE_ID, item: c.id })
  press(row, 'issues.discuss')
  const q = r.chan.quotes.at(-1)!
  assert.deepEqual([q.channel, q.quote?.link], ['c_1', issueUrl(ISSUE_ID, c.id)], `${c.name}: its citation`)
  const card = (q.quote as OutsideQuote).card!
  assert.ok(card.part !== '' && card.state, `${c.name}: the part and the state word of its card`)
  assert.equal(card.title, '#1 Levantar a planta')
}
/** This tab is never turned here: the quick view records the quote, whatever the item. */
const elsewhere = { host: { channelInSight: () => undefined } }

describe('every kind of item the schema has', () => {
  test('the kinds of the schema are all here', () => {
    assert.deepEqual([...new Set(CASES.map((c) => c.list))], [...LISTS, 'attachment'])
  })
  test('the full form: discuss, its caret and the link on every row, in every state', async () => {
    const r = await open(sceneOf(CASES), elsewhere)
    assert.equal(r.pane.snapshot().light, false)
    unfold(r)
    for (const c of CASES) proves(r, c)
    r.pane.dispose()
  })
  for (const c of CASES) {
    test(`alone in its issue: ${c.name}`, async () => {
      const parent = c.value.parent ? CASES.filter((p) => p.id === c.value.parent) : []
      const r = await open(sceneOf([...parent, c]), elsewhere)
      unfold(r)
      proves(r, c)
      r.pane.dispose()
    })
  }
  test('the issue itself: the two and the caret are pinned and stand beside the title', async () => {
    const r = await open(sceneOf(CASES))
    const bar = r.bars[0]!
    // The link stands in "Pasta e link ›" now: a pin is found in a submenu too.
    const flat = (list: readonly ActMenuEntry[]): ActMenuEntry[] => list.flatMap((e) => (e !== 'sep' && 'children' in e && e.children && e.id !== 'issues.discuss-other' ? [e, ...flat(e.children)] : [e]))
    const rows = flat(bar.entries).filter((e): e is Exclude<ActMenuRow, 'sep'> => e !== 'sep' && 'id' in e && BOTH.includes(e.id))
    assert.deepEqual(rows.map((e) => [e.id, e.pin]), BOTH.map((id) => [id, 'icon']))
    const homes = ['issues.discuss', 'group:Discutir com outro canal ou agente', 'issues.copy-link'].map((id) => bar.homes[id])
    assert.ok(homes[0] && homes.every((h) => h === homes[0]), 'one place, beside the title')
    assert.ok(Array.isArray(bar.group('group:Discutir com outro canal ou agente')), 'the pinned caret opens the live channels')
    // As the bar resolves them, with no other channel open and with one: the caret does not come and go with the channels.
    for (let n = 0; n < 2; n++) {
      const drawn = barStrip(bar.entries as never, {} as never, 'ext:issues:issue').strip.map((p) => p.id)
      assert.deepEqual(drawn.slice(0, 3), ['issues.discuss', 'group:Discutir com outro canal ou agente', 'issues.copy-link'], `${n} other channels`)
      r.chan.list.push({ id: 'c_3', name: 'outro' })
    }
    r.pane.dispose()
  })
  test('every kind has its words in a speech too', () => {
    const doc = sceneOf(CASES).document()
    for (const c of CASES) {
      assert.ok(itemFacts(doc, c.id)?.state, c.name)
      assert.ok(quoteView(doc, c.id)?.state, c.name)
    }
  })
})

test('the app\'s own resolution of the pins: discuss and the link in an item\'s menu, nothing else; the person\'s come and go', async () => {
  const r = await open(sceneOf(CASES))
  const rows = (r.pane as unknown as { acts: { itemTemplate(): ActMenuRow[] } }).acts.itemTemplate()
  const ids = rows.flatMap((x) => (x === 'sep' ? [] : [x.id]))
  // Every row any item can show is in the template, or its pin would never be drawn.
  unfold(r)
  for (const c of CASES) { rowOf(r, c)!.fire('contextmenu', { clientX: 1, clientY: 1 }); for (const id of r.menuIds()) if (id !== '-') assert.ok(ids.includes(id), `${id} of ${c.name}`) }
  const strip = barStrip(rows as never, {} as never, 'ext:issues:item').strip
  assert.deepEqual(strip.map((p) => p.item.id), ['issues.discuss', 'issues.copy-link'])
  r.pane.dispose()
})

describe('where the citation goes', () => {
  const q = CASES[0]!
  test('a place in sight that has the channel takes it, and the quick view is not asked', async () => {
    const seen: unknown[] = []
    const r = await open(sceneOf([q]), { host: { channelInSight: (channel, quote, from) => { seen.push([channel, quote.link, from]); return true } } })
    press(rowOf(r, q)!, 'issues.discuss')
    assert.deepEqual(seen, [['c_1', issueUrl(ISSUE_ID, q.id), `issue:${ISSUE_ID}`]])
    assert.deepEqual(r.chan.quotes, [])
    r.pane.dispose()
  })
  const embedHost = (quotes: OutsideQuote[], within: string[] = []): Partial<IssueHost> => ({
    mountChannel: ((_h: unknown, channel: string, issue: string) => { within.push(issue); return { element: new FNode('div'), channelId: channel, members: () => [], onDidChangeMembers: () => ({ dispose() {} }), focus() {}, work: { pending: () => [] }, quote: (x: OutsideQuote) => { quotes.push(x); return true }, dispose() {} } }) as never,
  })
  test('else this very tab turns to the channel and its box takes the citation', async () => {
    const quotes: OutsideQuote[] = [], within: string[] = []
    const r = await open(sceneOf([q]), { host: embedHost(quotes, within) })
    press(rowOf(r, q)!, 'issues.discuss')
    await tick()
    assert.equal(r.pane.shows('c_1'), true)
    assert.deepEqual(within, [ISSUE_ID], 'the view is told whose tab it is in, and leaves that issue out of its header')
    assert.deepEqual(quotes.map((x) => x.link), [issueUrl(ISSUE_ID, q.id)])
    await r.pane.discuss()
    assert.deepEqual(quotes.map((x) => x.link).at(-1), issueUrl(ISSUE_ID), 'from the title, already turned: the same box')
    assert.deepEqual(r.chan.quotes, [], 'no quick view')
    r.pane.dispose()
  })
  test('an issue with no channel: after the choice the tab turns by itself to the channel, with the item it was about', async () => {
    const quotes: OutsideQuote[] = []
    const scene = sceneOf([q], '')
    const r = await open(scene, { host: embedHost(quotes) })
    press(rowOf(r, q)!, 'issues.discuss')
    await tick()
    r.menuRow('issues.talk-create').run()
    await tick(); await tick()
    assert.deepEqual(r.daemon.named('channel').map((c) => c.args), [{ issue: ISSUE_ID, channel: 'c_9' }])
    assert.deepEqual([r.pane.shows('c_9'), quotes.length, r.chan.quotes.length], [false, 0, 0], 'the tie was not read yet: it waits, and no quick view opens')
    scene.issue.channel = 'c_9'
    r.daemon.emit(scene.set({ title: 'Levantar a planta nova' }))
    await tick()
    assert.equal(r.pane.shows('c_9'), false, 'the channel is not in the directory yet')
    r.chan.list.push({ id: 'c_9', name: 'issue-1-levantar-a-planta' })
    for (const l of r.chan.heard.get('c_9') ?? []) l()
    assert.equal(r.pane.shows('c_9'), true)
    assert.deepEqual(quotes.map((x) => x.link), [issueUrl(ISSUE_ID, q.id)])
    for (const l of r.chan.heard.get('c_9') ?? []) l()
    assert.equal(quotes.length, 1, 'once')
    r.pane.dispose()
  })
  test('a tab out of sight does not turn: the quick view', async () => {
    const quotes: OutsideQuote[] = []
    const r = await open(sceneOf([q]), { visible: false, host: embedHost(quotes) })
    r.show(true); r.show(false)
    await r.pane.discuss(q.id)
    assert.deepEqual([quotes.length, r.chan.quotes.map((x) => x.how)], [0, ['peek']])
    r.pane.dispose()
  })
  test('the caret lists the other open channels with their members, and the choice goes there', async () => {
    const r = await open(sceneOf([q]), elsewhere)
    r.chan.list.push({ id: 'c_3', name: 'outro', members: 2 } as never)
    press(rowOf(r, q)!, 'issues.discuss-other')
    const rows = r.menus.at(-1)!.rows
    assert.deepEqual(rows[0], { heading: 'Discutir com quem?' })
    assert.deepEqual(r.menuIds(), ['issues.discuss-in:c_3', '-', 'issues.discuss-more', '-', 'issues.discuss-agent:a1', 'issues.discuss-agent:k2'], 'not the issue\'s own, not the closed one')
    assert.deepEqual([r.menuRow('issues.discuss-in:c_3').label, r.menuRow('issues.discuss-in:c_3').hint], ['#outro', '3 membros'])
    r.menuRow('issues.discuss-in:c_3').run()
    assert.deepEqual(r.chan.quotes.map((x) => [x.channel, x.quote?.link]), [['c_3', issueUrl(ISSUE_ID, q.id)]])
    r.pane.dispose()
  })
  test('the agents running now come after the channels, who runs the issue first; the choice asks what to say and sends it as hers', async () => {
    const shown: string[] = []
    const r = await open(sceneOf([q]), { host: { showAgent: (id) => { shown.push(id) } } })
    r.agents.unshift({ id: 's1', name: 'casca', kind: 'shell' }, { id: 'z1', name: 'parado', kind: 'claude', alive: false } as never, { id: 'b1', name: 'bia', kind: 'codex' })
    press(rowOf(r, q)!, 'issues.discuss-other')
    assert.deepEqual(r.menuIds().filter((id) => id.startsWith('issues.discuss-agent')), ['issues.discuss-agent:a1', 'issues.discuss-agent:b1', 'issues.discuss-agent:k2'])
    assert.deepEqual([r.menuRow('issues.discuss-agent:a1').hint, r.menuRow('issues.discuss-agent:b1').hint, r.menuRow('issues.discuss-agent:b1').agent], ['dono', undefined, 'b1'])
    assert.deepEqual([r.menuRow('issues.discuss-agent:a1').icon, r.menuRow('issues.discuss-agent:b1').icon], ['', ''], 'the agent badge stands where the generic robot did')
    for (const [answer, told, words] of [
      ['fecha assim', { state: 'inside' }, 'bia recebeu'], ['', { state: 'queued' }, 'bia recebe assim que puder ouvir'], ['x', { state: 'typed', unsent: true }, 'Ficou escrito na caixa de bia, sem enviar: aperte Enter lá'],
    ] as const) {
      r.picked.push({ value: answer })
      r.daemon.handler = () => ({ agent: 'b1', name: 'bia', ...told })
      r.menuRow('issues.discuss-agent:b1').run()
      await tick(); await tick()
      assert.deepEqual(r.daemon.named('discuss').at(-1)!.args, { issue: ISSUE_ID, agent: 'b1', item: q.id, ...(answer ? { text: answer } : {}) })
      assert.equal(r.said.at(-1), words)
    }
    assert.equal(r.picks.at(-1)!.title, `Para bia, citando “texto de ${q.id}”`)
    assert.equal(r.picks.at(-1)!.create!('  oi ')?.value, 'oi')
    assert.deepEqual(shown, ['b1', 'b1', 'b1'])
    r.menuRow('issues.discuss-agent:b1').run() // she leaves the box
    await tick()
    assert.equal(r.daemon.named('discuss').length, 3)
    r.pane.dispose()
  })
  test('a link to an attachment opens the section and shows the file', async () => {
    const file = CASES.find((c) => c.list === 'attachment')!
    const r = await open(sceneOf([file]))
    r.pane.reveal(file.id)
    assert.deepEqual(rowOf(r, file)?.scrolled, [{ block: 'center' }])
    r.pane.dispose()
  })
  test('the channel\'s own tab is the one the channels extension names', () => { assert.equal(channelPaneId('c_1'), 'channel:c_1') })
})

describe('the signs are the pins of the item\'s menu', () => {
  test('what the person pins or takes away changes every row; out of sight it waits', async () => {
    let pins = ['issues.discuss', 'issues.copy-link']
    let told = (): void => {}
    let resolved = 0
    const itemPins: ItemPins = { of: () => { resolved++; return pins }, onDidChange: (l) => { told = l; return { dispose: () => {} } } }
    const r = await open(sceneOf(CASES), { host: { itemPins } })
    unfold(r)
    const yours = CASES.find((c) => c.name === 'yours false')!
    assert.equal(resolved, 1, 'resolved once for the whole tab')
    pins = ['issues.mark', 'issues.copy-link']
    told()
    assert.deepEqual(signs(rowOf(r, yours)!), ['issues.mark', 'issues.copy-link'])
    assert.deepEqual(signs(rowOf(r, CASES[0]!)!), ['issues.copy-link'], 'a question has no such act')
    assert.equal(resolved, 2)
    r.show(false)
    pins = ['issues.discuss']
    told()
    assert.deepEqual(signs(rowOf(r, yours)!), ['issues.mark', 'issues.copy-link'], 'hidden: only marked')
    r.show(true)
    assert.deepEqual(signs(rowOf(r, yours)!), ['issues.discuss', 'issues.discuss-other'])
    r.pane.dispose()
  })
  test('no row and no sign listens', async () => {
    const r = await open(sceneOf(CASES))
    unfold(r)
    for (const c of CASES) for (const e of rowOf(r, c)!.all()) assert.deepEqual(e.listening, {}, c.name)
    r.pane.dispose()
  })
})

describe('the flip between the issue and its channel', () => {
  const q = CASES[0]!
  /** A channel's view as the channels' embed gives it: the quotes its box took (it refuses while `refuse`), and the keyboard put in it. */
  const embedded = (o: { refuse?: boolean } = {}): { quotes: OutsideQuote[]; focused: number; host: Partial<IssueHost> } => {
    const seen = { quotes: [] as OutsideQuote[], focused: 0 }
    const host: Partial<IssueHost> = {
      mountChannel: ((_h: unknown, channel: string) => ({
        element: new FNode('div'), channelId: channel, members: () => [], onDidChangeMembers: () => ({ dispose() {} }), focus() { seen.focused++ }, work: { pending: () => [] },
        quote: (x: OutsideQuote) => { if (o.refuse) return false; seen.quotes.push(x); return true }, dispose() {},
      })) as never,
    }
    return Object.assign(seen, { host })
  }
  const flipTo = (r: Talk, view: 'issue' | 'channel'): void => { r.el.all().find((e) => e.dataset.flip === view)!.fire('click') }
  const box = (r: Talk): FNode => r.el.querySelector('.is-hov-b')!
  const desc = (r: Talk): FNode => r.el.querySelector('.is-desc')!

  test('the flip marks only the end she is not on: a dot for what waits or speaks to her, a ring for new speeches', async () => {
    const marks = { unread: 0, toMe: 0 }
    let heard = (): void => {}
    const channelMarks = { marksOf: () => marks, onDidChange: (cb: () => void) => { heard = cb; return { dispose() {} } } }
    const r = await open(sceneOf([q]), { host: { ...embedded().host, channelMarks: channelMarks as never } })
    const end = (v: 'issue' | 'channel'): FNode => r.el.all().find((e) => e.dataset.flip === v)!
    const seen = (v: 'issue' | 'channel'): unknown[] => [end(v).querySelector('.is-flip-d') ? 'dot' : end(v).querySelector('.is-ring') ? 'ring' : '', end(v).getAttribute('aria-label') ?? '']
    assert.deepEqual([seen('issue'), seen('channel')], [['', ''], ['', '']])
    marks.unread = 3
    heard()
    assert.deepEqual(seen('channel'), ['ring', 'canal, falas novas'])
    marks.toMe = 1
    heard()
    assert.deepEqual(seen('channel'), ['dot', 'canal, fala para você'])
    flipTo(r, 'channel')
    assert.deepEqual([seen('issue'), seen('channel')], [['dot', 'issue, com você'], ['', '']])
    r.pane.dispose()
  })

  test('over the channel the description opens on top of the speeches, with its own choice per view; Esc closes it and the table', async () => {
    const scene = sceneOf([q])
    scene.description = 'o corpo'
    const r = await open(scene, { host: embedded().host })
    flipTo(r, 'channel')
    assert.equal(r.pane.shows('c_1'), true)
    assert.equal(box(r).hidden, true, 'nothing open: no box over the speeches')
    assert.ok(r.pane.menuRows().some((x) => x !== 'sep' && 'id' in x && x.id === 'issues.description'), 'the ⋯ offers it over the channel too')
    r.el.querySelector('.is-dsc')!.fire('click')
    await tick()
    assert.deepEqual([desc(r).hidden, box(r).hidden, desc(r).parent === box(r)], [false, false, true])
    assert.equal(r.markdown.asked, 1, 'the reading piece is asked over the channel too')
    flipTo(r, 'issue')
    assert.equal(desc(r).hidden, true, 'the issue\'s view has its own choice: closed')
    r.el.querySelector('.is-dsc')!.fire('click')
    flipTo(r, 'channel')
    assert.equal(desc(r).hidden, false, 'over the channel it is still open')
    r.el.querySelector('.is-dsc')!.fire('click')
    flipTo(r, 'issue')
    assert.equal(desc(r).hidden, false, 'closing it over the channel left the issue\'s view open')
    flipTo(r, 'channel')
    // The table moves into the same box, above the description; both open, one Esc closes both.
    r.el.querySelector('.is-dsc')!.fire('click')
    r.el.querySelector('.is-pb-x')!.fire('click')
    const table = r.el.querySelector('.is-prt')!
    assert.deepEqual([table.parent === box(r), box(r).children.indexOf(table) < box(r).children.indexOf(desc(r)), table.hidden], [true, true, false])
    const ev = r.el.fire('keydown', { key: 'Escape' })
    assert.deepEqual([ev.defaultPrevented, desc(r).hidden, table.hidden, box(r).hidden], [true, true, true, true])
    assert.equal(r.el.fire('keydown', { key: 'Escape' }).defaultPrevented, false, 'nothing open: the key goes on')
    flipTo(r, 'issue')
    assert.deepEqual([table.parent === r.el.querySelector('.is-head'), desc(r).hidden], [true, false], 'back in the header; the issue\'s description as she left it')
    assert.equal(r.el.fire('keydown', { key: 'Escape' }).defaultPrevented, false, 'in the issue\'s view Esc closes nothing')
    r.pane.dispose()
  })

  /** A turned tab with the description or the properties open over a channel whose field, as the real composer, keeps every Esc it sees outside a composition. */
  const overComposer = async (opener: '.is-dsc' | '.is-pb-x') => {
    const seen: string[] = []
    const field = new FNode('textarea')
    const picker = new FNode('div')
    picker.setAttribute('role', 'dialog')
    const inPicker = new FNode('button')
    picker.append(inPicker)
    for (const [name, e] of [['field', field], ['picker', picker]] as const) {
      e.addEventListener('keydown', (ev) => { if (ev.isComposing) return; seen.push(name); ev.preventDefault(); (ev.stopPropagation as () => void)() })
    }
    const s = sceneOf([q])
    s.description = 'um texto'
    const r = await open(s, { host: {
      mountChannel: ((h: FNode, channel: string) => {
        h.append(field, picker)
        return { element: h, channelId: channel, members: () => [], onDidChangeMembers: () => ({ dispose() {} }), focus() { field.focus() }, work: { pending: () => [] }, quote: () => true, dispose() {} }
      }) as never,
    } })
    flipTo(r, 'channel')
    r.el.querySelector(opener)!.fire('click')
    assert.equal(box(r).hidden, false, 'something of the issue is over the conversation')
    return { r, field, inPicker, seen, esc: (at: FNode, init: object = {}) => at.fire('keydown', { key: 'Escape', ...init }) }
  }

  test('Esc in the composer: the first closes what is over the conversation and the composer never sees it; the next is the composer\'s', async () => {
    const t = await overComposer('.is-dsc')
    const ev = t.esc(t.field)
    assert.deepEqual([ev.defaultPrevented, box(t.r).hidden, t.seen], [true, true, []])
    t.esc(t.field, { repeat: true })
    assert.deepEqual(t.seen, [], 'the same press, held: still not the channel\'s')
    t.esc(t.field)
    assert.deepEqual(t.seen, ['field'], 'a new press')
    t.esc(t.field, { repeat: true })
    assert.deepEqual(t.seen, ['field', 'field'], 'the repeats of the channel\'s own press are its own')
    t.r.pane.dispose()
  })

  test('Esc with something above the box: the composer\'s open list and a dialog of the channel take it first; composing, nobody does', async () => {
    const t = await overComposer('.is-pb-x')
    t.esc(t.field, { isComposing: true })
    assert.deepEqual([box(t.r).hidden, t.seen], [false, []], 'composing: left alone')
    t.field.setAttribute('aria-activedescendant', 'ch-mention-1-0')
    t.esc(t.field)
    assert.deepEqual([box(t.r).hidden, t.seen], [false, ['field']], 'the list')
    t.field.removeAttribute('aria-activedescendant')
    t.esc(t.inPicker)
    assert.deepEqual([box(t.r).hidden, t.seen], [false, ['field', 'picker']], 'the dialog')
    t.esc(t.field)
    assert.deepEqual([box(t.r).hidden, t.seen.length], [true, 2], 'the list closed: now the box')
    t.r.pane.dispose()
  })

  test('"Discutir" of an item turns this very tab to the channel, the citation in its box with the keyboard; no quick view', async () => {
    const e = embedded()
    const r = await open(sceneOf([q]), { host: e.host })
    await r.pane.discuss(q.id)
    assert.deepEqual([r.pane.shows('c_1'), e.quotes.map((x) => x.link), r.chan.quotes.length], [true, [issueUrl(ISSUE_ID, q.id)], 0])
    assert.equal(r.pane.snapshot().flip.view, 'channel')
    r.pane.dispose()
  })
  test('the box refusing it, or another channel: the quick view, as before', async () => {
    const e = embedded({ refuse: true })
    const r = await open(sceneOf([q]), { host: e.host })
    await r.pane.discuss(q.id)
    assert.deepEqual([e.quotes.length, r.chan.quotes.map((x) => [x.how, x.channel, x.quote?.link])], [0, [['peek', 'c_1', issueUrl(ISSUE_ID, q.id)]]])
    r.pane.dispose()
    const other = embedded()
    const o = await open(sceneOf([q]), { host: other.host })
    o.chan.list.push({ id: 'c_3', name: 'outro' })
    press(rowOf(o, q)!, 'issues.discuss-other')
    o.menuRow('issues.discuss-in:c_3').run()
    assert.deepEqual([o.pane.shows('c_1'), other.quotes.length, o.chan.quotes.map((x) => [x.how, x.channel])], [false, 0, [['peek', 'c_3']]])
    o.pane.dispose()
  })

  test('a link on a tab turned to the channel leaves it there; the item is shown when the person turns back', async () => {
    const att = CASES.find((c) => c.list === 'attachment')!
    const r = await open(sceneOf([q, att]), { host: embedded().host })
    flipTo(r, 'channel')
    r.pane.reveal(att.id)
    assert.deepEqual([r.pane.snapshot().flip.view, r.pane.shows('c_1')], ['channel', true])
    assert.deepEqual(rowOf(r, att)?.scrolled, [], 'nothing shown while on the channel')
    flipTo(r, 'issue')
    assert.deepEqual(rowOf(r, att)?.scrolled, [{ block: 'center' }], 'the item is shown')
    r.pane.dispose()
  })
  test('the person pressing a card turns the tab to the issue, and the link shows the item', async () => {
    const att = CASES.find((c) => c.list === 'attachment')!
    const r = await open(sceneOf([q, att]), { host: embedded().host })
    flipTo(r, 'channel')
    r.pane.pressedCard()
    r.pane.reveal(att.id)
    assert.deepEqual([r.pane.snapshot().flip.view, r.pane.shows('c_1')], ['issue', false])
    assert.deepEqual(rowOf(r, att)?.scrolled, [{ block: 'center' }], 'the item is shown')
    r.pane.dispose()
  })
  test('pressing a card on a tab already on the issue changes nothing', async () => {
    const r = await open(sceneOf([q]), { host: embedded().host })
    r.pane.pressedCard()
    assert.deepEqual([r.pane.snapshot().flip.view, r.pane.shows('c_1')], ['issue', false])
    r.pane.dispose()
  })
})

describe('"Link copiado" is said only when the link was copied', () => {
  test('the toast says which of the two happened', async () => {
    for (const [copied, text] of [[true, 'Link copiado'], [false, 'Não consegui copiar o link']] as const) {
      const shown: string[] = []
      const asked: string[] = []
      const ui = { shell: { writeClipboard: async (t: string) => { asked.push(t); return copied } }, toast: { show: (o: { text: string }) => { shown.push(o.text) } } }
      assert.equal(await copyAndTell(ui as never, 'tether://x'), copied)
      assert.deepEqual([asked, shown], [['tether://x'], [text]])
    }
  })

  /** The link's sign on a row and the link's row of the header, after both were used. */
  const used = async (copied: boolean, disposeFirst = false): Promise<{ sign: [boolean, string]; head: string | undefined }> => {
    const r = await open(sceneOf(CASES), { host: { copyLink: async () => copied } })
    unfold(r)
    const row = rowOf(r, CASES[0]!)!
    const flat = (list: readonly ActMenuEntry[]): ActMenuRow[] => list.flatMap((e) => (e === 'sep' || !('id' in e) ? [] : [e, ...('children' in e && e.children ? flat(e.children) : [])]))
    const link = (): Exclude<ActMenuRow, 'sep'> => flat(r.bars[0]!.entries).find((e) => e !== 'sep' && e.id === 'issues.copy-link') as Exclude<ActMenuRow, 'sep'>
    press(row, 'issues.copy-link')
    link().run!()
    if (disposeFirst) r.pane.dispose()
    await tick()
    const b = strip(row).find((x) => x.dataset.do === 'issues.copy-link')!
    const out = { sign: [b.classList.contains('ok'), b.title] as [boolean, string], head: link().icon }
    r.pane.dispose()
    return out
  }
  test('copied: the sign and the header say so', async () => {
    assert.deepEqual(await used(true), { sign: [true, 'Link copiado'], head: 'check' })
  })
  test('not copied: neither does', async () => {
    assert.deepEqual(await used(false), { sign: [false, 'Copiar link'], head: 'link-simple' })
  })
  test('a tab disposed before the answer is left alone', async () => {
    assert.deepEqual((await used(true, true)).sign, [false, 'Copiar link'])
  })
})
