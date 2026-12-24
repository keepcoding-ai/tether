// What the person sees stays where it is: the issue's tab with 55 deliveries, over the fake DOM plus a page of its own (a height per
// row, a scroll that clamps, a focus that scrolls as Chromium's does, and no scroll anchoring of the browser: what is proven is ours).
// Both orders of an act are forced: the daemon's event before its answer, and after it. The real layout is app.issues-long.test.ts.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { Scene } from './issues-screen-fixture.ts'
import { doc, FNode, setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import type { IssueEvent } from '../../extensions/issues/schema.ts'

// ---- the page ---------------------------------------------------------------------------------
const PAGE = 600
const HEAD = 30
const body = new FNode('body')
Object.assign(doc, { body })
/** A line of text: a test makes it a fraction of a pixel taller, as the real ones are. */
let LINE = 20
const rowHeight = (e: FNode): number => 60 + LINE * Math.ceil(e.textContent.length / 60)
/** Where each element is in its page and how tall it is, laid out once per write. */
let place = new WeakMap<FNode, { y: number; h: number }>()
const lay = (e: FNode, y: number): number => {
  let h = 0
  if (!e.isText && !e.hidden) {
    if (e.matches('.is-it')) h = rowHeight(e)
    else if (e.matches('.is-shd') || e.matches('.is-fl')) h = HEAD
    else for (const c of e.nodes) h += lay(c, y + h)
  }
  place.set(e, { y, h })
  return h
}
const pageOf = (e: FNode): FNode | undefined => { for (let x: FNode | undefined = e; x; x = x.parent) if (x.matches('.is-pane')) return x; return undefined }
/** Its place, or (inside a row) the row's. */
const placeOf = (e: FNode): { y: number; h: number } => {
  const page = pageOf(e)!
  if (!place.has(page)) lay(page, 0)
  for (let x: FNode | undefined = e; x; x = x.parent) {
    const p = place.get(x)
    // A field is at the foot of its row: it goes down when the row's words grow.
    if (p) return x !== e && e.tag === 'textarea' ? { y: p.y + p.h - LINE, h: LINE } : p
  }
  return { y: 0, h: 0 }
}
const heightOf = (e: FNode): number => placeOf(e).h
const yIn = (e: FNode): number => placeOf(e).y
/** A write since the last layout; each reading that finds one makes the page lay out again. */
let dirty = false
let layouts = 0
let reads = 0
const top = new WeakMap<FNode, number>()
const proto = FNode.prototype as unknown as Record<string, unknown>
const read = (): void => { reads++; if (dirty) { dirty = false; layouts++; place = new WeakMap() } }
const scrollOf = (page: FNode): number => Math.max(0, Math.min(top.get(page) ?? 0, heightOf(page) - PAGE))
proto.getBoundingClientRect = function (this: FNode) {
  read()
  const page = pageOf(this)
  if (!page) return { left: 0, top: 0, bottom: 0, height: 0 }
  if (page === this) return { left: 0, top: 0, bottom: PAGE, height: PAGE }
  const y = yIn(this) - scrollOf(page), height = heightOf(this)
  return { left: 0, top: y, bottom: y + height, height }
}
Object.defineProperty(FNode.prototype, 'tagName', { configurable: true, get(this: FNode) { return this.tag.toUpperCase() } })
Object.defineProperty(FNode.prototype, 'scrollTop', {
  configurable: true,
  get(this: FNode) { read(); return this.matches('.is-pane') ? scrollOf(this) : 0 },
  // Chromium's: a scroll that is written lands on a whole pixel.
  set(this: FNode, v: number) { top.set(this, Math.round(v)); top.set(this, scrollOf(this)) },
})
for (const name of ['insertBefore', 'remove'] as const) {
  const own = proto[name] as (...a: unknown[]) => unknown
  proto[name] = function (this: FNode, ...a: unknown[]) { dirty = true; place = new WeakMap(); return own.apply(this, a) }
}
const into = (e: FNode, block: string): void => {
  const page = pageOf(e)
  if (!page) return
  const y = yIn(e) - scrollOf(page), h = heightOf(e)
  if (block === 'center') { top.set(page, scrollOf(page) + y + h / 2 - PAGE / 2); top.set(page, scrollOf(page)) }
  else if (y < 0) top.set(page, scrollOf(page) + y)
  else if (y + h > PAGE) top.set(page, scrollOf(page) + y + h - PAGE)
}
proto.scrollIntoView = function (this: FNode, o: { block: string }) { this.scrolled.push(o); into(this, o.block) }
/** Chromium's: an element out of the page is brought to its middle, unless `preventScroll`. */
proto.focus = function (this: FNode, o?: { preventScroll?: boolean }) {
  doc.activeElement = this
  const page = pageOf(this)
  if (!page || page === this || o?.preventScroll) return
  const y = yIn(this) - scrollOf(page)
  if (y + heightOf(this) <= 0 || y >= PAGE) into(this, 'center')
}
const outside = new FNode('textarea')
Object.defineProperty(FNode.prototype, 'isConnected', { configurable: true, get(this: FNode) { return this === outside || pageOf(this) !== undefined } })

// ---- the scene --------------------------------------------------------------------------------
const N = 55
interface Long { scene: Scene; ids: string[]; q: string[]; yours: string[] }
function long(): Long {
  const scene = new Scene('')
  scene.ask('Qual planta?')
  scene.ask('Quantos andares?')
  scene.ask('Tem garagem?')
  for (let i = 1; i <= N; i++) scene.deliverables({ text: `Entrega ${i}`, description: `a parte do app que cuida do ponto ${i}` })
  const ids = scene.items.deliverables.map((d) => d.id)
  for (const id of ids) scene.deliver(id)
  for (const t of ['um', 'dois', 'tres']) scene.item({ add: { section: 'yours', text: t } })
  return { scene, ids, q: scene.items.questions.map((x) => x.id), yours: scene.items.yours.map((y) => y.id) }
}

type Order = 'event first' | 'answer first'
/** The daemon does the act; its event comes before the answer, or only when `late` is called. */
function acts(r: ActsRig, l: Long, order: Order): { late(): void; hold(): () => void } {
  const waiting: IssueEvent[] = []
  let gate: Promise<void> | undefined
  r.daemon.handler = (name, a) => {
    const item = (a as { item?: string; items?: string[]; ids?: string[] }).item ?? (a as { items?: string[] }).items?.[0] ?? (a as { ids?: string[] }).ids?.[0] ?? ''
    const e = name === 'approve' ? l.scene.approve(item) : name === 'return' ? l.scene.returnIt(item, 'falta a foto') : name === 'resolve' ? l.scene.resolve(item, 'a nova') : l.scene.item({ ids: [item], done: true })
    if (order === 'event first') r.daemon.emit(e)
    else waiting.push(e)
    const g = gate
    return g ? g.then(() => ({ acted: true })) : { acted: true }
  }
  return {
    late: () => { for (const e of waiting.splice(0)) r.daemon.emit(e) },
    hold: () => { let open = (): void => {}; gate = new Promise((ok) => { open = ok }); return () => { gate = undefined; open() } },
  }
}
const act = (row: FNode, name: string): FNode => { const b = row.querySelectorAll('[data-act]').find((x) => x.dataset.act === name); assert.ok(b, `${name} in ${row.dataset.id}`); return b }
const y = (r: ActsRig, id: string): number => r.row(id).getBoundingClientRect().top
const scrollTo = (r: ActsRig, id: string, at: number): void => { const p = r.el as unknown as { scrollTop: number }; p.scrollTop += y(r, id) - at }
const focused = (): string | undefined => (doc.activeElement.closest('[data-id]') as FNode | null)?.dataset.id
/** The person clicks (or presses) a button of a row: the keyboard goes to it, and falls to the body as it is disabled. */
async function press(r: ActsRig, id: string, name: string): Promise<void> {
  const b = act(r.row(id), name)
  b.focus({ preventScroll: true } as never)
  b.fire('click')
  if (doc.activeElement === b) doc.activeElement = body
  await tick()
}
async function open(l: Long): Promise<ActsRig> {
  doc.activeElement = body
  const r = await setupActs(l.scene)
  return r
}
const rewrite = (l: Long, id: string, text: string): IssueEvent => l.scene.item({ ids: [id], description: text })
const LONG = 'uma descrição reescrita pelo agente, bem mais comprida do que a de antes, que ocupa várias linhas da página e empurra o que vem depois. '.repeat(2)

// ---- what is proven ---------------------------------------------------------------------------
for (const order of ['event first', 'answer first'] as const) {
  describe(`an act in the middle of 55 deliveries, ${order}`, () => {
    test('approved: what is above stays, the next takes its place and the keyboard', async () => {
      const l = long(), r = await open(l), d = acts(r, l, order)
      scrollTo(r, l.ids[29]!, 250)
      const above = y(r, l.ids[28]!), place = y(r, l.ids[29]!)
      await press(r, l.ids[29]!, 'approve')
      assert.equal(focused(), l.ids[30], 'the next one that waits')
      assert.equal(y(r, l.ids[28]!), above, 'the row above did not move with the answer')
      d.late()
      assert.equal(y(r, l.ids[28]!), above, 'nor with the event')
      assert.equal(y(r, l.ids[30]!), place, 'the next one is where the approved one was')
      assert.equal(focused(), l.ids[30])
      assert.equal(r.rows().some((e) => e.dataset.id === l.ids[29]), false, 'the approved one is in its folded group')
    })

    test('returned: the same', async () => {
      const l = long(), r = await open(l), d = acts(r, l, order)
      scrollTo(r, l.ids[29]!, 250)
      await press(r, l.ids[29]!, 'return')
      const above = y(r, l.ids[28]!), place = y(r, l.ids[29]!)
      r.push(l.ids[29]!, 'falta a foto')
      r.press(r.input(l.ids[29]!), 'Enter')
      await tick()
      d.late()
      assert.equal(focused(), l.ids[30])
      assert.equal(y(r, l.ids[28]!), above)
      assert.equal(y(r, l.ids[30]!), place)
    })

    test('a question resolved: the next question, and from the last one the delivery that follows', async () => {
      const l = long(), r = await open(l), d = acts(r, l, order)
      for (const [from, to] of [[l.q[1]!, l.q[2]!], [l.q[2]!, l.ids[0]!]] as const) {
        await press(r, from, 'resolve')
        r.press(r.input(from), 'Enter')
        await tick()
        d.late()
        assert.equal(focused(), to)
      }
    })

    test('the last one: the one before it takes the keyboard', async () => {
      const l = long(), r = await open(l), d = acts(r, l, order)
      scrollTo(r, l.ids[N - 1]!, 250)
      await press(r, l.ids[N - 1]!, 'approve')
      d.late()
      assert.equal(focused(), l.ids[N - 2])
    })

    test('several in a row, the second before the first is answered', async () => {
      const l = long(), r = await open(l), d = acts(r, l, order)
      scrollTo(r, l.ids[29]!, 100)
      const above = y(r, l.ids[28]!)
      const go = d.hold()
      await press(r, l.ids[29]!, 'approve')
      await press(r, l.ids[30]!, 'approve')
      go()
      await tick()
      d.late()
      assert.equal(focused(), l.ids[31])
      await press(r, l.ids[31]!, 'approve')
      d.late()
      assert.equal(focused(), l.ids[32])
      assert.equal(y(r, l.ids[28]!), above)
    })

    test('the keyboard taken elsewhere while the request ran is not pulled back', async () => {
      const l = long(), r = await open(l), d = acts(r, l, order)
      scrollTo(r, l.ids[29]!, 250)
      for (const [id, take] of [[l.ids[29]!, outside], [l.ids[31]!, r.row(l.ids[33]!)]] as const) {
        const go = d.hold()
        await press(r, id, 'approve')
        take.focus({ preventScroll: true } as never)
        go()
        await tick()
        d.late()
        assert.ok(doc.activeElement === take, `the keyboard is still where she took it (now ${focused() ?? 'nowhere'})`)
      }
    })

    test('a task marked: nothing moves and the keyboard stays on it', async () => {
      const l = long(), r = await open(l), d = acts(r, l, order)
      scrollTo(r, l.yours[1]!, 250)
      const at = y(r, l.yours[1]!)
      await press(r, l.yours[1]!, 'mark')
      d.late()
      assert.equal(focused(), l.yours[1])
      assert.equal(y(r, l.yours[1]!), at)
    })
  })
}

describe('an agent changes the issue', () => {
  for (const held of [false, true]) {
    test(`rows above, below and the neighbour, ${held ? 'the keyboard in the list' : 'the person only reads'}: what is in view stays`, async () => {
      const l = long(), r = await open(l)
      scrollTo(r, l.ids[29]!, 250)
      if (held) r.row(l.ids[29]!).focus({ preventScroll: true } as never)
      const at = y(r, l.ids[29]!)
      for (const i of [0, 3, 8, 45, 30]) {
        r.daemon.emit(rewrite(l, l.ids[i]!, LONG))
        assert.equal(y(r, l.ids[29]!), at, `delivery ${i + 1} rewritten`)
      }
      r.daemon.emit(l.scene.approve(...l.ids.slice(3, 9)))
      assert.equal(y(r, l.ids[29]!), at, 'six above left the list')
      r.daemon.emit(l.scene.ask('Uma pergunta nova?'))
      assert.equal(y(r, l.ids[29]!), at, 'a question came in above')
      r.daemon.emit(l.scene.set({ title: 'Outro nome' }))
      assert.equal(y(r, l.ids[29]!), at)
      assert.equal(focused(), held ? l.ids[29] : undefined)
    })
  }

  test('the row with the keyboard leaves: its neighbour that waits takes it, and a page read elsewhere does not move', async () => {
    const l = long(), r = await open(l)
    r.row(l.ids[10]!).focus({ preventScroll: true } as never)
    scrollTo(r, l.ids[40]!, 250)
    const at = y(r, l.ids[40]!)
    r.daemon.emit(l.scene.approve(l.ids[10]!))
    assert.equal(focused(), l.ids[11])
    assert.equal(y(r, l.ids[40]!), at)
  })

  test('many rewritten above, each by a fraction of a pixel the scroll cannot take: what is left over does not add up', async (t) => {
    LINE = 20.1
    t.after(() => { LINE = 20 })
    const l = long(), r = await open(l)
    scrollTo(r, l.ids[29]!, 250)
    const at = y(r, l.ids[29]!)
    for (const id of l.ids.slice(0, 9)) {
      r.daemon.emit(rewrite(l, id, LONG))
      const moved = y(r, l.ids[29]!) - at
      assert.ok(Math.abs(moved) <= 0.51, `moved ${moved.toFixed(2)} px with ${id}`)
    }
    // She scrolls: where the row is now is where it stays, nothing of before is paid.
    scrollTo(r, l.ids[29]!, 180)
    const then = y(r, l.ids[29]!)
    r.daemon.emit(l.scene.set({ title: 'Outro nome' }))
    assert.equal(y(r, l.ids[29]!), then)
  })

  describe('the row with the keyboard is the one that stays', () => {
    const at = async (): Promise<{ l: Long; r: ActsRig; id: string; above: string }> => {
      const l = long(), r = await open(l)
      scrollTo(r, l.ids[29]!, 250)
      return { l, r, id: l.ids[29]!, above: l.ids[28]! }
    }

    test('the one right above grows, then its own text, then one above leaves by somebody else', async () => {
      const { l, r, id, above } = await at()
      r.row(id).focus({ preventScroll: true } as never)
      const was = y(r, id)
      r.daemon.emit(rewrite(l, above, LONG))
      assert.equal(y(r, id), was, 'the one above grew')
      r.daemon.emit(rewrite(l, id, LONG))
      assert.equal(y(r, id), was, 'its own text')
      r.daemon.emit(l.scene.approve(above))
      assert.equal(y(r, id), was, 'the one above left')
      assert.equal(focused(), id)
    })

    test('a field open under the row: the field stays, also when the row grows above it', async () => {
      const { l, r, id, above } = await at()
      await press(r, id, 'return')
      const field = r.input(id)
      assert.ok(doc.activeElement === field)
      const was = field.getBoundingClientRect().top
      for (const x of [above, id]) {
        r.daemon.emit(rewrite(l, x, LONG))
        assert.equal(field.getBoundingClientRect().top, was, x)
      }
      assert.ok(doc.activeElement === field)
    })

    test('out of sight it holds nothing, and the page does not go to it', async () => {
      const { l, r, id, above } = await at()
      r.row(l.ids[2]!).focus({ preventScroll: true } as never)
      const was = y(r, id)
      r.daemon.emit(rewrite(l, l.ids[1]!, LONG))
      r.daemon.emit(rewrite(l, l.ids[2]!, LONG))
      assert.equal(y(r, id), was)
      assert.equal(focused(), l.ids[2])
      const first = l.ids.find((x) => y(r, x) + heightOf(r.row(x)) > 0)!, top = y(r, first)
      r.daemon.emit(rewrite(l, above, LONG))
      assert.equal(y(r, first), top, 'the first in sight')
    })

    test('no keyboard in the page: the first row in sight that did not change, as ever', async () => {
      const { l, r, id, above } = await at()
      const first = l.ids.find((x) => y(r, x) + heightOf(r.row(x)) > 0)!, top = y(r, first), was = y(r, id)
      r.daemon.emit(rewrite(l, above, LONG))
      assert.equal(y(r, first), top)
      assert.ok(y(r, id) > was, 'what is below the one that grew goes down')
    })
  })

  test('at the top of the page there is nothing to hold: what comes in is seen', async () => {
    const l = long(), r = await open(l)
    r.daemon.emit(rewrite(l, l.ids[0]!, LONG))
    assert.equal((r.el as unknown as { scrollTop: number }).scrollTop, 0)
  })
})

describe('what it costs', () => {
  test('an event is at most one layout before and one after; a hidden tab reads nothing', async () => {
    const l = long(), r = await open(l)
    scrollTo(r, l.ids[29]!, 250)
    dirty = true
    layouts = 0
    r.daemon.emit(l.scene.approve(l.ids[3]!, l.ids[4]!))
    r.row(l.ids[29]!).getBoundingClientRect()
    assert.ok(layouts <= 2, `${layouts} layouts`)
    r.show(false)
    reads = 0
    r.daemon.emit(l.scene.approve(l.ids[5]!))
    assert.equal(reads, 0)
  })

  test('one delivery that goes to another group moves alone: the rows after it are not taken out and put back', async () => {
    const l = long(), r = await open(l), d = acts(r, l, 'event first')
    const go = d.hold()
    const seen = r.row(l.ids[40]!)
    let moved = 0
    const own = seen.remove.bind(seen)
    seen.remove = () => { moved++; own() }
    await press(r, l.ids[29]!, 'approve')
    go()
    await tick()
    assert.equal(moved, 0)
  })
})

test('folding a part keeps its line where it was', async () => {
  const l = long(), r = await open(l)
  l.scene.approve(...l.ids.slice(0, 20))
  r.daemon.emit(l.scene.item({ ids: [l.yours[0]!], text: 'um de novo' }))
  await tick()
  const fold = r.el.querySelectorAll('[data-fold]').find((e) => e.dataset.fold === 'g:deliv.approved')!
  assert.ok(fold, 'the approved ones are folded')
  const p = r.el as unknown as { scrollTop: number }
  p.scrollTop += fold.getBoundingClientRect().top - 300
  const at = fold.getBoundingClientRect().top
  fold.fire('click')
  assert.equal(fold.getBoundingClientRect().top, at, 'opened')
  fold.fire('click')
  assert.ok(fold.getBoundingClientRect().top >= at, 'folded again')
})
