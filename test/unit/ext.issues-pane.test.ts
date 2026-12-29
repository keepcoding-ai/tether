// The issue's tab in reading, over a fake DOM (issues-pane-rig.ts) and the real client over a fake daemon: how many nodes an item
// costs in the light form, that an event repaints only its row in the same element, that a tab out of sight does no work, that a
// link's item is brought into view, and the states in which the tab has no issue to show. Counts, never time.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { doc, FNode, nodeCount } from './issues-pane-rig.ts'
import { NO_DAEMON } from '../../app/shared/api.ts'
import { addDeliverables, askQuestion } from '../../extensions/issues/item-rules.ts'
import { IssuesClient, type IssuesDaemon } from '../../extensions/issues/renderer/client.ts'
import { IssuePane, type IssueHost, type MarkdownReader } from '../../extensions/issues/renderer/issue-pane.ts'
import { issueIdOf, noticeOf } from '../../extensions/issues/renderer/pane-rules.ts'
import { viewOf } from '../../extensions/issues/renderer/flip-rules.ts'
import { createNewsMemory, type NewsMemory } from '../../extensions/issues/renderer/news-memory.ts'
import { itemsWithNews, newsItemsOf } from '../../extensions/issues/renderer/news-rules.ts'
import { issueTab, issueTabView, TabWatch } from '../../extensions/issues/renderer/tabs.ts'
import type { PlanLike } from '../../extensions/issues/renderer/sections.ts'
import { setRules } from '../../extensions/issues/workflow-rules.ts'
import { readFileSync } from 'node:fs'
import type { IssueDocument, IssueEvent } from '../../extensions/issues/schema.ts'
import { ISSUE_ID, Scene } from './issues-screen-fixture.ts'

const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const refusal = (code: string, message: string): Error => Object.assign(new Error(message), { code })

class Fake implements IssuesDaemon {
  reads = 0
  read: () => unknown = () => ({})
  private readonly listeners = new Set<(e: IssueEvent) => void>()
  request<T>(name: string, args?: { name?: string }): Promise<T> {
    if (name === 'path') return Promise.resolve({ path: `/anexos/${args?.name ?? ''}` } as T)
    if (name !== 'read') return Promise.reject(new Error(`unexpected ${name}`))
    this.reads++
    try { return Promise.resolve(this.read() as T) } catch (e) { return Promise.reject(e) }
  }
  onEvent<T>(_name: string, listener: (payload: T) => void): { dispose(): void } {
    const l = listener as unknown as (e: IssueEvent) => void
    this.listeners.add(l)
    return { dispose: () => { this.listeners.delete(l) } }
  }
  emit(e: IssueEvent): void { for (const l of [...this.listeners]) l(e) }
}

interface Rig {
  fake: Fake; scene: Scene; pane: IssuePane; client: IssuesClient
  linkified: string[]; copied: { issue: string; item: string | undefined }[]; menus: string[]
  plan: { updates: { ids: readonly string[]; light: boolean | undefined }[]; news: ReadonlySet<string>[]; shownIds: string[]; onShown: (() => void) | undefined; revealed: string[]; visible: boolean[]; disposed: number; mounted: number }
  api: { title: string; params: unknown[]; setTitles: string[]; visibility: ((e: { isVisible: boolean }) => void)[]; saves: number }
  markdown: { asked: number; set: string[] }
  show(v: boolean): void
  rows(): FNode[]
  row(id: string): FNode
}

async function setup(scene = new Scene('a\nb'), o: { visible?: boolean; params?: object; read?: () => unknown; opened?: { path: string; how: string }[]; news?: NewsMemory; host?: Partial<IssueHost> } = {}): Promise<Rig> {
  const fake = new Fake()
  fake.read = o.read ?? (() => clone(scene.document()))
  const client = new IssuesClient(fake)
  client.start()
  const linkified: string[] = []
  const copied: Rig['copied'] = []
  const menus: string[] = []
  const plan: Rig['plan'] = { updates: [], news: [], shownIds: [], onShown: undefined, revealed: [], visible: [], disposed: 0, mounted: 0 }
  const markdown: Rig['markdown'] = { asked: 0, set: [] }
  const host: IssueHost = {
    client,
    linkify: (t) => { linkified.push(t); return doc.createTextNode(t) as never },
    copyLink: async (issue, item) => { copied.push({ issue, item }); return true },
    menu: (_x, _y, rows) => { menus.push(rows.flatMap((r) => (r === 'sep' ? ['-'] : 'id' in r ? [r.id] : [])).join(',')) },
    bar: () => ({ element: new FNode('button') as never, dispose: () => {} }),
    pick: () => Promise.resolve(undefined),
    channels: { list: () => [], create: () => Promise.resolve({ refusal: 'sem canais' }), openWithQuote: () => false, peek: () => false },
    onChannel: () => ({ dispose: () => {} }),
    desks: { list: () => [], drawers: () => [], nameOf: () => undefined, onDidChange: () => ({ dispose: () => {} }) },
    onClosed: () => ({ dispose: () => {} }),
    agents: () => [],
    say: () => {},
    ...(o.news ? { news: o.news } : {}),
    mountPlan: (options) => {
      plan.mounted++
      plan.onShown = options.onShown
      const like: PlanLike = {
        update: (_v, ids, light, news) => { plan.updates.push({ ids, light }); plan.news.push(news ?? new Set()) },
        shown: () => plan.shownIds,
        reveal: (id) => { plan.revealed.push(id); return true },
        setVisible: (v) => { plan.visible.push(v) },
        dispose: () => { plan.disposed++ },
      }
      return like
    },
    markdown: () => { markdown.asked++; return Promise.resolve<MarkdownReader>({ element: new FNode('iframe') as never, set: (t) => { markdown.set.push(t) }, dispose: () => {} }) },
    saved: () => { api.saves++ },
    now: () => Date.parse('2026-12-12T12:00:00.000Z'),
    ...(o.opened ? {
      files: {
        pickFile: () => Promise.resolve(null), pathOf: () => '', open: (path: string, how: string) => { o.opened!.push({ path, how }) }, mac: false,
        openFolder: () => Promise.resolve({ ok: true as const }),
      },
    } : {}),
    ...o.host,
  }
  const api: Rig['api'] = { title: 'Issue', params: [], setTitles: [], visibility: [], saves: 0 }
  const pane = new IssuePane(host, ISSUE_ID)
  const visible = o.visible ?? true
  pane.init({
    params: { issueId: ISSUE_ID, ...(o.params ?? {}) },
    api: {
      id: `issue:${ISSUE_ID}`, get title() { return api.title }, isVisible: visible,
      onDidVisibilityChange: (cb: (e: { isVisible: boolean }) => void) => { api.visibility.push(cb); return { dispose: () => {} } },
      setTitle: (t: string) => { api.title = t; api.setTitles.push(t) },
      updateParameters: (p: unknown) => { api.params.push(p) },
    },
  } as never)
  await tick()
  const el = pane.element as unknown as FNode
  return {
    fake, scene, pane, client, linkified, copied, menus, plan, api, markdown,
    show: (v) => { for (const cb of api.visibility) cb({ isVisible: v }) },
    rows: () => el.querySelectorAll('.is-it'),
    row: (id) => { const r = el.querySelectorAll('.is-it').find((e) => e.dataset.id === id); assert.ok(r, `row ${id}`); return r },
  }
}

const qid = (s: Scene, n = 0): string => s.items.questions[n]!.id
const yid = (s: Scene, n = 0): string => s.items.yours[n]!.id
const did = (s: Scene, n = 0): string => s.items.deliverables[n]!.id
const ask = (s: Scene, question: string, detail?: string): IssueEvent => s.act((d, st) => askQuestion(d, { question, ...(detail ? { detail } : {}) }, st))

describe('the light form', () => {
  test('a small issue: no heads; a line costs at most 13 nodes, its three signs included, and a deliverable a fixed number more and five per check', async () => {
    const scene = new Scene('a\nb')
    scene.act((d, s) => askQuestion(d, { question: 'Qual planta?', detail: 'a de 2024 ou a nova' }, s))
    scene.deliverables({ text: 'Planta lida', description: 'O arquivo da casa', passlist: ['tem escala', 'tem a cozinha'] })
    scene.deliver(did(scene))
    scene.item({ add: { section: 'yours', text: 'Ver o orçamento' } })
    const r = await setup(scene)
    const snap = r.pane.snapshot()
    assert.equal(snap.light, true)
    assert.equal((r.pane.element as unknown as FNode).querySelectorAll('.is-sh').length, 0, 'no section heads')
    assert.deepEqual(r.rows().map((e) => e.dataset.id), [qid(scene), did(scene), yid(scene)])
    const costs = r.rows().map((e) => nodeCount(e))
    console.log(`  nodes per item (light form): ${costs.join(', ')}`)
    for (const c of [costs[0]!, costs[2]!]) assert.ok(c <= 13, `${c} nodes`)
    assert.ok(costs[1]! <= 24 + 5 * 2, `${costs[1]} nodes`)
    // What waits for the person is first, in full text.
    assert.match(r.row(qid(scene)).textContent, /Qual planta\?/)
    assert.match(r.row(did(scene)).textContent, /O arquivo da casa.*Passlist 2 de 2.*tem escala.*tem a cozinha/)
    assert.equal(r.row(did(scene)).querySelector('.is-dbar'), null, 'the count alone')
  })

  test('more than five things bring the heads, in place: the rows stay the same elements', async () => {
    const scene = new Scene('a')
    ask(scene, 'Qual planta?')
    const r = await setup(scene)
    const before = new Map(r.rows().map((e) => [e.dataset.id!, e]))
    assert.equal(r.pane.snapshot().light, true)
    for (const t of ['um', 'dois', 'tres', 'quatro', 'cinco']) r.fake.emit(scene.item({ add: { section: 'yours', text: t } }))
    assert.equal(r.pane.snapshot().light, false)
    const el = r.pane.element as unknown as FNode
    assert.ok(el.querySelectorAll('.is-sh').length >= 2)
    for (const [id, e] of before) assert.ok(r.row(id) === e, `${id} is the same element`)
    assert.ok(el.querySelector('.is-secs')!.classList.contains('two'))
  })
})

describe('an event repaints only its row, in place', () => {
  test('the changed row keeps its element and its sign; the others are not looked at', async () => {
    const scene = new Scene('a')
    for (let i = 1; i <= 8; i++) scene.item({ add: { section: 'yours', text: `item ${i}` } })
    const r = await setup(scene)
    const before = new Map(r.rows().map((e) => [e.dataset.id!, e]))
    const signs = new Map([...before].map(([id, e]) => [id, e.querySelector('.is-lk')]))
    const painted = r.linkified.length
    r.fake.emit(scene.item({ ids: [yid(scene, 2)], text: 'item três, outra vez' }))
    for (const [id, e] of before) { assert.ok(r.row(id) === e, 'the same element'); assert.ok(e.querySelector('.is-lk') === signs.get(id), 'the same element') }
    assert.equal(r.row(yid(scene, 2)).textContent, 'item três, outra vez')
    console.log(`  texts painted by one event: ${r.linkified.length - painted} of ${before.size} rows`)
    assert.equal(r.linkified.length - painted, 1)
    // A mark done: still one row.
    const again = r.linkified.length
    r.fake.emit(scene.item({ ids: [yid(scene, 4)], done: true }))
    assert.equal(r.row(yid(scene, 4)).dataset.st, 'done')
    assert.equal(r.linkified.length - again, 1)
  })

  test('a question answered moves to its folded group and the other rows do not move or repaint', async () => {
    const scene = new Scene('a')
    ask(scene, 'Primeira?')
    ask(scene, 'Segunda?')
    for (let i = 1; i <= 5; i++) scene.item({ add: { section: 'yours', text: `item ${i}` } })
    const r = await setup(scene)
    const second = r.row(qid(scene, 1))
    const painted = r.linkified.length
    r.fake.emit(scene.resolve(qid(scene, 0), 'a nova'))
    assert.ok(r.row(qid(scene, 1)) === second, 'the same element')
    assert.equal(r.rows().some((e) => e.dataset.id === qid(scene, 0)), false, 'the answered one is folded away')
    const line = (r.pane.element as unknown as FNode).querySelector('.is-fl')
    assert.ok(line, 'the folded group line')
    assert.equal(line.textContent, '1 respondida, a última: Primeira? a nova', 'one sentence')
    assert.deepEqual(r.linkified.slice(painted), ['a última: Primeira?', 'a nova'], 'only the folded line was painted')
  })

  test('the list has one listener per kind and no row has any; every row says which item it is', async () => {
    const scene = new Scene('a')
    ask(scene, 'Qual?')
    for (let i = 1; i <= 6; i++) scene.item({ add: { section: 'yours', text: `item ${i}` } })
    const r = await setup(scene)
    const list = (r.pane.element as unknown as FNode).querySelector('.is-secs')!
    assert.deepEqual(list.listening, { click: 1, contextmenu: 1, keydown: 1, input: 1, auxclick: 1, focusin: 1, animationend: 1 })
    for (const row of r.rows()) { assert.deepEqual(row.listening, {}); assert.deepEqual(row.querySelector('.is-lk')!.listening, {}); assert.ok(row.dataset.id) }
    r.row(yid(scene, 1)).querySelector('.is-lk')!.fire('click')
    assert.deepEqual(r.copied, [{ issue: ISSUE_ID, item: yid(scene, 1) }])
    const ev = r.row(qid(scene)).fire('contextmenu', { clientX: 4, clientY: 5 })
    assert.equal(ev.defaultPrevented, true)
    assert.deepEqual(r.menus, ['issues.resolve,-,issues.discuss,issues.discuss-other,-,issues.copy-link'])
  })
})

describe('the state word of a deliverable still to come', () => {
  test('says on hover that it is still to be delivered; the row keeps no title of its own', async () => {
    const scene = new Scene('a')
    scene.act((d, s) => addDeliverables(d, [{ text: 'Planta lida' }], s))
    const r = await setup(scene)
    const w = r.row(scene.items.deliverables[0]!.id).querySelector('.is-w')!
    assert.ok(w.textContent.length > 0)
    assert.equal(w.title, `${w.textContent}: ainda vai ser entregue`)
  })
})

describe('what a deliverable says (sections.ts)', () => {
  const VISION = '## Visão\n\nA frase.\n\n- v1: Acho a planta\n- v2: Leio a escala'
  /** The full form: a deliverable with everything, and one with its name alone. */
  const scene = (light = false): Scene => {
    const s = new Scene(light ? 'a' : 'a\nb\nc\nd\ne')
    s.description = VISION
    s.act((d, st) => addDeliverables(d, [{ text: 'Planta lida', description: 'O desenho da casa', passlist: ['tem escala', 'tem a cozinha', 'cabe em A3'], why: 'v2 | a obra depende dela' }, { text: 'Orçamento' }], st))
    return s
  }
  const check = (s: Scene, n: number): string => s.items.deliverables[0]!.passlist[n]!.id
  const said = (row: FNode): string[] => row.querySelectorAll('.is-ck').map((e) => `${e.className.replace('is-ck ', '')}|${e.textContent}`)
  const bar = (row: FNode): string | undefined => row.querySelector('.is-dbar')?.children.map((e) => (e.className === 'on' ? '#' : '-')).join('')

  test('a check that passes changes its mark, the count and the bar, and only its row is made again', async () => {
    const s = scene()
    const r = await setup(s)
    assert.equal(r.pane.snapshot().light, false)
    const row = r.row(did(s)), other = r.row(did(s, 1)), title = other.querySelector('.is-ti')
    assert.equal(row.querySelector('.is-ds')!.textContent, 'O desenho da casa')
    assert.deepEqual(said(row), ['wait|Falta passar: tem escala', 'wait|Falta passar: tem a cozinha', 'wait|Falta passar: cabe em A3'])
    assert.deepEqual([row.querySelector('.is-dc')!.textContent, bar(row)], ['0 de 3', '---'])
    r.fake.emit(s.pass(check(s, 1)))
    assert.ok(r.row(did(s)) === row, 'the same element')
    assert.deepEqual(said(row), ['wait|Falta passar: tem escala', 'pass|Passada: tem a cozinha', 'wait|Falta passar: cabe em A3'])
    assert.deepEqual([row.querySelector('.is-dc')!.textContent, bar(row), row.querySelector('.is-dc')!.classList.contains('full')], ['1 de 3', '#--', false])
    assert.ok(other.querySelector('.is-ti') === title, 'the other row was not made again')
    r.fake.emit(s.deliver(did(s)))
    assert.deepEqual([row.querySelector('.is-dc')!.textContent, bar(row), row.querySelector('.is-dc')!.classList.contains('full')], ['3 de 3', '###', true])
    assert.equal(row.querySelectorAll('.is-ck').some((e) => e.querySelector('button') !== null || e.querySelector('input') !== null), false, 'the marks are no control')
  })

  test('delivered with no mark: how many there are, why, no bar, and nothing said as passed or missing', async () => {
    const s = scene()
    s.deliver(did(s))
    s.unmark(did(s))
    const row = (await setup(s)).row(did(s))
    assert.deepEqual([row.querySelector('.is-dc')!.textContent, bar(row)], ['3 verificações', undefined])
    assert.match(row.querySelector('.is-dhint')!.textContent, /^Entregue antes de a passlist existir\./)
    assert.deepEqual(said(row), ['none|tem escala', 'none|tem a cozinha', 'none|cabe em A3'])
  })

  test('returned: the note with its label apart, and every check to pass again', async () => {
    const s = scene()
    s.deliver(did(s))
    s.returnIt(did(s), 'falta a cozinha')
    const row = (await setup(s)).row(did(s))
    assert.equal(row.querySelector('.is-dnote')!.textContent, 'Devolvida: “falta a cozinha”. Voltou para o plano.')
    assert.equal(row.querySelector('.is-dnote')!.querySelector('.is-n')!.textContent, 'Devolvida:')
    assert.equal(row.querySelector('.is-dc')!.textContent, '0 de 3')
  })

  test('without description, passlist or vision nothing is left behind: no title over nothing', async () => {
    const s = scene()
    const outside = (await setup(s)).row(did(s, 1))
    assert.equal(outside.querySelector('.is-ds'), null)
    assert.equal(outside.querySelector('.is-dp'), null)
    assert.match(outside.querySelector('.is-dv')!.textContent, /fora dos tópicos da visão/)
    s.description = ''
    const bare = (await setup(s)).row(did(s, 1))
    assert.equal(bare.querySelector('.is-db'), null)
    assert.equal(bare.querySelector('.is-dh'), null)
  })

  for (const light of [false, true]) {
    test(`${light ? 'light' : 'full'}: the topics lead to the vision, with the reason; the keyboard on one stays when a check passes`, async () => {
      const s = scene(light)
      const r = await setup(s)
      assert.equal(r.pane.snapshot().light, light)
      const row = r.row(did(s))
      const topic = (): FNode => row.querySelector('.is-svb')!
      assert.equal(row.querySelector('.is-dv')!.textContent, `${light ? '' : 'Atende na visão'}2Leio a escalaa obra depende dela`)
      const before = topic()
      before.focus()
      before.fire('focusin')
      r.fake.emit(s.pass(check(s, 0)))
      assert.equal(topic() === before, false, 'made again')
      assert.ok(doc.activeElement === topic(), 'the keyboard is on the new one')
      assert.equal(topic().tabIndex, 0)
      topic().fire('click')
      assert.ok(r.row('v2').classList.contains('hit'))
      assert.ok(doc.activeElement === r.row('v2'))
    })
  }
})

describe('a delivery\'s file', () => {
  const gesture = { button: 0, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }
  const delivered = (file?: string): Scene => {
    const scene = new Scene('a')
    scene.attachments = [{ name: 'menu.png', size: 10, at: '2026-12-12T10:00:00.000Z' }]
    scene.deliverables({ text: 'O menu medido' })
    scene.deliver(scene.items.deliverables[0]!.id, file)
    return scene
  }
  const did = (s: Scene): string => s.items.deliverables[0]!.id

  test('shows beside the delivery\'s text as a button with its name; a click peeks it and a Ctrl+click opens it in a tab', async () => {
    const opened: { path: string; how: string }[] = []
    const scene = delivered('menu.png')
    const r = await setup(scene, { opened })
    const row = r.row(did(scene))
    const b = row.querySelector('.is-df')!
    assert.equal(b.dataset.file, 'menu.png')
    assert.equal(b.querySelector('.is-df-n')!.textContent, 'menu.png')
    assert.equal(row.querySelector('.is-ti')!.textContent, 'O menu medido')
    assert.equal(b.listening.click ?? 0, 0, 'the list\'s one listener takes it')
    assert.equal(b.fire('click', gesture).defaultPrevented, true)
    b.querySelector('.is-df-n')!.fire('click', { ...gesture, ctrlKey: true })
    await tick()
    assert.deepEqual(opened, [{ path: '/anexos/menu.png', how: 'peek' }, { path: '/anexos/menu.png', how: 'open' }])
  })

  test('no file, or a file no longer among the attachments: the text only', async () => {
    const plain = delivered()
    const a = await setup(plain, { opened: [] })
    assert.equal(a.row(did(plain)).querySelector('.is-df'), null)
    const gone = delivered('velho.png')
    const b = await setup(gone, { opened: [] })
    assert.equal(b.row(did(gone)).querySelector('.is-df'), null)
    assert.equal(b.row(did(gone)).querySelector('.is-ti')!.textContent, 'O menu medido')
  })
})

describe('a tab out of sight', () => {
  test('does no work while hidden and pays once on show', async () => {
    const scene = new Scene('a')
    ask(scene, 'Qual?')
    for (let i = 1; i <= 6; i++) scene.item({ add: { section: 'yours', text: `item ${i}` } })
    const r = await setup(scene, { visible: false })
    assert.equal(r.pane.snapshot().paints, 0)
    assert.equal(r.rows().length, 0)
    for (let i = 0; i < 5; i++) r.fake.emit(scene.item({ add: { section: 'yours', text: `novo ${i}` } }))
    assert.equal(r.linkified.length, 0, 'nothing painted')
    assert.equal(r.plan.mounted, 0)
    assert.equal(r.pane.snapshot().stale, true)
    r.fake.emit(scene.set({ title: 'Outro nome' }))
    assert.equal(r.api.title, '#1 Outro nome', 'the title is cheap and follows')
    assert.equal(r.pane.snapshot().paints, 0)
    r.show(true)
    const snap = r.pane.snapshot()
    assert.equal(snap.paints, 1)
    assert.equal(snap.stale, false)
    assert.equal(r.rows().length, 12)
    assert.equal(r.linkified.length, 12, 'each text painted once')
    r.show(true)
    assert.equal(r.pane.snapshot().paints, 1, 'showing again with nothing pending pays nothing')
  })
})

describe('a link brings an item into view', () => {
  test('an item in a folded group: the group opens, the row scrolls and flashes; the flash leaves with its animation', async () => {
    const scene = new Scene('a')
    ask(scene, 'Primeira?')
    ask(scene, 'Segunda?')
    for (let i = 1; i <= 5; i++) scene.item({ add: { section: 'yours', text: `item ${i}` } })
    scene.resolve(qid(scene, 0), 'a nova')
    const r = await setup(scene)
    assert.equal(r.rows().some((e) => e.dataset.id === qid(scene, 0)), false)
    r.pane.reveal(qid(scene, 0))
    const row = r.row(qid(scene, 0))
    assert.deepEqual(row.scrolled, [{ block: 'center' }])
    assert.ok(row.classList.contains('hit'))
    assert.equal(r.row(qid(scene, 1)).classList.contains('hit'), false)
    assert.ok(r.api.params.length >= 1 && r.api.saves >= 1, 'the opened group is saved')
    row.fire('animationend')
    assert.equal(row.classList.contains('hit'), false)
  })

  test('hidden: it is only marked, and paid when the tab shows; before the reading too', async () => {
    const scene = new Scene('a')
    ask(scene, 'Qual?')
    for (let i = 1; i <= 5; i++) scene.item({ add: { section: 'yours', text: `item ${i}` } })
    const r = await setup(scene, { visible: false })
    r.pane.reveal(yid(scene, 3))
    assert.equal(r.rows().length, 0)
    r.show(true)
    assert.ok(r.row(yid(scene, 3)).classList.contains('hit'))
    // Born before the daemon answered.
    const held = new Fake()
    void held
    const late = await setup(scene, { read: () => new Promise(() => {}) })
    late.pane.reveal(yid(scene, 1))
    assert.equal(late.rows().length, 0)
  })

  test('an item of the plan opens the plan section and asks the accordion; an unknown one says so', async () => {
    const scene = new Scene('M\n  a\n  b')
    ask(scene, 'Qual?')
    ask(scene, 'Outra?')
    const r = await setup(scene)
    assert.equal(r.pane.snapshot().light, false)
    const p = scene.items.plan[1]!.id
    r.pane.reveal(p)
    assert.deepEqual(r.plan.revealed, [p])
    r.pane.reveal('y99')
    const note = (r.pane.element as unknown as FNode).querySelector('.is-miss')!
    assert.equal(note.hidden, false)
    assert.match(note.textContent, /y99 não está nesta issue/)
    r.pane.reveal(p)
    assert.equal(note.hidden, true)
  })

  test('the plan only works in the sections that are open and in sight', async () => {
    const scene = new Scene('M\n  a\n  b')
    ask(scene, 'Qual?')
    ask(scene, 'Outra?')
    const r = await setup(scene)
    assert.equal(r.plan.mounted, 1)
    assert.equal(r.plan.updates.length, 1)
    const head = (r.pane.element as unknown as FNode).querySelectorAll('.is-sh').find((e) => e.dataset.sec === 'plan')!
    head.fire('click')
    assert.equal(r.plan.visible.at(-1), false, 'a shut plan is not in view')
    assert.equal(r.plan.mounted, 1, 'and it is not mounted again')
  })
})

describe('the description', () => {
  test('no description, no sign; with one, the sign opens it through the reading piece, once', async () => {
    const none = await setup(new Scene('a'))
    assert.equal(none.pane.snapshot().description.sign, false)
    const scene = new Scene('a')
    scene.description = '# Título\ntexto'
    const r = await setup(scene)
    assert.equal(r.pane.snapshot().description.sign, true)
    assert.equal(r.markdown.asked, 0, 'nothing is loaded before it is opened')
    const sign = (r.pane.element as unknown as FNode).querySelector('.is-dsc')!
    sign.fire('click')
    await tick()
    assert.equal(r.markdown.asked, 1)
    assert.deepEqual(r.markdown.set, ['# Título\ntexto'])
    sign.fire('click')
    sign.fire('click')
    await tick()
    assert.equal(r.markdown.asked, 1)
    assert.equal(r.markdown.set.length, 1, 'the same text is not given twice')
  })
})

describe('the states of the tab', () => {
  const noticeOfPane = (r: Rig): FNode => (r.pane.element as unknown as FNode).querySelector('.is-notice')!

  test('reading: a text, and nothing else on screen', async () => {
    const r = await setup(new Scene('a'), { read: () => new Promise(() => {}) })
    assert.equal(r.pane.snapshot().notice, 'loading')
    assert.match(noticeOfPane(r).textContent, /Lendo a issue/)
    assert.equal((r.pane.element as unknown as FNode).querySelector('.is-head')!.hidden, true)
  })

  test('issue not found: the cause and the next step; no retry', async () => {
    const r = await setup(new Scene('a'), { read: () => { throw refusal('no-issue', 'não existe') } })
    assert.equal(r.pane.snapshot().notice, 'gone')
    const text = noticeOfPane(r).textContent
    assert.match(text, new RegExp(`${ISSUE_ID}.*não existe mais`))
    assert.match(text, /Feche esta guia/)
    assert.ok(noticeOfPane(r).querySelector('[data-retry]') === null, 'it is not there')
  })

  test('broken file: the daemon\'s cause, where to look, and a retry that reads again and clears it', async () => {
    let broken = true
    const scene = new Scene('a')
    const r = await setup(scene, { read: () => { if (broken) throw refusal('broken-file', 'falta ITEMS.json: a criação parou no meio'); return clone(scene.document()) } })
    assert.equal(r.pane.snapshot().notice, 'broken')
    const text = noticeOfPane(r).textContent
    assert.match(text, /falta ITEMS\.json/)
    assert.match(text, /Confira o arquivo da issue/)
    broken = false
    noticeOfPane(r).querySelector('[data-retry]')!.fire('click')
    await tick()
    assert.equal(r.pane.snapshot().notice, undefined)
    assert.equal(noticeOfPane(r).hidden, true)
    assert.equal(r.fake.reads, 2)
  })

  test('daemon away: says so with the next step; what was on screen stays, and it clears when the reading comes back', async () => {
    const scene = new Scene('a')
    ask(scene, 'Qual?')
    for (let i = 1; i <= 5; i++) scene.item({ add: { section: 'yours', text: `item ${i}` } })
    let away = false
    const r = await setup(scene, { read: () => { if (away) throw new Error(NO_DAEMON); return clone(scene.document()) } })
    const rows = r.rows().length
    assert.ok(rows > 0)
    away = true
    await r.client.reload(ISSUE_ID)
    await r.client.open(ISSUE_ID).reload()
    await tick()
    assert.equal(r.pane.snapshot().notice, 'offline')
    assert.match(noticeOfPane(r).textContent, /Sem conexão com o tetherd.*A leitura volta sozinha/)
    assert.equal(r.rows().length, rows, 'the rows stay')
    away = false
    await r.client.open(ISSUE_ID).reload()
    await tick()
    assert.equal(r.pane.snapshot().notice, undefined)
  })

  test('an issue deleted while open: the tab says so', async () => {
    const scene = new Scene('a')
    const r = await setup(scene)
    r.fake.emit(scene.gone())
    assert.equal(r.pane.snapshot().notice, 'gone')
    assert.equal((r.pane.element as unknown as FNode).querySelector('.is-secs')!.hidden, true)
  })

  test('the words are pure', () => {
    const ready = { status: 'ready' as const, offline: false, doc: {} as IssueDocument }
    assert.equal(noticeOf('i_x', ready), undefined)
    assert.equal(noticeOf('i_x', { status: 'loading', offline: false })?.blocks, true)
    assert.equal(noticeOf('i_x', { ...ready, offline: true })?.blocks, false)
    assert.equal(issueIdOf(undefined, 'issue:i_x'), 'i_x')
    assert.equal(issueIdOf({ issueId: 'i_y' }, 'issue:i_x'), 'i_y')
    assert.equal(issueIdOf(undefined, 'issue:'), undefined)
  })
})

describe('folds and the tab', () => {
  test('a folded section is saved with the tab and comes back shut', async () => {
    const scene = new Scene('M\n  a')
    ask(scene, 'Qual?')
    ask(scene, 'Outra?')
    const r = await setup(scene)
    const heads = (): FNode[] => (r.pane.element as unknown as FNode).querySelectorAll('.is-sh')
    heads().find((e) => e.dataset.sec === 'needs')!.fire('click')
    assert.equal(r.rows().length, 0)
    assert.deepEqual(r.api.params.at(-1), { issueId: ISSUE_ID, folds: { 's:needs': true }, plan: {} })
    assert.ok(r.api.saves >= 1)
    const again = await setup(scene, { params: { folds: { 's:needs': true } } })
    assert.equal(again.rows().length, 0)
    assert.equal(again.pane.snapshot().light, false)
  })
})

describe('the number in the header', () => {
  test('it stands before the title, in the full form and the light one; the title is only the title and its name says the number once', async () => {
    const full = new Scene('a\nb')
    for (let i = 1; i <= 6; i++) full.item({ add: { section: 'yours', text: `item ${i}` } })
    for (const scene of [full, new Scene('a')]) {
      const r = await setup(scene)
      assert.equal(r.pane.snapshot().light, scene !== full)
      const row = (r.pane.element as unknown as FNode).querySelector('.is-title')!
      assert.deepEqual(row.children.slice(0, 2).map((c) => c.textContent), ['#1', 'Levantar a planta'])
      assert.equal(row.children[0]!.getAttribute('aria-hidden'), 'true')
      assert.equal(row.children[1]!.getAttribute('aria-label'), 'issue 1: Levantar a planta')
      assert.equal(r.api.title, '#1 Levantar a planta')
    }
  })
})

describe('the tab strip', () => {
  test('the count is what waits for the person; none, no mark', () => {
    assert.deepEqual(issueTabView('Planta', { withYou: 2 }).marks, [{ kind: 'count', count: 2, tip: 'com você: 2 coisas esperam' }])
    assert.equal(issueTabView('Planta', { withYou: 0 }).marks, undefined)
    assert.equal(issueTabView(undefined, undefined).title, 'Issue')
    assert.equal(issueTabView('Velho', { withYou: 0, number: 16, title: 'Planta' }).title, '#16 Planta', 'the number first: a cut takes the end of the title')
    assert.equal(issueTabView('x', undefined).icon, 'flag')
    assert.equal(issueTabView('x', undefined, 'channel').icon, 'chats-circle', 'the chip follows the flip')
  })

  test('one client listener serves every tab: only the tabs of the issue are called', () => {
    const watch = new TabWatch()
    const a: string[] = []
    const subA = watch.watch('i_a', () => a.push('a1'))
    watch.watch('i_a', () => a.push('a2'))
    watch.watch('i_b', () => a.push('b'))
    watch.told('i_a')
    assert.deepEqual(a, ['a1', 'a2'])
    subA.dispose()
    a.length = 0
    watch.told('i_a')
    assert.deepEqual(a, ['a2'])
    const tab = issueTab({ summary: () => ({ withYou: 3 }) as never, view: (params) => viewOf(params), watch: (id, f) => watch.watch(id, f), close: () => {} })
    assert.equal(tab.describe!({ id: 'issue:i_a', title: 'T', params: {} }).marks?.length, 1)
    assert.equal(tab.describe!({ id: 'issue:i_a', title: 'T', params: { view: 'channel' } }).icon, 'chats-circle')
  })
})

describe('the second column', () => {
  // The column is CSS on a wide tab and the one column on a narrow one: both read the same order of the elements.
  const secsOf = (r: Rig): FNode => (r.pane.element as unknown as FNode).querySelector('.is-secs')!
  const keyOf = (e: FNode): string => (e.classList.contains('is-side') ? 'side' : e.dataset.sec ?? e.className)
  const full = (o: { yours?: boolean; rules?: boolean; files?: boolean } = {}): Scene => {
    // Enough items for the full form even without the workflow and the attachments.
    const scene = new Scene('a\nb\nc\nd\ne\nf\ng')
    scene.act((d, s) => askQuestion(d, { question: 'Qual planta?' }, s))
    scene.act((d, s) => addDeliverables(d, [{ text: 'Planta lida' }, { text: 'Orçamento' }], s))
    if (o.yours !== false) for (const t of ['um', 'dois']) scene.item({ add: { section: 'yours', text: t } })
    if (o.rules !== false) scene.act((d, s) => setRules(d, ['Toda planta tem escala', 'Medir duas vezes'], s, { said: 'Regras' }))
    if (o.files !== false) scene.attachments = [{ name: 'menu.png', size: 10, at: '2026-12-12T10:00:00.000Z' }]
    return scene
  }

  test('wide: the first column has needs, deliveries and plan; the second has yours, the workflow and the attachments, in this order', async () => {
    const r = await setup(full(), { opened: [] })
    assert.equal(r.pane.snapshot().light, false)
    const secs = secsOf(r)
    assert.ok(secs.classList.contains('two'))
    // The vision on top, over both columns, as it was.
    assert.deepEqual(secs.children.filter((e) => !e.hidden).map(keyOf), ['vision', 'needs', 'deliv', 'plan', 'side'])
    const side = secs.querySelector('.is-side')!
    assert.deepEqual(side.children.map(keyOf), ['yours', 'workflow', 'files'])
    assert.deepEqual(side.children.map((e) => e.hidden === true), [false, false, false])
    // The workflow and the attachments are no longer under the list, out of the column.
    assert.equal((r.pane.element as unknown as FNode).children.some((e) => e.classList.contains('is-fs')), false)
  })

  test('narrow: one column in the same order (needs, deliveries, plan, yours, workflow, attachments)', async () => {
    const r = await setup(full(), { opened: [] })
    const order = secsOf(r).all().filter((e) => e.matches('.is-sec') || e.matches('.is-fs')).map(keyOf)
    assert.deepEqual(order, ['vision', 'needs', 'deliv', 'plan', 'yours', 'workflow', 'files'])
  })

  test('any of the three makes the column: the attachments alone, the workflow alone; none of them, no column', async () => {
    const files = await setup(full({ yours: false, rules: false }), { opened: [] })
    assert.equal(files.pane.snapshot().light, false)
    assert.ok(secsOf(files).classList.contains('two'))
    assert.deepEqual(secsOf(files).querySelector('.is-side')!.children.filter((e) => !e.hidden).map(keyOf), ['files'])
    assert.deepEqual(['no-side', 'with-fs', 'fs-first'].map((c) => secsOf(files).classList.contains(c)), [false, true, true], 'the marks the CSS reads')
    const rules = await setup(full({ yours: false, files: false }))
    assert.ok(secsOf(rules).classList.contains('two'))
    assert.deepEqual(secsOf(rules).querySelector('.is-side')!.children.filter((e) => !e.hidden).map(keyOf), ['workflow'])
    const none = await setup(full({ yours: false, rules: false, files: false }), { opened: [] })
    assert.equal(secsOf(none).classList.contains('two'), false)
    assert.equal(secsOf(none).querySelector('.is-side')!.hidden, true)
    assert.deepEqual(['no-side', 'with-fs', 'fs-first'].map((c) => secsOf(none).classList.contains(c)), [true, false, false])
  })

  test('the light form has no second column, even with attachments; the workflow and the attachments stay after the list', async () => {
    const scene = new Scene('a')
    scene.act((d, s) => askQuestion(d, { question: 'Qual planta?' }, s))
    scene.attachments = [{ name: 'menu.png', size: 10, at: '2026-12-12T10:00:00.000Z' }]
    const r = await setup(scene, { opened: [] })
    assert.equal(r.pane.snapshot().light, true)
    assert.equal(secsOf(r).classList.contains('two'), false)
    assert.equal(secsOf(r).children.at(-1)!.classList.contains('is-side'), true)
  })

  test('the CSS: on a wide tab the column (and not only "Suas tarefas") goes to the second track; narrow, it is no box of its own', () => {
    const css = readFileSync(new URL('../../extensions/issues/renderer/issues.css', import.meta.url), 'utf8')
    assert.match(css, /^\.is-side \{ display: contents; \}/m)
    const wide = css.slice(css.indexOf('@container pane (min-width: 860px)'))
    assert.match(wide, /\.is-secs\.two > \.is-side \{[^}]*grid-column: 2;/)
    assert.match(wide, /\.is-secs\.two\.has-vision > \.is-side \{ grid-row: 2/)
    assert.doesNotMatch(css, /\.is-secs\.two > \.is-sec\.yours/)
    // The side column spans them and may be the taller: the left sections keep their height and the rest goes to a last row.
    // At most three sections stand at the left (needs, deliverables, plan), or the empty line and its form; the vision adds one row.
    const lf = wide.replace(/\r\n/g, '\n')
    assert.ok(lf.includes('  .is-secs.two { grid-template-rows: repeat(3, max-content) 1fr; }'))
    assert.ok(lf.includes('  .is-secs.two.has-vision { grid-template-rows: repeat(4, max-content) 1fr; }'))
    assert.ok(lf.includes('grid-row: 1 / span 4;') && lf.includes('.is-secs.two.has-vision > .is-side { grid-row: 2 / span 4; }'))
    // The line under the last section at the left stays in two columns (the leftover is below it), with or without "Suas tarefas"; in one
    // column the rules that hide it are untouched.
    assert.doesNotMatch(lf, /\.is-secs\.two[^{\n]*nth-last-child\(2\) \{ border-bottom: 0; \}/)
    assert.ok(lf.includes('  .is-secs.two.fs-first > .is-sec:nth-last-child(2) { border-bottom: 1px solid var(--border); }'))
    assert.match(css, /^\.is-secs\.fs-first:not\(\.light\) > \.is-sec:nth-last-child\(2\) \{ border-bottom: 0; \}/m)
    assert.match(css, /^\.is-secs\.no-side > \.is-sec:nth-last-child\(2\) \{ border-bottom: 0; \}/m)
    // One column, no gap before the workflow or the attachments: the list's last line of text is followed by their line at once.
    assert.doesNotMatch(css, /\.is-secs[^{\n]*> \.is-side > \.is-fs[^{\n]*\{ margin-top: (22px|0); \}/)
    assert.match(css, /^\.is-secs\.light > \.is-side > \.is-fs:not\(\[hidden\]\)[^{\n]*\{ margin-top: 20px; \}/m)
    // The sheet says "No `:has()`": the column's marks are classes sections.ts puts.
    assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /:has\(/)
  })
})

describe('unfolding is seeing', () => {
  const memory = (): NewsMemory => { const kept = new Map<string, string>(); return createNewsMemory(() => ({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v) } })) }

  test('a section unfolded, then a milestone: what is on show is written as seen and keeps its ring until the tab is left; what stays hidden keeps its news', async () => {
    const scene = new Scene('M\n  a')
    ask(scene, 'Qual?')
    ask(scene, 'Outra?')
    for (const t of ['um', 'dois', 'tres', 'quatro', 'cinco']) scene.item({ add: { section: 'yours', text: t } })
    const news = memory()
    news.see(ISSUE_ID, '2026-12-12T09:00:00.000Z')
    const r = await setup(scene, { news, params: { folds: { 's:needs': true } } })
    const doc = scene.document()
    const asked = doc.questions.map((q) => q.id)
    const planIds = doc.plan.map((p) => p.id)
    const hasNews = (): string[] => [...itemsWithNews(newsItemsOf(doc), news.of(ISSUE_ID), 'user')]
    const head = (): FNode => (r.pane.element as unknown as FNode).querySelectorAll('.is-sh').find((e) => e.dataset.sec === 'needs')!
    assert.equal(r.pane.snapshot().light, false)
    assert.equal(head().querySelector('.is-news')?.textContent, '2 novidades', 'the folded section says its news')
    for (const id of asked) assert.ok(hasNews().includes(id), id + ' keeps news while hidden')
    for (const id of planIds) assert.ok(hasNews().includes(id), id + ' (plan) has news')

    head().fire('click')
    for (const id of asked) assert.equal(news.of(ISSUE_ID)!.items[id], doc.questions.find((q) => q.id === id)!.updated, id + ' written as seen')
    for (const id of planIds) assert.ok(hasNews().includes(id), id + ' (plan) still hidden: keeps its news')
    head().fire('click')
    assert.equal(head().querySelector('.is-news')?.textContent, '2 novidades', 'folded again in the same visit: the rings linger, and so does the count')
    for (const id of asked) assert.ok(!hasNews().includes(id))

    r.plan.shownIds = [...planIds]
    r.plan.onShown!()
    for (const id of planIds) assert.equal(news.of(ISSUE_ID)!.items[id], doc.plan.find((p) => p.id === id)!.updated, id + ' written as seen')
    assert.deepEqual(hasNews().filter((id) => planIds.includes(id)), [])
    assert.ok(planIds.every((id) => r.plan.news.at(-1)!.has(id)), 'the plan keeps its rings')

    r.show(false)
    r.show(true)
    assert.equal(head().querySelector('.is-news') ?? undefined, undefined, 'left and back: nothing to say')
    assert.deepEqual([...r.plan.news.at(-1)!], [], 'the plan is told its marks are gone')
  })
  /** A memory that never marks anything seen: the rings stay where the drawing put them. */
  const unseen = (): NewsMemory => { const m = memory(); m.see(ISSUE_ID, '2026-12-12T09:00:00.000Z'); return { ...m, see: () => false, seeItem: () => false, seeItems: () => false } }

  test('the light form: rows ring on news; looking writes them as seen, and the ring stays until the tab is left', async () => {
    const scene = new Scene('a\nb')
    ask(scene, 'Qual?')
    scene.item({ add: { section: 'yours', text: 'um' } })
    const q = qid(scene)
    const y = yid(scene)
    const r = await setup(scene, { news: unseen() })
    assert.equal(r.pane.snapshot().light, true, 'a small issue: the light form')
    assert.ok(r.row(q).classList.contains('news') && r.row(y).classList.contains('news'), 'ring on the rows with news')
    const ring = r.row(q).querySelector('.is-ti')!.querySelector('.is-ring')!
    assert.equal(ring.getAttribute('aria-label'), 'novidade', 'the row says it')
    assert.equal(ring.title, 'novidade')
    assert.equal(r.row(q).classList.contains('flash'), false, 'nothing flashes on the first drawing')
    const mem = memory()
    mem.see(ISSUE_ID, '2026-12-12T09:00:00.000Z')
    const l = await setup(scene, { news: mem })
    assert.equal(mem.of(ISSUE_ID)!.items[q], scene.document().questions[0]!.updated, 'the light form rows are written as seen')
    assert.equal(mem.of(ISSUE_ID)!.items[y], scene.document().yours[0]!.updated)
    assert.ok(l.row(q).classList.contains('news') && l.row(y).classList.contains('news'), 'the memory has them; the ring stays on show')
    l.show(false)
    assert.ok(l.row(q).classList.contains('news'), 'nothing is painted out of sight')
    l.show(true)
    assert.equal(l.row(q).classList.contains('news') || l.row(y).classList.contains('news'), false)
    assert.equal(l.row(q).querySelector('.is-ring') ?? undefined, undefined)
  })

  test('the full form: questions, deliverables and yours ring; one that comes into the news flashes once', async () => {
    const scene = new Scene('M\n  a')
    for (const t of ['um', 'dois', 'tres', 'quatro', 'cinco']) scene.item({ add: { section: 'yours', text: t } })
    ask(scene, 'Qual?')
    scene.deliverables({ text: 'Entrega' })
    const r = await setup(scene, { news: unseen() })
    assert.equal(r.pane.snapshot().light, false)
    for (const id of [qid(scene), yid(scene), did(scene)]) assert.ok(r.row(id).classList.contains('news'), id + ' rings')
    assert.equal(r.row(qid(scene)).classList.contains('flash'), false)
    // A new row arrives while on show: it rings and flashes; the flash ends by itself.
    r.fake.emit(ask(scene, 'Outra?'))
    await tick()
    const fresh = r.row(qid(scene, 1))
    assert.ok(fresh.classList.contains('news') && fresh.classList.contains('flash'))
    fresh.fire('animationend', { animationName: 'is-flash' })
    assert.equal(fresh.classList.contains('flash'), false)
    assert.equal(r.row(qid(scene)).classList.contains('flash'), false, 'the others did not flash')
  })

  /** The full form with two questions that have news, over a memory that is written. */
  const visit = async (o: { host?: Partial<IssueHost> } = {}): Promise<{ scene: Scene; news: NewsMemory; r: Rig }> => {
    const scene = new Scene('M\n  a')
    for (const t of ['um', 'dois', 'tres', 'quatro', 'cinco']) scene.item({ add: { section: 'yours', text: t } })
    ask(scene, 'Qual?')
    ask(scene, 'Outra?')
    const news = memory()
    news.see(ISSUE_ID, '2026-12-12T09:00:00.000Z')
    if (o.host) scene.issue.channel = 'c_1'
    const r = await setup(scene, { news, ...o })
    assert.equal(r.pane.snapshot().light, false)
    return { scene, news, r }
  }
  const rings = (r: Rig, id: string): boolean => r.row(id).classList.contains('news') && r.row(id).querySelector('.is-ring') !== null
  const flashes = (r: Rig, id: string): boolean => r.row(id).classList.contains('flash')
  const endFlash = (r: Rig, id: string): void => { r.row(id).fire('animationend', { animationName: 'is-flash' }) }

  test('a ringed row flashes once per change by someone else, never for a repaint', async () => {
    const { scene, news, r } = await visit()
    const first = qid(scene)
    assert.ok(rings(r, first))
    assert.equal(flashes(r, first), false, 'what was there at the first drawing does not flash')
    for (const text of ['Qual, de novo?', 'Qual, afinal?']) {
      const event = scene.item({ ids: [first], text })
      r.fake.emit(event)
      await tick()
      assert.ok(rings(r, first) && flashes(r, first), text)
      assert.equal(news.of(ISSUE_ID)!.items[first], scene.document().questions[0]!.updated, 'written as seen')
      endFlash(r, first)
      // The memory moves (a repaint of the marks), and another row changes (a repaint of the rows): the same change, no flash.
      news.see(ISSUE_ID, event.summary!.updated + '~')
      r.fake.emit(scene.item({ ids: [yid(scene)], text: 'um: ' + text }))
      await tick()
      assert.ok(rings(r, first), 'the ring stays')
      assert.equal(flashes(r, first), false, 'no flash again')
    }
  })

  test('the rings stay over a flip to the channel and back', async () => {
    const { scene, r } = await visit({
      host: {
        channels: { list: () => [{ id: 'c_1', name: 'obra', closed: false }] as never, create: () => Promise.resolve({ refusal: 'sem canais' }), openWithQuote: () => false, peek: () => false },
        mountChannel: ((_h: unknown, channel: string) => ({ element: new FNode('div'), channelId: channel, members: () => [], onDidChangeMembers: () => ({ dispose() {} }), focus() {}, work: { pending: () => [] }, quote: () => true, dispose() {} })) as never,
      },
    })
    const flip = (view: 'issue' | 'channel'): void => { (r.pane.element as unknown as FNode).all().find((e) => e.dataset.flip === view)!.fire('click') }
    flip('channel')
    assert.equal(r.pane.snapshot().flip.view, 'channel')
    r.fake.emit(scene.item({ ids: [qid(scene)], text: 'Qual, de novo?' }))
    await tick()
    flip('issue')
    assert.ok(rings(r, qid(scene)) && rings(r, qid(scene, 1)))
    assert.ok(flashes(r, qid(scene)), 'what changed meanwhile flashes on the way back')
    assert.equal(flashes(r, qid(scene, 1)), false)
  })

  test('leaving the tab ends the visit; what arrived or changed meanwhile rings on return', async () => {
    const { scene, r } = await visit()
    const [first, second] = [qid(scene), qid(scene, 1)]
    r.show(false)
    r.fake.emit(scene.item({ ids: [second], text: 'Outra, de novo?' }))
    r.fake.emit(ask(scene, 'Mais uma?'))
    await tick()
    r.show(true)
    assert.equal(rings(r, first), false, 'seen last visit')
    assert.ok(rings(r, second) && flashes(r, second), 'changed while hidden')
    assert.ok(rings(r, qid(scene, 2)) && flashes(r, qid(scene, 2)), 'arrived while hidden')
    r.show(false)
    r.show(true)
    assert.equal(rings(r, second) || rings(r, qid(scene, 2)), false)
  })

  test('her own change takes the ring off', async () => {
    const { scene, r } = await visit()
    const first = qid(scene)
    r.fake.emit(scene.resolve(first, 'a nova'))
    await tick()
    assert.equal((r.pane.element as unknown as FNode).querySelectorAll('.is-it').filter((e) => e.dataset.id === first && e.classList.contains('news')).length, 0)
    assert.ok(rings(r, qid(scene, 1)))
  })

  test('attachments: a file put by someone else is news, counted in the folded head, keyed apart from the items; seen when the section opens', async () => {
    const scene = new Scene('M\n  a')
    scene.attachments = [{ name: 'a.md', size: 1, at: '2026-12-12T10:00:00.000Z', by: 'a1', byName: 'ana' }, { name: 'b.md', size: 1, at: '2026-12-12T10:00:00.000Z', by: 'user', byName: 'Guga' }]
    const items = newsItemsOf(scene.document())
    const seen = { at: '2026-12-12T09:00:00.000Z', items: {} }
    assert.deepEqual([...itemsWithNews(items, seen, 'user')].filter((id) => id.startsWith('file:')), ['file:a.md'], 'hers, not the ones she put')
    const news = memory()
    news.see(ISSUE_ID, '2026-12-12T09:00:00.000Z')
    const r = await setup(scene, { news, opened: [], params: { folds: { 's:files': true } } })
    const el = r.pane.element as unknown as FNode
    const head = (): FNode => el.querySelectorAll('.is-fh')[0]!
    assert.equal(head().querySelector('.is-news')?.textContent, '1 novidade', 'the folded head keeps its count')
    head().fire('click')
    const row = el.querySelectorAll('.is-at').find((e) => e.dataset.name === 'a.md')!
    assert.equal(news.of(ISSUE_ID)!.items['file:a.md'], '2026-12-12T10:00:00.000Z', 'opened: seen')
    assert.ok(row.classList.contains('news') && row.querySelector('.is-ring') !== null, 'the ring stays on show')
    // Put again by someone else: it flashes again, once.
    const again = (): Promise<void> => {
      const at = '2026-12-12T11:00:00.000Z'
      scene.attachments = [{ name: 'a.md', size: 2, at, by: 'a1', byName: 'ana' }, scene.attachments![1]!]
      const summary = scene.document().summary
      r.fake.emit({ id: ISSUE_ID, rev: scene.items.rev, summary: { ...summary, updated: at, updatedBy: 'a1' }, attachments: true })
      return tick()
    }
    const fileRow = (): FNode => el.querySelectorAll('.is-at').find((e) => e.dataset.name === 'a.md')!
    assert.equal(fileRow().classList.contains('flash'), false)
    await again()
    assert.ok(fileRow().classList.contains('news') && fileRow().classList.contains('flash'))
    r.show(false)
    r.show(true)
    assert.equal(fileRow().classList.contains('news'), false)
  })
})

describe('the mark of an agent that is not live', () => {
  test('it carries the initial and the name, the same one for the deviation and the attachment', async () => {
    const { agentMark } = await import('../../extensions/issues/renderer/prop-bar.ts')
    const e = agentMark('slot-ana', 'ana') as unknown as FNode
    assert.equal(e.classList.contains('aid-view'), true)
    assert.equal(e.querySelectorAll('.aid-letter').length, 1, 'one letter square')
    const l = e.querySelectorAll('.aid-letter')[0]! as unknown as { dataset: Record<string, string>; textContent: string; getAttribute(n: string): string | null }
    assert.equal(l.dataset.letter, 'A', 'the initial, upper-cased, in data')
    assert.equal(l.textContent, '', 'not in the text')
    assert.equal(l.getAttribute('aria-hidden'), 'true')
    assert.equal(e.querySelectorAll('.aid-name')[0]!.textContent, 'ana')
  })
})

describe('the mark of a soul and of the person', () => {
  test('a circle and the name', async () => {
    const { agentMark, personMark } = await import('../../extensions/issues/renderer/prop-bar.ts')
    const soul = agentMark('being-ana', 'Ana') as unknown as FNode
    assert.equal(soul.querySelectorAll('.aid-letter')[0]!.classList.contains('aid-round'), true)
    const me = personMark('Guga') as unknown as FNode
    assert.equal(me.querySelectorAll('.aid-person')[0]!.classList.contains('aid-round'), true)
    assert.equal(me.querySelectorAll('.aid-name')[0]!.textContent, 'Guga')
  })
})

describe('the room of the signs and the state word (issues.css)', () => {
  const css = readFileSync(new URL('../../extensions/issues/renderer/issues.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const card = ':is([data-st="open"], [data-st="taken"], [data-st="delivered"]) > .is-ti'
  const has = (line: string): void => assert.ok(css.includes(line), line)

  test('a waiting card keeps the room by the number of signs on its title only; its other lines take the whole row', () => {
    has(`.is-it[data-form="full"]${card} { padding-right: calc(var(--is-sw, 58px) + 6px); }`)
    has(`.is-it.has-blk[data-form="full"]${card} { padding-right: calc(var(--is-sw, 58px) + 28px); }`)
    has('margin: 2px 0 10px 4px; padding: 4px 0 10px 12px;')
    has('gap: 4px 6px; }')
    has('.is-pane .is-secs .is-it[data-form="full"][data-st="delivered"] { --is-g: 4px; padding-left: 4px; }')
    has('.is-sb .is-it.has-blk[data-form="full"] > .is-ti { padding-right: 6px; }')
  })

  test('a block adds no room to the whole row of a waiting card; every other row with a block keeps it', () => {
    const row = '.is-pane .is-it.has-blk:not(:where([data-form="full"]:is([data-st="open"], [data-st="taken"], [data-st="delivered"])))'
    has(`\n${row} { padding-right: calc(var(--is-sw, 58px) + 28px); }`)
    has(`  ${row}, .pa-r.has-blk { padding-right: 6px; }`)
    assert.doesNotMatch(css, /\.is-it\.has-blk \{/)
  })

  test('below 200px a row with the block sign drops the room: the rule comes after the ones it ties with', () => {
    const narrow = css.indexOf('@container sec (max-width: 199px) {\n  .is-pane .is-it.has-blk')
    assert.ok(narrow > css.indexOf('\n.is-pane .is-it.has-blk:not('), 'after the row')
    assert.ok(narrow > css.indexOf('\n.pa-r.has-blk {'), 'after the plan row')
  })

  test('below 300px a milestone with the block sign puts count and state under the title; no other row changes', () => {
    const at = css.indexOf('@container sec (max-width: 299px) {')
    assert.ok(at > 0)
    const rules = css.slice(at, css.indexOf('\n}', at)).split('\n').slice(1)
    assert.equal(rules.length, 3)
    for (const r of rules) assert.ok(r.startsWith('  .pa-m > .pa-r.has-blk > .pa-hd'), r)
    has('.pa-m > .pa-r.has-blk > .pa-hd { grid-template-columns: auto auto minmax(0, 1fr); }')
    has('.pa-m > .pa-r.has-blk > .pa-hd > :is(.pa-pr, .pa-st) { grid-column: 3;')
  })

  test('no rule of the open block draws a line at its side', () => {
    const rules = [...css.matchAll(/^[^\n{]*\.is-blk(?![-\w])[^\n{]*\{[^}]*\}/gm)].map((m) => m[0])
    assert.ok(rules.length >= 5)
    for (const r of rules) assert.doesNotMatch(r, /border-left/)
  })

  test('the state word is at the right of the title at every width; only a section under 260px puts it below', () => {
    has('.is-it[data-w] { display: grid; grid-template-columns: minmax(8ch, 1fr) auto;')
    has('.is-it[data-w] > .is-w { grid-area: 1 / 2; }')
    has('@container sec (max-width: 259px) { .is-it[data-w] > .is-w { grid-area: auto / 1; justify-self: start; } }')
    const narrow = css.slice(css.indexOf('@container pane (max-width: 470px) {\n  .is-t '))
    assert.doesNotMatch(narrow.slice(0, narrow.indexOf('\n}')), /\.is-w\b/)
  })

  test('the row with a word is marked, in the full and in the light form', async () => {
    for (const extra of [0, 1]) {
      const scene = new Scene(extra ? 'M\n  a\n  b\n  c\n  d' : 'a')
      if (extra) for (const t of ['um', 'dois', 'tres', 'quatro', 'cinco']) scene.item({ add: { section: 'yours', text: t } })
      scene.act((d, s) => addDeliverables(d, [{ text: 'Paleta' }], s))
      const r = await setup(scene, { opened: [] })
      const row = r.pane.element as unknown as FNode
      const word = row.querySelector('.is-w')!
      assert.equal(word.parent!.dataset.w, '')
    }
  })
})

describe('the plan on a narrow tab', () => {
  test('the summary colours only "N impedido(s)"', async () => {
    const r = await setup(new Scene('M\n  ! a\nN\n  b'), { opened: [] })
    const sum = (r.pane.element as unknown as FNode).querySelector('.is-bl')!
    assert.equal(sum.textContent, '1 impedido')
    assert.equal(sum.parent!.textContent, '0 de 2 marcos feitos, 1 impedido')
  })

  test('the CSS: the count and the state stay at the right of the title; only under 260px do they go below', () => {
    const css = readFileSync(new URL('../../extensions/issues/renderer/plan.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    assert.match(css, /@container pane \(max-width: 259px\) \{\n  \.pa-hd \{ grid-template-columns: auto auto minmax\(0, 1fr\); \}/)
    assert.doesNotMatch(css, /max-width: 320px/)
  })
})

describe('the header in a narrow tab (issues.css)', () => {
  const css = readFileSync(new URL('../../extensions/issues/renderer/issues.css', import.meta.url), 'utf8')

  test('the "+N" does not shrink; on a closed issue the words are whole and the name gives way', () => {
    assert.match(css, /^\.is-mr \{ flex: none; \}/m)
    assert.match(css, /^\.is-closed > \.is-tx \{ flex: none; \}/m)
    assert.match(css, /^\.is-part\.is-closed > \.aid-view \{ flex: 0 1 auto; min-width: 0; \}/m)
  })

  test('the short words and the flip without words begin at 540px; the rest of the narrow block stays at 470px', () => {
    const lf = css.replace(/\r\n/g, '\n')
    const block = (width: number): string => [...lf.matchAll(new RegExp(`@container pane \\(max-width: ${width}px\\) \\{\\n[\\s\\S]*?\\n\\}`, 'g'))].map((m) => m[0]).join('\n')
    for (const rule of ['.is-wide { display: none; }', '.is-short { display: inline; }', '.is-tight .aid-name { display: none; }']) {
      assert.ok(block(540).includes(rule), rule)
      assert.ok(!block(470).includes(rule), rule)
    }
    assert.ok(lf.includes('@container pane (max-width: 540px) { .is-flip-b { padding: 0 7px; } .is-flip-w { display: none; } }'))
    assert.match(block(470), /\.is-t \{ font-size: 15px;/)
  })

  test('the name of the doer or checker is never cut without an ellipsis: the words give way first, then the name', () => {
    assert.match(css, /^\.is-part:is\(\.is-doing, \.is-checking\) > \.aid-view \{ flex: 0 1 auto; min-width: 0; \}/m)
    assert.match(css, /^\.is-part:is\(\.is-doing, \.is-checking\) > \.is-tx \{ flex-shrink: 9999; \}/m)
  })
})


describe('the text of a block and of the description (description.ts)', () => {
  // The reader's frame pulls Monaco, so its sheet is proved from the source.
  const src = readFileSync(new URL('../../extensions/issues/renderer/description.ts', import.meta.url), 'utf8')

  test('it is read in the drawing\'s size, table cells included', () => {
    assert.match(src, /body\{font-size:13px;line-height:1\.65;/)
    assert.match(src, /table\{font-size:\.95em;line-height:1\.45\}th,td\{padding:5px 10px\}/)
  })
})

describe('the offer to write the vision in a narrow pane (issues.css)', () => {
  const css = readFileSync(new URL('../../extensions/issues/renderer/issues.css', import.meta.url), 'utf8')

  test('its buttons wrap their words inside the pane: a long name never scrolls the issue sideways', () => {
    assert.match(css, /^\.is-v0 \.is-ac \{ min-width: 0; max-width: 100%; height: auto; min-height: 24px; white-space: normal; text-align: left; overflow-wrap: anywhere; \}/m)
  })
})

describe('a folded group is one sentence (sections.ts)', () => {
  const css = readFileSync(new URL('../../extensions/issues/renderer/issues.css', import.meta.url), 'utf8')

  test('answered takes a comma, approved a colon; open, the count stands alone', async () => {
    const scene = new Scene('a')
    scene.act((d, s) => askQuestion(d, { question: 'Primeira?' }, s))
    scene.resolve(qid(scene, 0), 'sim')
    scene.act((d, s) => addDeliverables(d, [{ text: 'Paleta' }, { text: 'Menu' }], s))
    scene.deliver(did(scene))
    scene.approve(did(scene))
    const r = await setup(scene, { opened: [] })
    const lines = (): FNode[] => (r.pane.element as unknown as FNode).querySelectorAll('.is-fl')
    assert.deepEqual(lines().map((l) => l.textContent), ['1 respondida, a última: Primeira? sim', '1 aprovada: Paleta'])
    for (const l of lines()) l.fire('click')
    assert.deepEqual(lines().map((l) => l.textContent), ['1 respondida', '1 aprovada'])
  })

  test('the CSS: one size and one ellipsis, no gap inside the sentence', () => {
    assert.match(css, /^\.is-pane \.is-fl \{ color: var\(--fg-dim\); font-size: 12px; \}/m)
    assert.match(css, /^\.is-fl-s \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/m)
    assert.doesNotMatch(css, /\.is-fl-(l|pk) \{/)
  })
})

describe('the caret beside the balloon (issues.css)', () => {
  const css = readFileSync(new URL('../../extensions/issues/renderer/issues.css', import.meta.url), 'utf8')

  test('out of sight at rest with its room kept; shown by hover or focus of the row and of the title, and where nothing hovers', () => {
    assert.match(css, /^\.is-pane \.is-ia > \.is-ot \{ width: 14px; opacity: 0; \}/m)
    assert.match(css, /:is\(\.is-it, \.is-at, \.pa-r\):is\(:hover, :focus-within\) > \.is-ia > \.is-ot, [^{]*:focus-visible[^{]*\{ opacity: 1; \}/)
    assert.match(css, /\.is-title:is\(:hover, :focus-within\) \.is-signs-p \.ab-act\[aria-haspopup="menu"\][^{]*\{ opacity: 1; \}/)
    assert.match(css, /@media \(hover: none\) \{ \.is-pane \.is-signs-p \.ab-act\[aria-haspopup="menu"\] \{ opacity: 1; \} \}/)
    // Same specificity as the rule that hides it: only coming later shows it.
    const shown = css.indexOf('@media (hover: none) { .is-pane .is-ia > .is-ot { opacity: 1; } }')
    assert.ok(shown > css.indexOf('.is-pane .is-ia > .is-ot { width: 14px; opacity: 0; }'), 'the touch rule of the row comes after')
  })
})
