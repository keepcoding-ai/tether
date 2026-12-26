// The markdown block of an item (extensions/issues): written, replaced and taken out to blocks/.removed/ (never deleted), the flag
// that survives the store being opened again, the text read only when an item is asked for, and the refusal of an unknown item.
// The record is real, in a temporary home; the slots and the notices are fakes.
// Then the block on the issue's tab (the real pane, plan and client over a fake DOM and a fake daemon): what a person writes in it when
// the item is taken out of the issue, and when the item only leaves the page. The editor is a fake; the real one's cursor is the app's.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { ISSUE_REQUESTS } from '../../extensions/issues/daemon/requests.ts'
import { ISSUE_VERBS } from '../../extensions/issues/daemon/verbs.ts'
import { addDeliverables, applyBlock } from '../../extensions/issues/item-rules.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { ItemsDoc, type IssueEvent } from '../../extensions/issues/schema.ts'
import { EditorSlot, type EditorOptions } from '../../extensions/issues/renderer/blocks.ts'
import { TYPING_MS } from '../../extensions/issues/renderer/block-rules.ts'
import { IssuesClient, type IssuesDaemon } from '../../extensions/issues/renderer/client.ts'
import { IssuePane, type IssueHost } from '../../extensions/issues/renderer/issue-pane.ts'
import { PlanAccordion } from '../../extensions/issues/renderer/plan-view.ts'
import { doc as page, FNode } from './issues-pane-rig.ts'
import { ISSUE_ID, PERSON, Scene } from './issues-screen-fixture.ts'
import { openIssuesStore, partOf, pathsOf, todayOnly, TRAVELS } from './issues-record.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
after(() => removeAll(homes))

const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const ANA = { id: 'a1', name: 'ana' }
const GUGA = { id: 'user', name: 'Guga' }

function open(home: string): ops.IssuesCtx {
  let n = 0
  return {
    store: openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0') }),
    slots: { get: () => undefined, list: () => [] },
    channels: () => undefined, notifier: { tell: () => undefined },
  }
}

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-blocks-'))
  homes.push(home)
  const ctx = open(home)
  const born = await ops.createIssue(ctx, ANA, { title: 'Deploy', plan: 'Marco\n  um\n  dois', deliverables: [{ text: 'a tela', description: 'abrir' }] })
  const id = born.summary.id
  return { home, ctx, id, dir: join(home, 'issues', id) }
}

const events = (ctx: ops.IssuesCtx) => { const seen: Array<{ items?: Array<{ id: string; block?: true }>; rev: number }> = []; ctx.store.onChange((e) => seen.push(e)); return seen }

describe('the block of an item', () => {
  test('written, replaced and taken out to blocks/.removed/, one entry and one event each', async () => {
    const { ctx, id, dir, home } = await bench()
    const now = async (): Promise<string> => (TRAVELS ? (await partOf(home, id, 'blocos/p2.json')).text : readFile(join(dir, 'blocks', 'p2.md'), 'utf8'))
    const seen = events(ctx)
    const w = await ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: '# Desenho\n\ncorpo' })
    assert.equal(w.acted, true)
    assert.equal(w.entries.length, 1)
    assert.match(w.entries[0]!.text, /escreveu o bloco de p2/)
    assert.deepEqual(w.items.map((i) => [i.id, (i as { block?: true }).block]), [['p2', true]])
    assert.equal(await now(), '# Desenho\n\ncorpo')
    assert.equal(seen.length, 1)
    assert.deepEqual(seen[0]!.items!.map((i) => i.id), ['p2'])

    const r = await ops.setBlock(ctx, GUGA, { issue: id, item: 'p2', text: 'novo' })
    assert.match(r.entries[0]!.text, /trocou o bloco de p2/)
    assert.equal(r.entries[0]!.by, 'user')
    assert.equal(await now(), 'novo')

    const gone = await ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: '' })
    assert.match(gone.entries[0]!.text, /tirou o bloco de p2/)
    if (TRAVELS) {
      const part = await partOf(home, id, 'blocos/p2.json')
      assert.deepEqual([part.text, part.removed.by], ['novo', 'a1'], 'kept, marked')
    } else {
      assert.deepEqual((await readdir(join(dir, 'blocks'))).sort(), ['.removed'])
      assert.equal(await readFile(join(dir, 'blocks', '.removed', 'p2.md'), 'utf8'), 'novo')
    }
    assert.equal((await ops.readDocument(ctx, id)).plan[1]!.block, undefined)

    // Another block on the same item, taken out again: it has a file of its own, nothing is overwritten.
    await ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: 'terceiro' })
    assert.equal(await ctx.store.readBlock(id, 'p2'), 'terceiro')
    await ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: '' })
    if (TRAVELS) {
      const out = async (): Promise<string[]> => (await Promise.all((await pathsOf(home, id, 'blocos')).map((p) => partOf(home, id, p)))).map((p) => { assert.equal(p.removed.by, 'a1'); return p.text as string }).sort()
      assert.deepEqual(await out(), ['novo', 'terceiro'])
      // The same text written and taken out again is no other version.
      for (const text of ['novo', '', 'quarto']) await ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text })
      await ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: '' })
      assert.deepEqual(await out(), ['novo', 'quarto', 'terceiro'])
      return
    }
    assert.deepEqual((await readdir(join(dir, 'blocks', '.removed'))).sort(), ['p2 (2).md', 'p2.md'])
    assert.equal(await readFile(join(dir, 'blocks', '.removed', 'p2.md'), 'utf8'), 'novo')
  })

  test('every kind of item takes one; taking out what is not there changes nothing', async () => {
    const { ctx, id } = await bench()
    const q = (await ops.ask(ctx, ANA, { issue: id, question: 'qual?' })).items[0]!.id
    const y = (await ops.changeItems(ctx, GUGA, { issue: id, add: { section: 'yours', text: 'faça' } })).items[0]!.id
    const doc = await ops.readDocument(ctx, id)
    for (const item of [doc.plan[0]!.id, doc.deliverables[0]!.id, q, y]) assert.equal((await ops.setBlock(ctx, ANA, { issue: id, item, text: `bloco de ${item}` })).acted, true, item)
    const none = await ops.setBlock(ctx, ANA, { issue: id, item: 'p3', text: '' })
    assert.equal(none.acted, false)
    assert.deepEqual(none.entries, [])
  })


  test('read marks the item and brings no text; read with the item brings it', async () => {
    const { ctx, id } = await bench()
    await ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: 'só com o item' })
    const verbs = Object.fromEntries(ISSUE_VERBS.map((v) => [v.name, v]))
    const run = (args: object) => verbs.read!.run(ctx, ANA, args as never)
    const all = await run({ issue: id, all: true })
    assert.match(all.text, /p2 \[bloco\]/)
    assert.doesNotMatch(all.text, /só com o item/)
    assert.equal((all.data as { block?: string }).block, undefined)
    const one = await run({ issue: id, item: 'p2' })
    assert.match(one.text, /Bloco de p2:\nsó com o item/)
    assert.equal((one.data as { block?: string }).block, 'só com o item')
    const without = await run({ issue: id, item: 'p3' })
    assert.doesNotMatch(without.text, /Bloco de/)
    // The screen's request answers the same: the text only with an item.
    const req = Object.fromEntries(ISSUE_REQUESTS)
    assert.equal((await req.read!(ctx, GUGA, { issue: id }) as { block?: string }).block, undefined)
    assert.equal((await req.read!(ctx, GUGA, { issue: id, item: 'p2' }) as { block?: string }).block, 'só com o item')
  })

  test('the flag survives opening the folder again; the files hold what was written', async () => {
    const { home, ctx, id } = await bench()
    await ops.setBlock(ctx, ANA, { issue: id, item: 'p3', text: 'fica' })
    await ctx.store.dispose()
    const again = open(home)
    const doc = await ops.readDocument(again, id)
    assert.equal(doc.plan[2]!.block, true)
    assert.equal(await again.store.readBlock(id, 'p3'), 'fica')
    assert.equal(await again.store.readBlock(id, 'p2'), undefined)
    await again.store.dispose()
  })

  test('an items.json written before blocks existed still loads', todayOnly, async () => {
    const { home, ctx, id, dir } = await bench()
    await ctx.store.dispose()
    const text = await readFile(join(dir, 'items.json'), 'utf8')
    assert.doesNotMatch(text, /block/)
    assert.doesNotThrow(() => ItemsDoc.parse(JSON.parse(text)))
    await writeFile(join(dir, 'items.json'), text)
    const again = open(home)
    assert.equal((await ops.readDocument(again, id)).plan.length, 3)
    await again.store.dispose()
  })

  test('an unknown item is refused naming it and the next step; nothing is written', async () => {
    const { ctx, id, dir } = await bench()
    await assert.rejects(ops.setBlock(ctx, ANA, { issue: id, item: 'p9', text: 'x' }), code('no-item', /p9.*`read`/))
    await assert.rejects(ops.setBlock(ctx, ANA, { issue: id, item: 'q4', text: 'x' }), code('no-item', /q4/))
    await assert.rejects(readdir(join(dir, 'blocks')), { code: 'ENOENT' })
    await assert.rejects(ctx.store.readBlock(id, '../x'), code('no-item'))
  })

  test('a block over the limit is refused with the way out', async () => {
    const { ctx, id } = await bench()
    await assert.rejects(ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: 'x'.repeat(200_001) }), code('long-text', /attach/))
  })
})

// ---- the block on the tab -----------------------------------------------------------------------------------------------

const nowhere = new FNode('body')

/** What the blocks ask of a node and the shared DOM does not have; and, as the browser does, a node that leaves or moves loses the focus. */
class PNode extends FNode {
  scrollTop = 0
  get parentElement(): FNode | null { return this.parent ?? null }
  get parentNode(): FNode | null { return this.parent ?? null }
  get lastChild(): FNode | null { return this.nodes.at(-1) ?? null }
  prepend(n: FNode): void { this.insertBefore(n, this.nodes[0] ?? null) }
  override matches(selector: string): boolean {
    return selector.split(',').some((raw) => {
      const s = raw.trim().replace(':scope > ', '')
      const m = /^\[data-(\w+)="([^"]*)"\]$/.exec(s)
      return m ? !this.isText && this.dataset[m[1]!] === m[2] : super.matches(s)
    })
  }
  override remove(): void {
    const had = this.parent !== undefined && this.contains(page.activeElement) ? page.activeElement : undefined
    super.remove()
    if (had) { page.activeElement = nowhere; had.fire('blur') }
  }
  /** Ten pixels per element before it in its page. */
  override getBoundingClientRect(): { left: number; top: number; bottom: number; height: number } {
    let root: FNode = this
    while (root.parent) root = root.parent
    const top = root === this ? 0 : root.all().filter((e) => !e.isText).indexOf(this) * 10 - (root as PNode).scrollTop
    return { left: 0, top, bottom: top + (root === this ? 600 : 10), height: root === this ? 600 : 10 }
  }
}

interface FakeEditor { text: string; cursor: number; live: boolean; focused: number; node: FNode; options: EditorOptions }

const settle = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve() }

async function tab(scene: Scene, o: { plan?: object; beside?: () => boolean } = {}) {
  page.createElement = (tag) => new PNode(tag)
  page.activeElement = nowhere
  const listeners = new Set<(e: IssueEvent) => void>()
  const state = {
    asked: [] as string[], refuse: '', editors: [] as FakeEditor[], slow: undefined as Promise<void> | undefined, wire: undefined as Promise<void> | undefined,
    /** The blocks' texts the daemon has (else "trecho de <id>"); with `real`, her writes go into the scene and leave their event in `echo`. */
    blocks: {} as Record<string, string>, real: false, echo: undefined as IssueEvent | undefined,
    /** What the activity answers, the newest first. */
    activity: [] as object[],
    /** The reading piece's press (to write the description). */
    press: undefined as (() => void) | undefined,
  }
  const daemon: IssuesDaemon = {
    request: async <T>(name: string, args: unknown): Promise<T> => {
      const a = args as { item?: string; text?: string; description?: string }
      if (name === 'read') return (a.item === undefined ? JSON.parse(JSON.stringify(scene.document())) : { block: state.blocks[a.item] ?? `trecho de ${a.item}` }) as T
      if (name === 'activity') return state.activity as T
      if (name === 'set' && a.description !== undefined) {
        state.asked.push(`descrição=${a.description}`)
        const ev = scene.set({ description: 'mudou a descrição' }, PERSON)
        // The daemon keeps the body its own way (a line at the end): only the stamp says the event is hers.
        scene.description = `${a.description}\n`
        state.echo = { ...ev, description: true }
        await state.wire
        return { acted: true, summary: ev.summary, rev: ev.rev, items: [], removed: [] } as T
      }
      if (name !== 'block') throw new Error(`unexpected ${name}`)
      state.asked.push(`${a.item}=${a.text}`)
      if (state.real) {
        state.blocks[a.item!] = a.text!
        state.echo = scene.act((d, st) => applyBlock(d, { item: a.item!, on: a.text !== '', text: a.text! }, st), PERSON)
      }
      await state.wire
      if (state.refuse) throw Object.assign(new Error('recusado'), { code: state.refuse })
      return { items: state.real ? state.echo!.items ?? [] : [] } as T
    },
    onEvent: <T>(name: string, l: (p: T) => void) => { if (name === 'issue') listeners.add(l as never); return { dispose: () => {} } },
  }
  const client = new IssuesClient(daemon)
  client.start()
  const slot = new EditorSlot()
  const quiet = { dispose: (): void => {} }
  const host: IssueHost = {
    client, linkify: (t) => page.createTextNode(t) as never, copyLink: async () => true, menu: () => {},
    bar: () => ({ element: new PNode('button') as never, dispose: () => {} }), pick: async () => undefined,
    channels: { list: () => [], create: async () => ({ refusal: '' }), openWithQuote: () => false, peek: () => false },
    onChannel: () => quiet, desks: { list: () => [], drawers: () => [], nameOf: () => undefined, onDidChange: () => quiet }, onClosed: () => quiet,
    agents: () => [], say: () => {}, saved: () => {}, now: () => Date.parse('2026-12-12T12:00:00.000Z'), ...(o.beside ? { channelBeside: o.beside } : {}),
    mountPlan: (options) => new PlanAccordion(options),
    markdown: async (onPress) => { state.press = onPress; return { element: new PNode('iframe') as never, set: () => {}, dispose: () => {} } },
    editors: {
      slot,
      factory: async (parent, options) => {
        await state.slow
        const node = new PNode('textarea')
        ;(parent as unknown as FNode).append(node)
        const e: FakeEditor = { text: options.text, cursor: 0, live: true, focused: 0, node, options }
        node.addEventListener('blur', () => { options.onBlur() })
        state.editors.push(e)
        return { text: () => e.text, cursor: () => e.cursor, insert: () => {}, replace: (t) => { e.text = t }, focus: () => { e.focused++; node.focus() }, dispose: () => { e.live = false } }
      },
    },
  }
  const pane = new IssuePane(host, ISSUE_ID)
  const seen: ((e: { isVisible: boolean }) => void)[] = []
  pane.init({
    params: { issueId: ISSUE_ID, plan: o.plan ?? { p1: true } },
    api: { id: 'x', title: 'Issue', isVisible: true, setTitle: () => {}, updateParameters: () => {}, onDidVisibilityChange: (cb: (e: { isVisible: boolean }) => void) => { seen.push(cb); return quiet } },
  } as never)
  await settle()
  const el = pane.element as unknown as PNode
  const t = {
    pane, el, state, slot, scene,
    emit: async (e: IssueEvent): Promise<void> => { for (const l of [...listeners]) l(e); await settle() },
    row: (id: string): FNode | undefined => el.querySelectorAll(`[data-id="${id}"], [data-key="${id}"]`)[0],
    /** The texts left behind: the words over each. */
    left: (): string[] => el.querySelectorAll('.is-left').flatMap((b) => b.children.map((c) => c.querySelector('.is-blk-gone-t')!.textContent)),
    /** Opens the editor on the item's block and types. */
    write: async (id: string, text: string): Promise<FakeEditor> => {
      pane.writeBlock(id); await settle()
      const e = state.editors.at(-1)!
      e.text = text; e.cursor = 3; e.options.onChange()
      return e
    },
    /** The editor of this text is on the page (and not inside something folded), and where. */
    shown: (e: FakeEditor): boolean => { if (!el.contains(e.node)) return false; for (let x: FNode | undefined = e.node; x; x = x.parent) if (x.hidden) return false; return true },
    within: (e: FakeEditor, id: string): boolean => { const r = t.row(id); return r !== undefined && (r.contains(e.node) || (r.parent?.classList.contains('pa-m') === true && r.parent.contains(e.node))) },
    typing: (e: FakeEditor): boolean => page.activeElement === e.node,
    press: async (n: FNode | undefined): Promise<void> => { assert.ok(n, 'the button is there'); n.fire('click', { button: 0 }); await settle() },
    shut: (n = 0): FNode | undefined => el.querySelectorAll('.is-blk-shut')[n],
    show: async (v: boolean): Promise<void> => { for (const cb of seen) cb({ isVisible: v }); await settle() },
  }
  return t
}

/** One item of each section: q1, p1 (Marco) with p2 and p3, y1, d1, r1, dev1. */
function every(): Scene {
  const s = new Scene('Marco\n  Montar a prateleira\n  Pintar')
  s.ask('Qual cor?')
  s.item({ add: { section: 'yours', text: 'Comprar tinta' } }, PERSON)
  s.deliverables({ text: 'A foto', description: 'abrir' })
  const by = { at: '2026-12-12T10:00:00.000Z', by: 'a1', byName: 'ana', updated: '2026-12-12T10:00:00.000Z' }
  s.items = { ...s.items, workflow: [{ id: 'r1', text: 'Medir duas vezes', ...by }, { id: 'r2', text: 'Cortar uma', ...by }], dev: [{ id: 'dev1', text: 'Cortou sem medir', why: 'pressa', ...by }] } as never
  return s
}
const idsOf = (s: Scene): Record<'q' | 'p' | 'y' | 'd', string> => ({ q: s.items.questions[0]!.id, p: s.items.plan.find((p) => p.text === 'Montar a prateleira')!.id, y: s.items.yours[0]!.id, d: s.items.deliverables[0]!.id })
/** Takes an item out, whatever its section, as the daemon tells it. */
function out(s: Scene, id: string): IssueEvent {
  const items = { ...s.items } as Record<string, unknown>
  for (const k of ['questions', 'plan', 'yours', 'deliverables', 'workflow', 'dev']) items[k] = ((items[k] ?? []) as { id: string }[]).filter((x) => x.id !== id)
  s.items = { ...items, rev: s.items.rev + 1 } as never
  return { id: ISSUE_ID, rev: s.items.rev, summary: s.document().summary, removed: [id] }
}
const gone = (what: string): string => `“${what}” foi tirado da issue. O que você escreveu continua aqui: copie antes de fechar.`

describe('what is being written in the block of an item that is taken out of the issue', () => {
  const ids = idsOf(every())
  for (const [name, id, words] of [['a question', ids.q, 'Qual cor?'], ['a task of the plan', ids.p, 'Montar a prateleira'], ['one of hers', ids.y, 'Comprar tinta'], ['a deliverable', ids.d, 'A foto'], ['a rule', 'r1', 'Medir duas vezes'], ['a deviation', 'dev1', 'Cortou sem medir']] as const) {
    test(`${name}: the text goes to the top of the body with the focus, the cursor and its place on the screen; nothing more is sent; "Fechar" takes it away`, async (c) => {
      c.mock.timers.enable({ apis: ['setTimeout'] })
      const t = await tab(every())
      const e = await t.write(id, 'meu texto')
      assert.equal(t.within(e, id), true)
      assert.equal(t.el.querySelectorAll('.is-left').length, 0, 'no box while there is nothing in it')
      t.el.scrollTop = 900
      const at = e.node.getBoundingClientRect().top
      await t.emit(out(t.scene, id))
      assert.equal(t.row(id) === undefined, true, 'the row is gone')
      assert.deepEqual(t.left(), [gone(words)])
      assert.deepEqual(t.el.children.slice(1, 3).map((n) => n.className.split(' ')[0]), ['is-head', 'is-left'], 'right under the header')
      assert.deepEqual([t.shown(e), e.live, e.text, e.cursor, t.typing(e), t.state.editors.length], [true, true, 'meu texto', 3, true, 1])
      assert.equal(e.node.getBoundingClientRect().top, at, 'where she was looking')
      assert.equal(t.slot.live, 0, 'the window\'s editor is free')
      c.mock.timers.tick(TYPING_MS * 3); await settle()
      e.text = 'meu texto, mais'; e.options.onChange(); c.mock.timers.tick(TYPING_MS * 3); await settle()
      e.options.onBlur(); await settle()
      await t.show(false); await t.show(true)
      await t.emit(t.scene.ask('Outra?'))
      assert.deepEqual([t.left().length, e.live, t.state.asked], [1, true, []])
      await t.press(t.shut())
      assert.deepEqual([t.el.querySelectorAll('.is-left').length, e.live, t.state.asked], [0, false, []])
      t.pane.dispose(); await settle()
    })
  }

  test('a block only being read closes, and so does an editor still on its way', async () => {
    const t = await tab(every())
    t.scene.items = { ...t.scene.items, plan: t.scene.items.plan.map((p) => ({ ...p, block: true as const })) }
    await t.emit({ id: ISSUE_ID, rev: t.scene.items.rev + 5, summary: t.scene.document().summary })
    const { p, y } = idsOf(t.scene)
    t.pane.toggleBlock(p); await settle()
    assert.deepEqual(t.pane.blockState()!.open, [p])
    await t.emit(out(t.scene, p))
    assert.deepEqual([t.pane.blockState()!.open, t.left(), t.el.querySelectorAll('.is-blk').length], [[], [], 0])
    let ready = (): void => {}
    t.state.slow = new Promise((r) => { ready = r })
    t.pane.writeBlock(y); await settle()
    await t.emit(out(t.scene, y))
    ready(); await settle()
    assert.deepEqual([t.pane.blockState()!.open, t.left(), t.el.querySelectorAll('.is-blk').length, t.state.editors.map((e) => e.live), t.slot.live], [[], [], 0, [false], 0])
  })

  test('two at once, the oldest first; each closes alone; the tab going sends nothing', async () => {
    const t = await tab(every())
    const { p, y } = idsOf(t.scene)
    const a = await t.write(p, 'um')
    await t.emit(out(t.scene, p))
    const b = await t.write(y, 'dois')
    assert.deepEqual([a.live, b.live], [true, true], 'the one left behind is not asked out')
    await t.emit(out(t.scene, y))
    assert.deepEqual(t.left(), [gone('Montar a prateleira'), gone('Comprar tinta')])
    assert.deepEqual([t.typing(b), a.text, b.text], [true, 'um', 'dois'])
    await t.press(t.shut(0))
    assert.deepEqual([t.left(), a.live, b.live], [[gone('Comprar tinta')], false, true])
    t.pane.dispose(); await settle()
    assert.deepEqual([b.live, t.state.asked], [false, []])
  })

  test('the plan is replaced whole and the id is gone: taken out; the words are the last the item had', async () => {
    const t = await tab(every())
    const { p } = idsOf(t.scene)
    const e = await t.write(p, 'meu')
    await t.emit(t.scene.item({ ids: [p], text: 'Montar a estante' }))
    assert.deepEqual([t.left(), t.within(e, p), t.typing(e)], [[], true, true], 'a new text repaints the row around the editor')
    // As a reading brings it (the events were missed): every old id is gone, and a new item has the same words.
    t.scene.items = { ...t.scene.items, plan: [] }
    t.scene.outline('Outro marco\n  Montar a estante')
    assert.equal(t.scene.items.plan.some((x) => x.id === p), false)
    await t.emit({ id: ISSUE_ID, rev: t.scene.items.rev + 5, summary: t.scene.document().summary })
    assert.deepEqual([t.left(), t.typing(e), e.text], [[gone('Montar a estante')], true, 'meu'])
  })

  test('the daemon refuses the write before the event comes: left behind at once, and no more is sent; another refusal says why and stays', async () => {
    const t = await tab(every())
    const { y, d } = idsOf(t.scene)
    const e = await t.write(y, 'meu')
    t.state.refuse = 'no-item'
    e.options.onBlur(); await settle()
    assert.deepEqual([t.left(), t.typing(e), t.state.asked], [[gone('Comprar tinta')], true, [`${y}=meu`]])
    e.text = 'meu, mais'; e.options.onBlur(); await settle()
    await t.emit(out(t.scene, y))
    assert.deepEqual([t.left().length, t.state.asked.length], [1, 1])
    t.state.refuse = 'long-text'
    const f = await t.write(d, 'outro')
    f.options.onBlur(); await settle()
    assert.deepEqual([t.left().length, t.within(f, d)], [1, true])
  })

  test('a write already on its way when the item goes says nothing over the text', async () => {
    const t = await tab(every())
    const { y } = idsOf(t.scene)
    const e = await t.write(y, 'meu')
    t.state.refuse = 'no-item'
    let answer = (): void => {}
    t.state.wire = new Promise((r) => { answer = r })
    e.options.onBlur(); await settle()
    await t.emit(out(t.scene, y))
    answer(); await settle()
    assert.deepEqual([t.left().length, t.el.querySelector('.is-left')!.querySelector('.is-blk-note')!.hidden, t.state.asked.length], [1, true, 1])
  })

  test('out of sight it is left behind all the same, and the focus is nobody\'s', async () => {
    const t = await tab(every())
    const { q } = idsOf(t.scene)
    const e = await t.write(q, 'meu')
    page.activeElement = nowhere
    await t.show(false)
    await t.emit(out(t.scene, q))
    await t.show(true)
    assert.deepEqual([t.left(), t.shown(e), t.typing(e), e.focused], [[gone('Qual cor?')], true, false, 1])
  })

  test('a block\'s text and a field\'s text share the one box; each "Fechar" takes its own, and the box goes with the last', async () => {
    const t = await tab(every())
    const { q, y } = idsOf(t.scene)
    const e = await t.write(y, 'meu trecho')
    const resolve = t.row(q)!.querySelectorAll('[data-act]').find((b) => b.dataset.act === 'resolve')
    await t.press(resolve)
    const input = t.el.querySelectorAll('.is-fd').find((f) => f.dataset.fk === `a:${q}`)!.querySelector('.is-in')!
    input.value = 'minha resposta'
    page.activeElement = nowhere
    await t.emit(out(t.scene, y))
    await t.emit(out(t.scene, q))
    assert.equal(t.el.querySelectorAll('.is-left').length, 1, 'one box')
    assert.deepEqual(t.left().sort(), [gone('Comprar tinta'), gone('Qual cor?')].sort())
    const field = t.el.querySelector('.is-fl')!
    assert.equal(field.querySelector('textarea.is-in')!.value, 'minha resposta')
    await t.press(field.querySelector('.is-blk-shut')!)
    assert.deepEqual([t.el.querySelectorAll('.is-left').length, t.el.querySelectorAll('.is-fl').length, e.live], [1, 0, true], 'the block\'s text stays')
    await t.press(t.shut())
    assert.deepEqual([t.el.querySelectorAll('.is-left').length, e.live, t.state.asked.length], [0, false, 0])
  })
})

describe('what is being written when the row leaves the page and the item stays', () => {
  const has = (t: Awaited<ReturnType<typeof tab>>, e: FakeEditor, id: string, what: string): void => {
    assert.deepEqual([t.left(), t.shown(e), t.within(e, id), e.live, e.text, e.cursor], [[], true, true, true, 'meu', 3], what)
  }
  const fold = (t: Awaited<ReturnType<typeof tab>>, id: string): Promise<void> => t.press(t.row(id)!.querySelector('[data-fold]') ?? undefined)
  const head = (t: Awaited<ReturnType<typeof tab>>, sec: string): FNode => t.el.querySelectorAll('.is-sh').find((h) => h.dataset.sec === sec)!
  const marco = (s: Scene): string => s.items.plan[0]!.id

  test('she folds the milestone and opens it: the text comes back; folding holds through a change of the plan', async () => {
    const s = every()
    const t = await tab(s, { plan: { [marco(s)]: true } })
    const { p } = idsOf(s)
    const e = await t.write(p, 'meu')
    await fold(t, marco(s))
    assert.deepEqual([t.shown(e), t.left()], [false, []])
    await t.emit(s.item({ ids: [s.items.plan[2]!.id], state: 'doing' }))
    assert.equal(t.row(p) === undefined, true, 'what she folded stays folded')
    await fold(t, marco(s))
    has(t, e, p, 'back')
    e.options.onBlur(); await settle()
    assert.ok(t.state.asked.includes(`${p}=meu`), 'it is still the item\'s: it saves')
  })

  test('the milestone\'s own text goes and comes with its card, and a task that gets parts keeps its text', async () => {
    const s = every()
    const t = await tab(s, { plan: { [marco(s)]: true } })
    const e = await t.write(marco(s), 'meu')
    await fold(t, marco(s)); await fold(t, marco(s))
    has(t, e, marco(s), 'the card')
    const { p } = idsOf(s)
    const f = await t.write(p, 'meu')
    await t.emit(s.outline('parte um\nparte dois', p))
    has(t, f, p, 'a group now')
    assert.equal(t.typing(f), true)
  })

  test('the agent finishes the work and the plan would fold by itself: the row stays with the keyboard while she writes', async () => {
    const s = every()
    s.item({ ids: [s.items.plan[2]!.id], state: 'doing' })
    const t = await tab(s, { plan: {} })
    const { p } = idsOf(s)
    const e = await t.write(p, 'meu')
    for (const i of [1, 2]) {
      await t.emit(s.item({ ids: [s.items.plan[i]!.id], state: 'done' }))
      has(t, e, p, `done ${i}`)
      assert.equal(t.typing(e), true)
    }
  })

  test('the item moves in the plan: the text, the focus and the cursor go with it', async () => {
    const s = every()
    s.outline('Marco\n  Montar a prateleira\n  Pintar\nDepois\n  Limpar')
    const t = await tab(s, { plan: Object.fromEntries(s.items.plan.map((p) => [p.id, true])) })
    const { p } = idsOf(s)
    const e = await t.write(p, 'meu')
    const last = s.items.plan.at(-1)!.id
    await t.emit(s.item({ ids: [p], move: { after: last } }))
    assert.equal(s.items.plan.at(-1)!.id, p, 'it did move')
    has(t, e, p, 'moved')
    assert.equal(t.typing(e), true)
  })

  test('a long plan scrolled away keeps the row of what is being written', async () => {
    const live = globalThis as { ResizeObserver?: unknown; IntersectionObserver?: unknown }
    class Still { observe(): void {} unobserve(): void {} disconnect(): void {} }
    live.ResizeObserver ??= Still; live.IntersectionObserver ??= Still
    const s = new Scene(Array.from({ length: 200 }, (_, i) => `tarefa ${i + 1}`).join('\n'))
    const t = await tab(s)
    const first = s.items.plan[0]!.id
    const e = await t.write(first, 'meu')
    page.activeElement = nowhere
    t.el.scrollTop = 3000
    t.el.fire('scroll'); await settle()
    assert.ok(t.el.querySelectorAll('.pa-r').length < 200, 'a window')
    has(t, e, first, 'kept')
  })

  for (const sec of ['plan', 'yours'] as const) test(`the section ${sec} folded and opened brings the text back`, async () => {
    const t = await tab(every())
    const id = idsOf(t.scene)[sec === 'plan' ? 'p' : 'y']
    const e = await t.write(id, 'meu')
    await t.press(head(t, sec))
    assert.deepEqual([t.shown(e), t.left()], [false, []])
    await t.press(head(t, sec))
    has(t, e, id, 'back')
  })

  test('the workflow folded and opened, and its rows redone around the text', async () => {
    const t = await tab(every())
    const e = await t.write('r2', 'meu')
    await t.emit(out(t.scene, 'r1'))
    has(t, e, 'r2', 'another rule went')
    assert.deepEqual([t.typing(e), e.focused], [true, 1], 'never moved')
    const h = (): FNode => t.el.querySelectorAll('.is-fh').find((x) => x.dataset.wf === 'head')!
    await t.press(h())
    assert.deepEqual([t.shown(e), t.left()], [false, []])
    await t.press(h())
    has(t, e, 'r2', 'back')
  })

  test('the question is answered and the delivery decided by someone else: the row goes to its folded group, open on the text', async () => {
    const t = await tab(every())
    const { q, d } = idsOf(t.scene)
    const e = await t.write(q, 'meu')
    await t.emit(t.scene.resolve(q, 'azul'))
    has(t, e, q, 'answered')
    assert.equal(t.typing(e), true)
    const f = await t.write(d, 'meu')
    await t.emit(t.scene.deliver(d))
    has(t, f, d, 'delivered')
    await t.emit(t.scene.approve(d))
    has(t, f, d, 'approved')
    assert.equal(t.typing(f), true)
  })

  test('the row redoes its own parts (an act running, a field): the block stays in it and the editor is not touched', async () => {
    const t = await tab(every())
    const { y } = idsOf(t.scene)
    const e = await t.write(y, 'meu')
    ;(t.pane as unknown as { sections: { refresh(id: string): void } }).sections.refresh(y)
    await t.emit(t.scene.item({ ids: [y], done: true }, PERSON))
    has(t, e, y, 'refreshed')
    assert.deepEqual([t.typing(e), e.focused], [true, 1])
  })
})

// ---- the text somebody else changes while she writes it --------------------------------------------------------------------

const KAI = { id: 'a2', name: 'Kai' }
const lineOf = (t: Awaited<ReturnType<typeof tab>>): FNode | null => t.el.querySelector('.is-taken')
const lined = (t: Awaited<ReturnType<typeof tab>>): boolean => lineOf(t) !== null
const words = (t: Awaited<ReturnType<typeof tab>>): string => lineOf(t)?.querySelector('.is-tl')?.textContent ?? ''
const choice = (t: Awaited<ReturnType<typeof tab>>, kind: 'keep' | 'take' | 'see'): FNode | undefined => lineOf(t)?.querySelectorAll('button').find((b) => b.dataset.tk === kind)

describe('a block somebody else changes while she writes it', () => {
  /** The plan's task with a block "um", her editor open on it with "um, meu" typed (the timer of the saving by itself running). */
  async function writing(c: Pick<import('node:test').TestContext, 'mock'>) {
    c.mock.timers.enable({ apis: ['setTimeout'] })
    const s = every()
    const { p } = idsOf(s)
    s.act((d, st) => applyBlock(d, { item: p, on: true, text: 'um' }, st))
    const t = await tab(s)
    t.state.blocks[p] = 'um'
    const e = await t.write(p, 'um, meu')
    assert.equal(e.options.text, 'um', 'the editor starts from the block')
    return { t, e, p }
  }
  /** Kai writes the block: the activity says so, the event comes. */
  async function kaiWrites(t: Awaited<ReturnType<typeof tab>>, p: string, text: string): Promise<void> {
    t.state.blocks[p] = text
    t.state.activity = [{ at: '', by: KAI.id, byName: KAI.name, act: 'block', item: p, text: `trocou o bloco de ${p}`, n: 2 }]
    await t.emit(t.scene.act((d, st) => applyBlock(d, { item: p, on: true, text }, st), KAI))
  }

  test('the saving by itself stops, at rest, on blur, on close and out of sight; the line says who; the focus and the cursor stay; the tab has a draft', async (c) => {
    const { t, e, p } = await writing(c)
    await kaiWrites(t, p, 'do Kai')
    assert.equal(words(t), 'Kai mudou o trecho enquanto você escrevia.')
    assert.deepEqual([t.typing(e), e.cursor, e.text, t.pane.hasDraft()], [true, 3, 'um, meu', true])
    ;(c.mock.timers as unknown as { tick(ms: number): void }).tick(TYPING_MS * 3); await settle()
    e.text = 'um, meu, mais'; e.options.onChange()
    ;(c.mock.timers as unknown as { tick(ms: number): void }).tick(TYPING_MS * 3); await settle()
    e.options.onBlur(); await settle()
    t.pane.toggleBlock(p); await settle()
    await t.show(false); await t.show(true)
    assert.deepEqual(t.state.asked, [], 'nothing went over Kai\'s text')
    assert.deepEqual([e.live, words(t), t.pane.hasDraft()], [true, 'Kai mudou o trecho enquanto você escrevia.', true])
    // "Ver o texto novo" shows it, read-only; pressed again it hides.
    await t.press(choice(t, 'see'))
    assert.deepEqual([choice(t, 'see')!.textContent, lineOf(t)!.querySelector('.is-taken-new')!.textContent, lineOf(t)!.querySelector('.is-taken-new')!.hidden], ['Esconder o texto novo', 'do Kai', false])
    await t.press(choice(t, 'see'))
    assert.deepEqual([choice(t, 'see')!.textContent, lineOf(t)!.querySelector('.is-taken-new')!.hidden], ['Ver o texto novo', true])
  })

  test('"Salvar a minha" saves her text now; the line goes and the saving by itself comes back', async (c) => {
    const { t, e, p } = await writing(c)
    await kaiWrites(t, p, 'do Kai')
    await t.press(choice(t, 'keep'))
    assert.deepEqual([t.state.asked, !lined(t), t.typing(e), t.pane.hasDraft()], [[`${p}=um, meu`], true, true, false])
    e.text = 'um, meu, de novo'; e.options.onChange()
    ;(c.mock.timers as unknown as { tick(ms: number): void }).tick(TYPING_MS * 3); await settle()
    assert.deepEqual(t.state.asked, [`${p}=um, meu`, `${p}=um, meu, de novo`])
  })

  test('"Ficar com a nova" puts the new text in the editor and sends nothing; the saving by itself goes on from it', async (c) => {
    const { t, e, p } = await writing(c)
    await kaiWrites(t, p, 'do Kai')
    await t.press(choice(t, 'take'))
    const f = t.state.editors.at(-1)!
    assert.deepEqual([f === e, t.state.editors.length, e.live, f.text, t.typing(f), !lined(t), t.state.asked, t.pane.hasDraft()], [true, 1, true, 'do Kai', true, true, [], false])
    ;(c.mock.timers as unknown as { tick(ms: number): void }).tick(TYPING_MS * 3); f.options.onBlur(); await settle()
    assert.deepEqual(t.state.asked, [], 'the new text is the issue\'s: nothing to save')
    f.text = 'do Kai, e meu'; f.options.onChange()
    ;(c.mock.timers as unknown as { tick(ms: number): void }).tick(TYPING_MS * 3); await settle()
    assert.deepEqual(t.state.asked, [`${p}=do Kai, e meu`])
  })

  test('her own save coming back is not somebody else\'s; nor a text equal to hers or to her base', async (c) => {
    const { t, e, p } = await writing(c)
    t.state.real = true
    e.options.onBlur(); await settle()
    assert.deepEqual(t.state.asked, [`${p}=um, meu`])
    await t.emit(t.state.echo!)
    assert.equal(lined(t), false)
    // The echo before the answer: the item's stamp is not known yet, the text read is hers.
    let answer = (): void => {}
    t.state.wire = new Promise((r) => { answer = r })
    e.text = 'um, meu, dois'; e.options.onBlur(); await settle()
    await t.emit(t.state.echo!)
    answer(); await settle()
    assert.equal(lined(t), false)
    t.state.wire = undefined
    t.state.real = false
    // Somebody writes what she has, or her base: nothing to tell.
    await kaiWrites(t, p, 'um, meu, dois')
    e.text = 'um, meu, dois, três'
    await kaiWrites(t, p, 'um, meu, dois')
    assert.deepEqual([lined(t), t.pane.hasDraft()], [false, false])
  })

  test('the item taken out while paused: the text is left behind as before, and the line goes', async (c) => {
    const { t, e, p } = await writing(c)
    await kaiWrites(t, p, 'do Kai')
    await t.emit(out(t.scene, p))
    assert.deepEqual([t.left(), lined(t), e.live, t.state.asked], [[gone('Montar a prateleira')], false, true, []])
  })
})

describe('the description somebody else changes while she writes it', () => {
  async function writing(c: Pick<import('node:test').TestContext, 'mock'>) {
    c.mock.timers.enable({ apis: ['setTimeout'] })
    const s = every()
    s.description = 'um'
    const t = await tab(s)
    await t.press(t.el.querySelector('.is-dsc') ?? undefined)
    t.state.press!(); await settle()
    const e = t.state.editors.at(-1)!
    assert.equal(e.options.text, 'um')
    e.text = 'um, meu'; e.cursor = 3; e.options.onChange()
    return { t, e }
  }
  async function kaiWrites(t: Awaited<ReturnType<typeof tab>>, text: string): Promise<void> {
    t.state.activity = [{ at: '', by: KAI.id, byName: KAI.name, act: 'describe', text: 'mudou a descrição', n: 2 }]
    const ev = t.scene.set({ description: 'mudou a descrição' }, KAI)
    t.scene.description = text
    await t.emit({ ...ev, description: true })
  }
  const tick = (c: unknown): void => { (c as { mock: { timers: { tick(ms: number): void } } }).mock.timers.tick(TYPING_MS * 3) }

  test('the saving by itself stops, at rest, on blur and out of sight; the line says who; the focus stays; the tab has a draft', async (c) => {
    const { t, e } = await writing(c)
    await kaiWrites(t, 'do Kai')
    assert.equal(words(t), 'Kai mudou a descrição enquanto você escrevia.')
    assert.deepEqual([t.typing(e), e.cursor, t.pane.hasDraft()], [true, 3, true])
    tick(c); await settle()
    e.options.onBlur(); await settle()
    await t.show(false); await t.show(true)
    assert.deepEqual([t.state.asked, e.live, t.pane.snapshot().descriptionEditing], [[], true, true])
    // The person herself, in another tab.
    t.state.activity = [{ at: '', by: PERSON.id, byName: PERSON.name, act: 'describe', text: 'mudou a descrição', n: 3 }]
    const ev = t.scene.set({ description: 'mudou a descrição' }, PERSON)
    t.scene.description = 'da outra guia'
    await t.emit({ ...ev, description: true })
    assert.equal(words(t), 'Você mudou a descrição noutra guia.')
    assert.deepEqual(t.state.asked, [])
  })

  test('"Salvar a minha" saves her text now, and the saving by itself comes back', async (c) => {
    const { t, e } = await writing(c)
    await kaiWrites(t, 'do Kai')
    await t.press(choice(t, 'keep'))
    assert.deepEqual([t.state.asked, lined(t), t.typing(e), t.pane.hasDraft()], [['descrição=um, meu'], false, true, false])
    await t.emit(t.state.echo!)
    assert.equal(lined(t), false, 'her save coming back')
    e.text = 'um, meu, mais'; e.options.onChange(); tick(c); await settle()
    assert.deepEqual(t.state.asked, ['descrição=um, meu', 'descrição=um, meu, mais'])
  })

  test('"Ficar com a nova" puts the new text in the editor and sends nothing', async (c) => {
    const { t, e } = await writing(c)
    await kaiWrites(t, 'do Kai')
    await t.press(choice(t, 'take'))
    const f = t.state.editors.at(-1)!
    assert.deepEqual([f === e, t.state.editors.length, e.live, f.text, t.typing(f), lined(t), t.pane.hasDraft()], [true, 1, true, 'do Kai', true, false, false])
    tick(c); f.options.onBlur(); await settle()
    assert.deepEqual(t.state.asked, [])
  })

  test('her own save coming back, kept its own way by the daemon, shows nothing; before or after its answer', async (c) => {
    const { t, e } = await writing(c)
    tick(c); await settle()
    assert.deepEqual(t.state.asked, ['descrição=um, meu'])
    await t.emit(t.state.echo!)
    assert.equal(t.scene.description, 'um, meu\n', 'the issue has it its own way')
    assert.equal(lined(t), false)
    let answer = (): void => {}
    t.state.wire = new Promise((r) => { answer = r })
    e.text = 'um, meu, dois'; e.options.onBlur(); await settle()
    await t.emit(t.state.echo!)
    assert.equal(lined(t), false, 'her save on its way is waited for')
    answer(); await settle()
    assert.deepEqual([lined(t), t.pane.hasDraft(), t.state.asked.length], [false, false, 2])
    // Then an act on something else: the description is the same.
    await t.emit(t.scene.ask('Outra?'))
    assert.equal(lined(t), false)
  })
})

describe('a block new to its item, asked for in the channel', () => {
  // The issue tied to #c1; the channel's panel beside it in sight, or not.
  const tied = (): Scene => { const s = every(); s.issue = { ...s.issue, channel: 'c1' }; return s }
  const put = (s: Scene, id: string): IssueEvent => s.act((d, st) => applyBlock(d, { item: id, on: true, text: 'a comparação' }, st))
  const blockOf = (t: Awaited<ReturnType<typeof tab>>, id: string): FNode | undefined => t.el.querySelectorAll('.is-blk').find((b) => b.dataset.block === id)

  test('the channel beside: it opens by itself under its row, and the row comes into view the least it can', async () => {
    const s = tied()
    const t = await tab(s, { beside: () => true })
    const { d } = idsOf(s)
    await t.emit(put(s, d))
    assert.deepEqual(t.pane.snapshot().blocks.open, [d])
    const b = blockOf(t, d)!
    assert.ok(t.row(d)!.contains(b), 'under its row')
    assert.deepEqual(b.scrolled, [{ block: 'nearest' }])
  })

  test('out of the channel: the channel not in sight, or an issue tied to none; it stays shut with its sign', async () => {
    const s = tied()
    const away = await tab(s, { beside: () => false })
    await away.emit(put(s, idsOf(s).d))
    assert.deepEqual(away.pane.snapshot().blocks.open, [])
    assert.ok(away.row(idsOf(s).d)!.querySelector('.is-bs'), 'the sign says it has one')
    const loose = every()
    const t = await tab(loose, { beside: () => true })
    await t.emit(put(loose, idsOf(loose).d))
    assert.deepEqual(t.pane.snapshot().blocks.open, [])
  })

  test('a block that was there and changed is not opened; one open is read again, as before', async () => {
    const s = tied()
    const { d, y } = idsOf(s)
    const t = await tab(s, { beside: () => false })
    await t.emit(put(s, d))
    await t.emit(put(s, y))
    const on = await tab(s, { beside: () => true })
    await on.emit(s.act((dd, st) => applyBlock(dd, { item: d, on: true, text: 'outra' }, st)))
    assert.deepEqual(on.pane.snapshot().blocks.open, [])
  })

  test('she is writing (another block, or in a field of the issue): it opens, and the page does not move', async () => {
    const s = tied()
    const { d, y } = idsOf(s)
    const t = await tab(s, { beside: () => true })
    await t.write(y, 'meu')
    await t.emit(put(s, d))
    assert.deepEqual(t.pane.snapshot().blocks.open.sort(), [d, y].sort())
    assert.deepEqual(blockOf(t, d)!.scrolled, [], 'writing: no scroll')

    const s2 = tied()
    const { q } = idsOf(s2)
    const f = await tab(s2, { beside: () => true })
    const field = new FNode('input')
    Object.defineProperty(field, 'tagName', { value: 'INPUT' })
    f.el.append(field)
    field.focus()
    await f.emit(put(s2, q))
    assert.deepEqual(f.pane.snapshot().blocks.open, [q])
    assert.deepEqual(blockOf(f, q)!.scrolled, [], 'in a field: no scroll')
  })
})

// ---- where the open block is in its row ------------------------------------------------------------------------------------

describe('the open block in a row that waits for her', () => {
  /** The parts of a row, in DOM order (which is the reading and the keyboard order). */
  const parts = (row: FNode): string[] => row.children.map((c) => (c.dataset.block !== undefined ? 'BLOCK' : c.dataset.own ?? c.className.split(' ')[0]!))
  const sign = (row: FNode): FNode | undefined => row.querySelectorAll('.is-bs')[0]
  const act = (row: FNode): FNode | undefined => row.children.find((c) => c.dataset.own === 'acts')

  async function waiting(kind: 'q' | 'd') {
    const s = every()
    const id = idsOf(s)[kind]
    if (kind === 'd') s.deliver(id)
    s.act((d, st) => applyBlock(d, { item: id, on: true, text: 'um' }, st))
    const t = await tab(s)
    return { t, s, id, row: (): FNode => t.row(id)! }
  }
  const placed = (row: FNode, what: string): void => {
    const p = parts(row)
    const at = p.indexOf('BLOCK')
    const after = p.findIndex((x) => x === 'acts' || x === 'field' || x === 'strip')
    assert.deepEqual([at >= 0, at === after - 1, p.indexOf('is-ti') < at], [true, true, true], `${what}: ${p.join(' ')}`)
  }

  for (const [name, kind] of [['a question', 'q'], ['a delivery', 'd']] as const) {
    test(`${name}: after the texts and before what acts, opened by click, repainted, reopened and with the form open`, async () => {
      const { t, s, id, row } = await waiting(kind)
      await t.press(sign(row()))
      placed(row(), 'opened')
      assert.equal(parts(row()).includes('acts'), true)
      await t.emit(s.act((d, st) => applyBlock(d, { item: id, on: true, text: 'dois' }, st)))
      placed(row(), 'repainted')
      await t.press(sign(row()))
      assert.equal(parts(row()).includes('BLOCK'), false)
      await t.press(sign(row()))
      placed(row(), 'reopened')
      // The form of "Resolver" and of "Devolver".
      await t.press(row().children.find((c) => c.dataset.own === 'acts' && (c.dataset.act === 'resolve' || c.dataset.act === 'return')))
      assert.equal(parts(row()).includes('field'), true)
      placed(row(), 'the form open')
      await t.press(row().querySelectorAll('button').find((b) => b.dataset.fa === 'cancel'))
      assert.equal(act(row()) !== undefined, true)
      placed(row(), 'the form closed')
    })
  }

  test('opened before the row is drawn', async () => {
    const { t, row } = await waiting('q')
    await t.press(sign(row()))
    const head = t.el.querySelectorAll('.is-sh').find((h) => h.dataset.sec === 'needs')!
    await t.press(head); await t.press(head)
    placed(row(), 'drawn again')
  })

  test('returned with a note, a passlist and what it serves: title, block, the note, the two together; repainted and coming from waiting', async () => {
    const s = new Scene()
    s.description = '## Visão\n\nA frase.\n\n- v1: um'
    s.act((d, st) => addDeliverables(d, [{ text: 'A foto', why: 'v1 | porque sim' }], st))
    const id = s.items.deliverables[0]!.id
    s.deliver(id)
    s.act((d, st) => applyBlock(d, { item: id, on: true, text: 'um' }, st))
    const t = await tab(s)
    await t.press(sign(t.row(id)!))
    const order = ['is-ti', 'BLOCK', 'is-p', 'is-db', 'strip']
    await t.emit(s.returnIt(id, 'falta'))
    assert.deepEqual(parts(t.row(id)!), order, 'from waiting')
    assert.deepEqual(parts(t.row(id)!.querySelector('.is-db')!), ['is-dp', 'is-dv'])
    assert.deepEqual(parts(t.row(id)!.querySelector('.is-dv')!).slice(-2), ['is-sv', 'is-sv-w'])
    // A topic of the vision reworded: the serves line changes, so the row is filled again with the block already in its place.
    const before = t.row(id)!.querySelector('.is-sv')
    const ev = s.set({ description: 'mudou a visão' }, PERSON)
    s.description = '## Visão\n\nA frase.\n\n- v1: outro'
    await t.emit({ ...ev, description: true })
    assert.equal(t.row(id)!.querySelector('.is-sv') === before, false, 'filled again')
    assert.deepEqual(parts(t.row(id)!), order, 'repainted')
  })

  test('a delivery that starts to wait while its block is written takes it before the acts, with the focus; returned, right after the title', async () => {
    const s = every()
    const { d } = idsOf(s)
    const t = await tab(s)
    const e = await t.write(d, 'meu')
    await t.emit(s.deliver(d))
    placed(t.row(d)!, 'delivered')
    assert.equal(t.typing(e), true)
    await t.emit(s.returnIt(d, 'falta'))
    for (const what of ['returned', 'repainted']) {
      const p = parts(t.row(d)!)
      assert.equal(p.indexOf('BLOCK'), p.indexOf('is-ti') + 1, `${what}: ${p.join(' ')}`)
      assert.equal(p.includes('is-p'), true)
      await t.emit(s.item({ add: { section: 'yours', text: what } }, PERSON))
    }
    assert.equal(t.typing(e), true)
  })
})
