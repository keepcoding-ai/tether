// What is open now, for who closes and moves panes (app/renderer/pane-views.ts): the live instance behind an id and what it
// would lose, with the copy in the card; whether a pane is pinned; and which panes close together. The real shells, copies,
// sums and PaneLeave (support/pane-views-rig.ts); the layout and the registry are stand-ins. The app is not wired to it
// yet, so these prove the rules, not the app.
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import type { LeaveResult, LeaveView } from '../../app/renderer/pane-leave.ts'
import { cardKey, createPaneViews, type PaneViewsDeps } from '../../app/renderer/pane-views.ts'
import { captureWork, readPending, restoreWork, workOf, type Pending, type PendingItem } from '../../app/renderer/pane-work.ts'
import type { PeekView } from '../../app/renderer/peek.ts'
import { inFixedPlace, SystemDeskRegistry } from '../../app/renderer/system-desk-rules.ts'
import { DESK_ID as BROWSER_DESK, manifest as browser } from '../../extensions/browser/manifest.ts'
import { WORKBENCH_PANE_ID } from '../../extensions/efforts/manifest.ts'
import { effortTab, workbenchTab } from '../../extensions/efforts/renderer/tabs.ts'
import { DESK_ID as REGENCY_DESK, manifest as regency, REGENCY_PANE_ID } from '../../extensions/regency/manifest.ts'
import { regencyTab } from '../../extensions/regency/renderer/tab.ts'
import { House, loadCard, type PaneType as HouseType } from './support/peek-rig.ts'
import { Draft, loadShells, Rig, SECRET, type Panel, type Place } from './support/pane-views-rig.ts'

const LABEL = 'mensagem não enviada'
const COPY_LABEL = 'mensagem não enviada (na visualização rápida)'
const UNKNOWN = 'não dá para saber se há algo não salvo'

let rigs: Rig[] = []
let results: LeaveResult[] = []
let logged: string[] = []

function rigOf(over: Partial<PaneViewsDeps<Panel>> = {}): Rig { const r = new Rig(over); rigs.push(r); return r }
async function done(result: Promise<LeaveResult>): Promise<LeaveResult> { const r = await result; results.push(r); return r }

const pendingIn = (v: LeaveView | undefined): Pending => readPending(v!.work, v!.instance)
const itemsIn = (v: LeaveView | undefined): readonly PendingItem[] => {
  const pending = pendingIn(v)
  assert.notEqual(pending, 'unknown')
  return pending as readonly PendingItem[]
}
const labelsIn = (v: LeaveView | undefined): string[] => itemsIn(v).map(i => i.label)
const fail = (): never => { throw new Error(SECRET) }
/** Lets every pending microtask run. */
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

before(loadShells)
beforeEach(() => {
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    mock.method(console, method, (...args: unknown[]) => { logged.push(args.map(a => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(' ')) })
  }
})
afterEach(() => {
  mock.restoreAll()
  const told = JSON.stringify([
    logged, results,
    rigs.map(r => {
      const ids = [...r.panels.map(p => p.id), ...r.card.flatMap(read => { const v = read(); return v ? [cardKey(v.id)] : [] })]
      const read = ids.map(id => { try { const v = r.views.view(id); return v && [v.id, v.title, v.owner, pendingIn(v)] } catch { return id } })
      return [r.questions, r.notices, r.leave.waiting(), read]
    }),
  ])
  for (const r of rigs.splice(0)) r.end()
  results = []
  logged = []
  assert.ok(!told.includes(SECRET), told)
})

describe('a tab', () => {
  test('its id, title, owner, and what its content says, read on every call', () => {
    const r = rigOf()
    const content = r.open('a', { title: 'Nota' })
    r.open('b', { place: { pad: 'a' } })
    const view = r.views.view('a')!
    assert.deepEqual([view.id, view.title, view.owner, view.work], ['a', 'Nota', undefined, 'content'])
    assert.deepEqual(pendingIn(view), [])
    content.type(SECRET)
    assert.deepEqual(pendingIn(view), [{ id: 'field@1', label: LABEL, movable: true }])
    r.panels[0]!.title = 'Outra'
    assert.deepEqual([r.views.view('a')!.title, r.views.view('b')!.owner, r.views.view('c')], ['Outra', 'a', undefined])
  })

  test('the owner is the pane whose pad it is in; a desk\'s pad, the drawer and a desk have none', () => {
    const r = rigOf()
    for (const [id, place] of Object.entries<Place>({ desk: { desk: 'd' }, drawer: { drawer: true }, deskPad: { deskPad: 'd' }, pad: { pad: 'desk' } })) r.open(id, { place })
    assert.deepEqual(r.panels.map(p => r.views.view(p.id)!.owner), [undefined, undefined, undefined, 'desk'])
  })

  test('with no copy, its work answers exactly as the content\'s own', async () => {
    const shapes: Array<(c: Draft) => void> = [
      () => {},
      c => { c.type(SECRET) },
      c => { c.type(SECRET); c.movable = false },
      c => { c.type(SECRET); c.capture = undefined },
      c => { c.type(SECRET); c.restore = undefined },
      c => { c.pending = () => 'unknown' },
      c => { c.pending = () => 'unknown'; c.capture = undefined },
      c => { c.pending = fail },
      c => { c.pending = () => [{ id: '', label: 'x', movable: true }] },
      c => { c.pending = () => [{ id: 'w', label: 'texto', movable: true, mustSave: true }] },
      c => { c.settle = async () => true },
      c => { c.suspends() },
      c => { c.type(SECRET); c.capture = () => undefined },
      c => { c.type(SECRET); c.restore = () => false },
      c => { (c as { pending: unknown }).pending = undefined },
    ]
    for (const [n, shape] of shapes.entries()) {
      const r = rigOf()
      const content = r.open('a')
      shape(content)
      const view = r.views.view('a')!
      const [own, seen] = [workOf('content', content), workOf(view.work, view.instance)]
      assert.deepEqual(pendingIn(view), readPending('content', content), `shape ${n}`)
      for (const member of ['settle', 'leaving', 'capture', 'restore'] as const) assert.equal(typeof seen?.[member], typeof own?.[member], `shape ${n}: ${member}`)
      const taken = (work: typeof own): unknown => { try { return captureWork(work, readPending('content', content)) } catch { return 'threw' } }
      assert.deepEqual(taken(seen), taken(own), `shape ${n}: capture`)
      assert.equal(restoreWork(seen, SECRET), restoreWork(own, SECRET), `shape ${n}: restore`)
      if (own?.settle) assert.equal(await seen!.settle!(), await own.settle())
    }
  })

  test('a type with nothing to lose: its declaration as it is, and the content is not read', () => {
    const r = rigOf()
    const none = { none: 'só mostra' }
    r.types.set('shown', { work: none, create: () => Object.assign(new Draft(), { pending: fail }) })
    r.open('a', { component: 'shown' })
    assert.equal(r.views.view('a')!.work, none)
    assert.deepEqual(pendingIn(r.views.view('a')), [])
  })

  test('another instance once it is built again; the same one, whatever else changes', () => {
    const r = rigOf()
    r.open('a')
    const { instance } = r.views.view('a')!
    r.panels[0]!.title = 'Outra'
    const copy = r.copy('a')
    copy.content.type(SECRET)
    assert.equal(r.views.view('a')!.instance, instance)
    copy.close()
    r.types.delete('note')
    assert.equal(r.views.view('a')!.instance, instance)
    r.types.set('note', { work: 'content', create: () => new Draft() })
    r.remove('a')
    assert.equal(r.views.view('a'), undefined)
    r.open('a')
    assert.notEqual(r.views.view('a')!.instance, instance)
  })

  test('with no shell, or no type, it is open and unknown, with one instance for as long as its panel is there', async () => {
    const bare = rigOf()
    bare.open('a', { shell: false })
    const untyped = rigOf()
    untyped.open('a', { component: 'gone' })
    for (const r of [bare, untyped]) {
      const view = r.views.view('a')!
      assert.deepEqual([view.work, pendingIn(view)], [undefined, 'unknown'])
      assert.equal(r.views.view('a')!.instance, view.instance)
      assert.equal((await done(r.close(['a'], 'agent'))).stop?.reason, 'unsaved')
      r.answer = () => false
      assert.deepEqual((await done(r.close(['a']))).kept, ['a'])
      assert.deepEqual(r.questions[0]!.guides[0]!.labels, [UNKNOWN])
    }
    const { instance } = bare.views.view('a')!
    bare.remove('a')
    bare.open('a', { shell: false })
    assert.notEqual(bare.views.view('a')!.instance, instance)
  })

  test('a shell with no panel is not open: in a removal, the panel goes before its content', () => {
    const r = rigOf()
    const content = r.open('a')
    let seen: unknown = 'not read'
    r.remove('a', () => { seen = [r.views.view('a'), r.views.isPinned('a'), content.disposals] })
    assert.deepEqual([seen, content.disposals], [[undefined, false, 0], 1])
  })

  test('what an extension gets wrong does not hide the tab, and its error goes nowhere', async () => {
    const r = rigOf({ type: fail, title: fail })
    r.open('a')
    const view = r.views.view('a')!
    assert.deepEqual([view.title, view.work, pendingIn(view), r.views.isPinned('a')], ['Guia sem título', undefined, 'unknown', false])

    const throwing = rigOf()
    throwing.types.set('note', { get work(): 'content' { return fail() }, tab: { describe: fail }, create: () => new Draft() })
    throwing.open('a')
    assert.deepEqual([pendingIn(throwing.views.view('a')), throwing.views.isPinned('a')], ['unknown', false])

    const content = rigOf()
    content.open('a').pending = fail
    assert.equal(pendingIn(content.views.view('a')), 'unknown')
    assert.equal((await done(content.close(['a'], 'app'))).stop?.reason, 'unsaved')
    assert.deepEqual(logged, [])
  })

  test('its title is never empty', () => {
    for (const title of ['', '   ', undefined, 7 as unknown as string]) {
      const r = rigOf({ title: () => title })
      r.open('a')
      assert.equal(r.views.view('a')!.title, 'Guia sem título')
    }
  })

  test('a lent tab is the tab, and nothing more', () => {
    const r = rigOf()
    const content = r.open('a')
    content.type(SECRET)
    r.card.push(() => ({ kind: 'loan', id: 'a', typeId: 'note', title: 'a', content: content as unknown as PeekView['content'] }))
    assert.deepEqual(labelsIn(r.views.view('a')), [LABEL])
    assert.equal(r.views.view(cardKey('a')), undefined)
    r.card.push(() => ({ kind: 'loan', id: 'lost', typeId: 'note', title: 'a', content: content as unknown as PeekView['content'] }))
    assert.equal(r.views.view('lost'), undefined)
  })
})

describe('a tab and its copy', () => {
  test('the copy\'s items come after the tab\'s, cannot move, and say where they are; the tab\'s stay as they were', () => {
    const r = rigOf()
    const content = r.open('a')
    content.type(SECRET)
    const alone = itemsIn(r.views.view('a'))
    const copy = r.copy('a')
    assert.deepEqual(itemsIn(r.views.view('a')), alone)
    copy.content.type(SECRET)
    const [mine, theirs, ...more] = itemsIn(r.views.view('a'))
    assert.deepEqual([mine, more], [alone[0], []])
    assert.deepEqual([theirs!.label, theirs!.movable], [COPY_LABEL, false])
    assert.notEqual(theirs!.id, mine!.id)
    assert.equal(itemsIn(r.views.view('a'))[1]!.id, theirs!.id, 'the same while nothing changes')
    copy.content.type(SECRET)
    const typed = itemsIn(r.views.view('a'))[1]!.id
    assert.notEqual(typed, theirs!.id)
    copy.close()
    assert.deepEqual(itemsIn(r.views.view('a')), alone)
    // The next copy is another one, though its content counts from the start too.
    const next = r.copy('a')
    next.content.type(SECRET)
    next.content.type(SECRET)
    assert.notEqual(itemsIn(r.views.view('a'))[1]!.id, typed)
  })

  test('another tab\'s copy, a screen and a loan are not in the sum', () => {
    const r = rigOf()
    r.open('a')
    r.open('b')
    r.copy('b').content.type(SECRET)
    r.screen('a').type(SECRET)
    assert.deepEqual([labelsIn(r.views.view('a')), labelsIn(r.views.view('b'))], [[], [COPY_LABEL]])
  })

  test('a copy of a type with nothing to lose adds nothing', () => {
    const r = rigOf()
    const none = { none: 'só mostra' }
    r.types.set('shown', { work: none, create: () => Object.assign(new Draft(), { pending: fail, settle: fail, leaving: fail }) })
    r.open('a', { component: 'shown' })
    r.copy('a')
    const view = r.views.view('a')!
    assert.deepEqual([view.work, pendingIn(view)], [none, []])
  })

  test('a copy that cannot tell is one more item; so is a card that cannot be read', async () => {
    const r = rigOf()
    r.open('a').type(SECRET)
    const { content } = r.copy('a')
    for (const broken of [() => 'unknown' as const, fail, () => [{ id: 1 }] as never]) {
      content.pending = broken
      assert.deepEqual(itemsIn(r.views.view('a')).map(i => [i.label, i.movable]), [[LABEL, true], [`${UNKNOWN} (na visualização rápida)`, false]])
    }
    // Also when the type of the copy is not there to be asked.
    const untyped = rigOf({ typeById: fail })
    untyped.open('a')
    untyped.copy('a')
    assert.deepEqual(labelsIn(untyped.views.view('a')), [`${UNKNOWN} (na visualização rápida)`])

    const unread = rigOf({ cardViews: fail })
    unread.open('a').type(SECRET)
    assert.deepEqual(labelsIn(unread.views.view('a')), [LABEL, `${UNKNOWN} (na visualização rápida)`])
    assert.equal((await done(unread.close(['a'], 'agent'))).stop?.reason, 'unsaved')
    assert.throws(() => unread.views.view('b'), 'nothing open, or a screen: it cannot tell, so it never says "closed"')
  })

  test('a tab that cannot tell stays unknown with a copy, and what it can capture still goes with it', async () => {
    const r = rigOf()
    const content = r.open('a')
    content.text = SECRET
    content.pending = () => 'unknown'
    r.copy('a')
    assert.equal(pendingIn(r.views.view('a')), 'unknown')
    r.answer = () => true
    let moved: Draft | undefined
    assert.equal((await done(r.move('a', { made: c => { moved = c } }))).ok, true)
    assert.deepEqual([r.questions.map(q => q.guides[0]!.labels), moved!.text], [[[UNKNOWN]], SECRET])
  })

  test('a copy\'s draft is never taken, nor is one ever given to it', () => {
    const r = rigOf()
    const content = r.open('a')
    const { content: copy } = r.copy('a')
    copy.type(SECRET)
    const view = r.views.view('a')!
    assert.equal(captureWork(workOf(view.work, view.instance), pendingIn(view)), undefined)
    content.type('da guia')
    const draft = captureWork(workOf(view.work, view.instance), pendingIn(view))!
    assert.equal(draft.value, 'da guia')
    assert.equal(restoreWork(workOf(view.work, view.instance), draft.value), true)
    assert.deepEqual([copy.did, copy.text, content.did], [[], SECRET, ['capture', 'restore']])
  })

  test('a copy adds no capture or restore to a tab that has none', () => {
    const r = rigOf()
    const content = r.open('a')
    content.type(SECRET)
    content.capture = undefined
    content.restore = undefined
    r.copy('a')
    const view = r.views.view('a')!
    const work = workOf(view.work, view.instance)!
    assert.deepEqual([work.capture, work.restore, work.settle, work.leaving], [undefined, undefined, undefined, undefined])
    assert.deepEqual(itemsIn(view).map(i => i.movable), [false])
  })
})

describe('closing and moving a tab with a copy', () => {
  test('closing with a draft in both: one question, with both labels; Cancel keeps both, discarding takes both', async () => {
    const r = rigOf()
    const content = r.open('a')
    content.type(SECRET)
    const copy = r.copy('a').content
    copy.type(SECRET)
    r.answer = () => false
    assert.deepEqual((await done(r.close(['a']))).stop?.reason, 'cancelled')
    assert.deepEqual([r.questions.length, content.text, copy.text, copy.disposals], [1, SECRET, SECRET, 0])
    assert.deepEqual(r.questions[0]!.guides, [{ id: 'a', title: 'Guia a', labels: [LABEL, COPY_LABEL] }])
    r.answer = () => true
    const closed = await done(r.close(['a']))
    assert.deepEqual([closed.ok, closed.done, r.questions.length, content.disposals, copy.disposals], [true, ['a'], 2, 1, 1])
    assert.deepEqual(r.registered, ['a'])
  })

  test('moving with a draft in both: one question, about the copy alone; only the tab\'s draft goes', async () => {
    const r = rigOf()
    const content = r.open('a')
    content.type(SECRET)
    const copy = r.copy('a').content
    copy.type('do cartão')
    const moved: Draft[] = []
    r.answer = () => true
    const result = await done(r.move('a', { made: c => { moved.push(c) } }))
    assert.deepEqual([result.ok, result.done, result.held, r.questions.map(q => q.guides[0]!.labels)], [true, ['a'], [], [[COPY_LABEL]]])
    assert.deepEqual([moved.map(m => m.text), copy.did, copy.disposals], [[SECRET], [], 1])
    assert.deepEqual(labelsIn(r.views.view('a')), [LABEL])
  })

  test('only the copy has a draft: no one but the person may decide, and Cancel moves nothing', async () => {
    const r = rigOf()
    r.open('a')
    const copy = r.copy('a').content
    copy.type(SECRET)
    for (const actor of ['agent', 'remote', 'app'] as const) {
      for (const ask of [() => r.close(['a'], actor), () => r.move('a', { actor })]) {
        const result = await done(ask())
        assert.deepEqual([result.stop?.reason, result.kept], ['unsaved', ['a']])
      }
    }
    assert.deepEqual([r.questions, r.notices], [[], []])
    r.answer = () => false
    assert.equal((await done(r.move('a'))).stop?.reason, 'cancelled')
    assert.deepEqual([r.questions.length, copy.text, copy.disposals], [1, SECRET, 0])
  })

  test('a clean copy is never asked about, and goes with its tab', async () => {
    for (const act of ['close', 'move'] as const) {
      const r = rigOf()
      r.open('a')
      const copy = r.copy('a').content
      assert.equal((await done(act === 'close' ? r.close(['a'], 'agent') : r.move('a', { actor: 'agent' }))).ok, true)
      assert.deepEqual([r.questions, copy.disposals], [[], 1])
    }
  })

  test('while the question is open: a copy that gets a draft asks again; one that opens clean, or closes, does not', async () => {
    const start = (): { r: Rig; content: Draft } => {
      const r = rigOf()
      const content = r.open('a')
      content.type(SECRET)
      return { r, content }
    }
    const dirty = start()
    dirty.r.answer = q => { if (dirty.r.questions.length === 1) dirty.r.copy('a').content.type(SECRET); return q.guides[0]!.labels.length === 1 }
    assert.equal((await done(dirty.r.close(['a']))).stop?.reason, 'cancelled')
    assert.deepEqual(dirty.r.questions.map(q => q.guides[0]!.labels), [[LABEL], [LABEL, COPY_LABEL]])
    assert.equal(dirty.content.text, SECRET)

    const clean = start()
    clean.r.answer = () => { clean.r.copy('a'); return true }
    assert.equal((await done(clean.r.close(['a']))).ok, true)

    const closing = start()
    const copy = closing.r.copy('a')
    copy.content.type(SECRET)
    closing.r.answer = () => { copy.close(); return true }
    assert.equal((await done(closing.r.close(['a']))).ok, true)

    // The draft the person accepted to lose was the first copy's, not the next one's.
    const other = start()
    const first = other.r.copy('a')
    first.content.type(SECRET)
    other.r.answer = () => { if (other.r.questions.length > 1) return false; first.close(); other.r.copy('a').content.type(SECRET); return true }
    assert.equal((await done(other.r.close(['a']))).stop?.reason, 'cancelled')
    assert.deepEqual([clean, closing, other].map(x => x.r.questions.length), [1, 1, 2])
  })

  test('while the tab saves: a copy that opens is in the question, one that closes is not', async () => {
    for (const opens of [true, false]) {
      const r = rigOf()
      const content = r.open('a')
      const copy = opens ? undefined : r.copy('a')
      copy?.content.type(SECRET)
      content.settle = async () => { if (copy) copy.close(); else r.copy('a').content.type(SECRET); return true }
      r.answer = () => false
      assert.equal((await done(r.close(['a']))).ok, !opens)
      assert.deepEqual(r.questions.map(q => q.guides[0]!.labels), opens ? [[COPY_LABEL]] : [])
    }
  })

  test('while a hook waits: a copy that gets a draft is asked about before the tab goes', async () => {
    const r = rigOf()
    r.open('a')
    r.hooks.push({ id: 'h', applies: () => true, run: async () => { r.copy('a').content.type(SECRET); return true } })
    r.answer = () => false
    const result = await done(r.close(['a']))
    assert.deepEqual([result.stop?.reason, result.kept, r.questions[0]?.guides[0]!.labels, r.registered], ['cancelled', ['a'], [COPY_LABEL], []])
  })

  test('from the capture to the removal: the copy that goes, or that opens, changes nothing of the tab\'s draft', async () => {
    for (const opens of [true, false]) {
      const r = rigOf()
      const content = r.open('a')
      content.type(SECRET)
      const copy = opens ? undefined : r.copy('a')
      content.leaving = () => { if (copy) copy.close(); else r.copy('a'); return () => {} }
      let moved: Draft | undefined
      assert.equal((await done(r.move('a', { made: c => { moved = c } }))).ok, true)
      assert.deepEqual([moved!.text, r.questions, r.made.filter(m => m !== moved).map(m => m.disposals)], [SECRET, [], [1, 1]])
    }
  })

  test('after moving, a copy of the new tab is summed with it, and the old instance no longer is the tab', async () => {
    const r = rigOf()
    r.open('a')
    const before = r.views.view('a')!.instance
    assert.equal((await done(r.move('a'))).ok, true)
    r.copy('a').content.type(SECRET)
    assert.notEqual(r.views.view('a')!.instance, before)
    assert.deepEqual(labelsIn(r.views.view('a')), [COPY_LABEL])
  })

  test('a removal that does not happen: both resume, and both drafts stay', async () => {
    const r = rigOf()
    const content = r.open('a')
    const copy = r.copy('a').content
    for (const c of [content, copy]) { c.type(SECRET); c.suspends() }
    r.answer = () => true
    const result = await done(r.move('a', { remove: () => { assert.deepEqual([content.suspended, copy.suspended], [1, 1]) } }))
    assert.deepEqual([result.stop?.step, content.suspended, copy.suspended, content.text, copy.text, r.leave.waiting()], ['remove', 0, 0, SECRET, SECRET, []])
    // One that cannot be suspended stops it, and the other resumes.
    copy.leaving = fail
    assert.equal((await done(r.move('a'))).stop?.step, 'leaving')
    assert.deepEqual([content.suspended, r.panels.length], [0, 1])
  })

  test('a copy that saves by itself is saved first; while it does not, nothing closes, and it is never discarded', async () => {
    const r = rigOf()
    r.open('a')
    const copy = r.copy('a').content
    let owing = true
    copy.pending = () => (owing ? [{ id: 'w', label: 'texto não salvo', movable: true, mustSave: true }] : [])
    copy.settle = async () => false
    assert.deepEqual(itemsIn(r.views.view('a')).map(i => [i.label, i.movable, i.mustSave]), [['texto não salvo (na visualização rápida)', false, true]])
    assert.equal((await done(r.close(['a']))).stop?.reason, 'unsaved')
    copy.settle = fail
    assert.equal((await done(r.close(['a']))).stop?.reason, 'unsaved')
    copy.settle = () => new Promise(() => {})
    const late = r.close(['a'], 'app')
    await tick()
    r.expire()
    assert.equal((await done(late)).stop?.reason, 'unsaved')
    copy.settle = async () => { owing = false; return true }
    assert.equal((await done(r.close(['a'], 'agent'))).ok, true)
    assert.deepEqual(r.questions, [])
  })

  test('the tab and the copy both save: one that does not is enough to stop', async () => {
    for (const [tab, card, ok] of [[true, true, true], [false, true, false], [true, false, false]] as const) {
      const r = rigOf()
      const content = r.open('a')
      const copy = r.copy('a').content
      let times = 0
      content.settle = async () => { times++; return tab }
      copy.settle = async () => { times++; return card }
      const result = await done(r.close(['a']))
      assert.deepEqual([result.ok, times], [ok, 2])
    }
  })
})

describe('what is only in the card', () => {
  test('a copy closes by its own id: asked about by its own label, and its tab stays', async () => {
    const r = rigOf()
    const content = r.open('a')
    const copy = r.copy('a')
    copy.content.type(SECRET)
    for (const id of [copy.id, cardKey(copy.id)]) {
      const view = r.views.view(id)!
      assert.deepEqual([view.id, view.title, view.instance, view.work, view.owner], [id, 'Guia a', copy.content, 'content', undefined])
    }
    r.answer = () => false
    assert.deepEqual((await done(r.close([cardKey(copy.id)]))).stop?.reason, 'cancelled')
    assert.deepEqual(r.questions[0]!.guides.map(g => [g.title, g.labels]), [['Guia a', [LABEL]]])
    r.answer = () => true
    assert.equal((await done(r.close([cardKey(copy.id)]))).ok, true)
    assert.deepEqual([copy.content.disposals, content.disposals, r.views.view(copy.id)], [1, 0, undefined])
  })

  test('a screen with no tab: its content is the instance, under its id and its key, and it closes by either', async () => {
    for (const key of [(id: string) => id, cardKey]) {
      const r = rigOf()
      const screen = r.screen('s', '')
      screen.type(SECRET)
      const view = r.views.view(key('s'))!
      assert.deepEqual([view.id, view.title, view.instance, labelsIn(view)], [key('s'), 'Guia sem título', screen, [LABEL]])
      assert.equal((await done(r.close([key('s')], 'agent'))).stop?.reason, 'unsaved')
      r.answer = () => true
      assert.equal((await done(r.close([key('s')]))).ok, true)
      assert.deepEqual([screen.disposals, r.views.view(key('s'))], [1, undefined])
    }
  })

  test('a screen of an unknown type is unknown, and one of a type with nothing to lose has nothing', () => {
    const r = rigOf()
    r.types.set('shown', { work: { none: 'só mostra' }, create: () => new Draft() })
    r.types.set('gone', { create: () => new Draft() })
    r.screen('s', 'Tela', 'shown')
    r.screen('t', 'Tela', 'gone')
    r.types.delete('gone')
    assert.deepEqual([pendingIn(r.views.view('s')), pendingIn(r.views.view('t'))], [[], 'unknown'])
  })

  test('a screen with the id of an open tab: the id is the tab, the key is the screen, and neither closes the other', async () => {
    const r = rigOf()
    const tab = r.open('x')
    const screen = r.screen('x')
    screen.type(SECRET)
    assert.deepEqual([labelsIn(r.views.view('x')), labelsIn(r.views.view(cardKey('x')))], [[], [LABEL]])
    assert.equal(r.views.view(cardKey('x'))!.instance, screen)
    assert.equal((await done(r.close([cardKey('x')], 'agent'))).stop?.reason, 'unsaved')
    r.answer = () => true
    assert.equal((await done(r.close([cardKey('x')]))).ok, true)
    assert.deepEqual([screen.disposals, tab.disposals, r.views.view('x')?.id], [1, 0, 'x'])
  })

  test('a tab that opens with the screen\'s id during the question is not closed in its place', async () => {
    const r = rigOf()
    const screen = r.screen('x')
    screen.type(SECRET)
    let tab: Draft | undefined
    r.answer = () => { tab = r.open('x'); return true }
    assert.equal((await done(r.close([cardKey('x')]))).ok, true)
    assert.deepEqual([screen.disposals, tab!.disposals], [1, 0])
  })
})

describe('pinned', () => {
  const HOME = 'sys.home'
  /** One type that is always fixed, one only while docked, and one with "Não suspender". */
  function house(): { r: Rig; dock: { on: boolean } } {
    const r = rigOf()
    const dock = { on: true }
    const create = (): Draft => new Draft()
    r.types.set('main', { work: 'content', create, tab: { describe: () => ({ fixed: { tip: 'Fixa' } }) } })
    r.types.set('bench', { work: 'content', create, tab: { describe: () => (dock.on ? { fixed: { tip: 'Fixa' } } : {}) } })
    r.types.set('kept', { work: 'content', create, tab: { describe: () => ({ marks: [{ kind: 'no-suspend' }] }) } })
    for (const component of ['main', 'bench', 'kept']) r.homes.set(component, HOME)
    return { r, dock }
  }
  const elsewhere: Place[] = [{ desk: 'desk-1' }, { desk: 'sys.other' }, { drawer: true }, { pad: 'p' }, { deskPad: HOME }]

  test('fixed and at home; anywhere else, it is not', async () => {
    for (const component of ['main', 'bench']) {
      const { r } = house()
      r.open('home', { component, place: { desk: HOME } })
      for (const [n, place] of elsewhere.entries()) r.open(`out${n}`, { component, place })
      assert.deepEqual(r.panels.map(p => r.views.isPinned(p.id)), [true, false, false, false, false, false])
      assert.deepEqual([(await done(r.close(['home'], 'app'))).stop?.reason, (await done(r.move('home', { actor: 'app' }))).stop?.reason], ['pinned', 'pinned'])
      assert.equal((await done(r.close(['out0']))).ok, true)
      assert.equal((await done(r.move('out1', { actor: 'app' }))).ok, true)
    }
  })

  test('the real Regency and Workbench: their own tabs, and the desks the real manifests declare', () => {
    const declared = new SystemDeskRegistry()
    const undeclare = [regency, browser].map(m => declared.declare({ ...m.contributes!.systemDesks![0]!, extension: m.id }))
    // Only where the panel is comes from the test; main.ts will answer it.
    const r = rigOf({ atHome: p => inFixedPlace(declared.all(), { id: p.id, systemDesk: 'desk' in p.place && declared.get(p.place.desk) ? p.place.desk : undefined }) })
    let docked = true
    const create = (): Draft => new Draft()
    r.types.set('regency', { work: 'content', create, tab: regencyTab() })
    r.types.set('workbench', { work: 'content', create, tab: workbenchTab({ docked: () => docked, onDidChangeDock: () => ({ dispose() {} }), close: fail }) })
    r.types.set('effort', { work: 'content', create, tab: effortTab({ close: fail }) })
    const places: Place[] = [{ desk: REGENCY_DESK }, { desk: 'desk-1' }, { desk: BROWSER_DESK }, { drawer: true }, { pad: 'p' }, { deskPad: REGENCY_DESK }]
    const row = (component: string, id: string): boolean[] => places.map(place => {
      r.open(id, { component, place })
      const pinned = r.views.isPinned(id)
      r.remove(id)
      return pinned
    })
    const no = places.map(() => false)
    const onlyHome = [true, ...no.slice(1)]
    assert.deepEqual([row('regency', REGENCY_PANE_ID), row('workbench', WORKBENCH_PANE_ID)], [onlyHome, onlyHome])
    // Fixed by its tab but with another id, and at home but not fixed by its tab.
    assert.deepEqual([row('regency', 'regency:other'), row('effort', 'effort:1'), row('effort', WORKBENCH_PANE_ID)], [no, no, no])
    docked = false
    assert.deepEqual([row('regency', REGENCY_PANE_ID), row('workbench', WORKBENCH_PANE_ID)], [onlyHome, no])
    docked = true
    for (const d of undeclare) d.dispose()
    assert.deepEqual([row('regency', REGENCY_PANE_ID), row('workbench', WORKBENCH_PANE_ID)], [no, no])
  })

  test('undocked it is not, read on every call; "Não suspender" never is', () => {
    const { r, dock } = house()
    r.open('b', { component: 'bench', place: { desk: HOME } })
    r.open('k', { component: 'kept', place: { desk: HOME } })
    assert.deepEqual([r.views.isPinned('b'), r.views.isPinned('k')], [true, false])
    dock.on = false
    assert.equal(r.views.isPinned('b'), false)
    dock.on = true
    assert.equal(r.views.isPinned('b'), true)
  })

  test('a describe that fails, or answers nothing, pins nothing; nor is a tab with no type, a copy or a screen', () => {
    const { r } = house()
    for (const describe of [fail, () => undefined as never, () => null as never]) {
      r.types.set('main', { work: 'content', create: () => new Draft(), tab: { describe } })
      r.open('m', { component: 'main', place: { desk: HOME } })
      assert.equal(r.views.isPinned('m'), false)
      r.remove('m')
    }
    r.open('g', { component: 'gone', place: { desk: HOME } })
    r.open('b', { component: 'bench', place: { desk: HOME } })
    const copy = r.copy('b')
    r.screen('s', 'Tela', 'bench')
    assert.deepEqual(['g', copy.id, cardKey('b'), 's', cardKey('s'), 'none'].map(id => r.views.isPinned(id)), [false, false, false, false, false, false])
  })

  test('describe gets the id, title and params of this very panel, and cannot change them', () => {
    const { r } = house()
    const seen: unknown[] = []
    r.types.set('main', { create: () => new Draft(), tab: { describe: p => { seen.push({ ...p, params: { ...p.params } }); p.params.kind = 'changed'; return {} } } })
    r.open('m', { component: 'main', title: 'Minha', params: { kind: 'a' } })
    r.views.isPinned('m')
    assert.deepEqual([seen, r.panels[0]!.params], [[{ id: 'm', title: 'Minha', params: { kind: 'a' } }], { kind: 'a' }])
  })

  test('two tabs with one id: every answer is about the one the id finds, and the id is told as repeated', () => {
    for (const homeFirst of [true, false]) {
      const { r } = house()
      const places: Place[] = [{ desk: HOME }, { pad: 'p' }]
      const contents = (homeFirst ? places : [...places].reverse()).map(place => r.open('m', { component: 'main', place }))
      r.open('n')
      contents[0]!.type(SECRET)
      const view = r.views.view('m')!
      assert.deepEqual([r.views.isPinned('m'), view.owner, labelsIn(view)], [homeFirst, homeFirst ? undefined : 'p', [LABEL]])
      assert.deepEqual(r.views.repeated(['n', 'm', 'm', 'x']), ['m'])
      r.remove('m')
      assert.deepEqual([r.views.isPinned('m'), r.views.repeated(['m'])], [!homeFirst, []])
      assert.notEqual(r.views.view('m')!.instance, view.instance)
    }
  })
})

describe('who closes together', () => {
  test('each pane with those of its pads, in order and once; blank ones too, and never a copy', () => {
    const r = rigOf()
    r.open('a')
    r.open('b')
    r.open('b1', { place: { pad: 'b' } })
    r.open('a1', { place: { pad: 'a' } })
    r.open('blank', { place: { pad: 'a' }, component: 'empty' })
    r.open('desk', { place: { deskPad: 'desk-1' } })
    r.copy('a')
    r.screen('s')
    assert.deepEqual(r.views.closingWith(['a']), ['a', 'a1', 'blank'])
    assert.deepEqual(r.views.closingWith(['b', 'a1', 'a', 'b']), ['b', 'b1', 'a1', 'a', 'blank'])
    assert.deepEqual(r.views.closingWith(['a1']), ['a1'])
    assert.deepEqual(r.views.closingWith([]), [])
    assert.deepEqual(r.views.closingWith([cardKey('s')]), [cardKey('s')])
  })

  test('a desk\'s pad only when asked for, with the pads of its own panes', () => {
    const r = rigOf()
    r.open('a')
    r.open('desk', { place: { deskPad: 'desk-1' } })
    r.open('inner', { place: { pad: 'desk' } })
    r.open('other', { place: { deskPad: 'desk-2' } })
    assert.deepEqual(r.views.closingWith(['a']), ['a'])
    assert.deepEqual(r.views.closingWith(['a'], ['desk-1']), ['a', 'desk', 'inner'])
  })

  test('a pad kept only in the layout file is neither read nor mounted', () => {
    // Its owner is open, and so the file would give it the pane "saved": no reading reaches it.
    const asked: unknown[] = []
    const r = rigOf({ padPanes: of => { asked.push(of); return [] } })
    r.open('a')
    assert.deepEqual([r.views.closingWith(['a']), r.views.view('saved'), asked], [['a'], undefined, [{ panelId: 'a' }]])
  })

  test('pads within pads all the way, and a cycle of owners ends', async () => {
    const r = rigOf()
    r.open('a', { place: { pad: 'c' } })
    r.open('b', { place: { pad: 'a' } })
    r.open('c', { place: { pad: 'b' } })
    r.open('self', { place: { pad: 'self' } })
    assert.deepEqual(r.views.closingWith(['b']), ['b', 'c', 'a'])
    assert.deepEqual(r.views.closingWith(['self']), ['self'])
    assert.deepEqual((await done(r.close(['b', 'self']))).kept, [])
    assert.deepEqual(r.panels, [])
  })

  test('one question for the owner, its pad and their copies; the pad closes first, the owner last', async () => {
    const r = rigOf()
    for (const c of [r.open('a'), r.open('a1', { place: { pad: 'a' } })]) c.type(SECRET)
    r.open('a2', { place: { pad: 'a' } })
    r.copy('a2').content.type(SECRET)
    r.answer = () => true
    assert.equal((await done(r.close(['a']))).ok, true)
    assert.deepEqual(r.questions.map(q => q.guides.map(g => [g.id, g.labels])), [[['a', [LABEL]], ['a1', [LABEL]], ['a2', [COPY_LABEL]]]])
    assert.deepEqual(r.registered, ['a1', 'a2', 'a'])
  })

  test('an owner that its own closing takes first still closes with its pad', async () => {
    const r = rigOf()
    r.open('a')
    r.open('a1', { place: { pad: 'a' } })
    r.hooks.push({ id: 'forget', applies: v => v.id === 'a', run: () => { r.remove('a'); return true } })
    const result = await done(r.close(['a']))
    assert.deepEqual([result.ok, [...result.done].sort(), r.panels], [true, ['a', 'a1'], []])
  })

  test('moving an owner names it alone, and its pad stays', async () => {
    const r = rigOf()
    r.open('a')
    const inner = r.open('a1', { place: { pad: 'a' } })
    inner.type(SECRET)
    assert.equal((await done(r.move('a', { actor: 'app' }))).ok, true)
    assert.deepEqual([inner.disposals, inner.text, r.views.view('a1')!.owner], [0, SECRET, 'a'])
  })
})

describe('it only reads, and holds nothing', () => {
  test('every answer reads nothing of a panel but its id, title and params, and changes nothing', () => {
    const r = rigOf()
    r.open('a', { params: { kind: 'x' } }).type(SECRET)
    r.open('a1', { place: { pad: 'a' } })
    r.copy('a').content.type(SECRET)
    r.screen('s').type(SECRET)
    const state = (): string => JSON.stringify([r.panels.map(p => [p.id, p.title, p.params, p.place]), r.card.map(c => c()?.id), r.made.map(m => [m.text, m.did, m.disposals])])
    const asked = new Set<PropertyKey>()
    const guarded = new Map<Panel, Panel>()
    const real = new Map<Panel, Panel>()
    const guard = (p: Panel): Panel => {
      let g = guarded.get(p)
      if (!g) {
        g = new Proxy(p, {
          get: (target, key) => { asked.add(key); if (key !== 'id' && key !== 'title' && key !== 'params') fail(); return target[key as 'id'] },
          set: fail, deleteProperty: fail, defineProperty: fail, setPrototypeOf: fail,
        })
        guarded.set(p, g)
        real.set(g, p)
      }
      return g
    }
    const of = <T>(read: (p: Panel) => T) => (g: Panel): T => read(real.get(g)!)
    const { deps } = r
    // Anything that is not one of the readings is not there to be called.
    const only: PaneViewsDeps<Panel> = {
      panel: id => { const p = deps.panel(id); return p && guard(p) },
      panels: () => Object.freeze(r.panels.map(guard)),
      content: of(deps.content), type: of(deps.type), title: of(deps.title), owner: of(deps.owner), atHome: of(deps.atHome),
      typeById: id => { const t = deps.typeById(id); return t && { ...t, create: fail } },
      cardViews: () => Object.freeze(deps.cardViews().map(v => Object.freeze(v))),
      padPanes: owner => Object.freeze([...deps.padPanes(owner)]),
    }
    const views = createPaneViews(new Proxy(only, { get: (d, key) => (key in d ? d[key as keyof typeof d] : fail()), set: fail }))
    const start = state()
    for (let n = 0; n < 2; n++) {
      for (const id of ['a', 'a1', 's', cardKey('s'), 'none']) {
        const view = views.view(id)
        if (view) pendingIn(view)
        views.isPinned(id)
      }
      views.repeated(['a'])
      views.closingWith(['a'], ['desk-1'])
    }
    assert.equal(state(), start)
    assert.deepEqual([...asked].filter(k => !['id', 'title', 'params'].includes(String(k))), [])
  })

  test('a panel, a content or a copy that went away is not held', async () => {
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    const r = rigOf()
    const instances: object[] = []
    /** Opened, read, closed and forgotten by the test. */
    const past = (): WeakRef<object>[] => {
      r.open('a')
      r.open('bare', { shell: false })
      r.copy('a')
      const refs = [...r.panels, ...r.made].map(x => new WeakRef<object>(x))
      for (const id of ['a', 'bare', r.card[0]!()!.id]) pendingIn(r.views.view(id))
      r.remove('a')
      r.remove('bare')
      r.made.length = 0
      r.card.length = 0
      ;(r as unknown as { loans: unknown[] }).loans.length = 0
      return refs
    }
    const refs = past()
    // Who still holds an instance (a request, until its end) holds its content, as before, but not its panel.
    const held = (() => {
      r.open('h')
      const ref = new WeakRef<object>(r.panels[0]!)
      instances.push(r.views.view('h')!.instance)
      r.remove('h')
      r.made.length = 0
      return ref
    })()
    await tick()
    gc()
    assert.deepEqual([...refs, held].map(ref => ref.deref()), [...refs, held].map(() => undefined))
    assert.equal(instances.length, 1)
  })
})

describe('over the real card', () => {
  let house: House | undefined
  afterEach(() => { house?.end(); house = undefined })

  test('its copy is in the tab\'s sum until the card lets it go, and its screen is found by its key', async () => {
    const made: Draft[] = []
    const type = (id: string, peek: string) => ({
      id, peek, component: id, idPrefix: `${id}:`, hasSlot: false, icon: 'note', work: 'content',
      optionsOf: (p: { id: string; title?: string; params?: Record<string, unknown> }) => ({ ...p, component: id }),
      create: () => { const c = new Draft(); made.push(c); return c },
      has: (pane: string) => pane.startsWith(`${id}:`) && !pane.includes('~'),
    })
    house = new House(await loadCard(), [type('fresh', 'fresh'), type('note', 'lend')] as unknown as HouseType[])
    const { card, tabs, registry } = house
    type Tab = NonNullable<ReturnType<typeof tabs.get>>
    const views = createPaneViews<Tab>({
      panel: id => tabs.get(id), panels: () => [...tabs.values()], content: t => t.shell.content, title: t => t.api.title,
      type: t => registry.get(t.id.split(':')[0]!) as never, typeById: id => registry.get(id) as never,
      owner: () => undefined, atHome: () => false, padPanes: () => [],
      cardViews: () => card.views() as unknown as readonly PeekView[],
    })
    house.tab('fresh', { id: 'fresh:a', title: 'A' })
    const { instance } = views.view('fresh:a')!
    card.openPane('fresh:a')
    const [tab, copy] = made
    copy!.type(SECRET)
    const copyId = card.views()[0]!.id
    assert.deepEqual(labelsIn(views.view('fresh:a')), [COPY_LABEL])
    assert.deepEqual([views.view('fresh:a')!.instance, views.view(copyId)!.instance], [instance, copy])
    tab!.type(SECRET)
    card.close()
    assert.deepEqual([labelsIn(views.view('fresh:a')), views.view(copyId)], [[LABEL], undefined])

    house.main.peekNew('note', { id: 'note:s', title: 'Tela' })
    const screen = made.at(-1)!
    screen.type(SECRET)
    assert.equal(views.view('note:s')!.instance, screen)
    house.tab('note', { id: 'note:s', title: 'Guia' })
    assert.deepEqual([views.view('note:s')!.title, views.view(cardKey('note:s'))!.title], ['Guia', 'Tela'])
    assert.equal(views.view(cardKey('note:s'))!.instance, screen)
    card.close()
    assert.equal(views.view(cardKey('note:s')), undefined)

    // Lent, it is the tab itself.
    card.openPane('note:s')
    assert.deepEqual([card.views()[0]!.kind, views.view(cardKey('note:s')), labelsIn(views.view('note:s'))], ['loan', undefined, []])
  })
})
