// Clicking the × takes the focus from a field of the effort's pane, which begins to save it: what the real `PaneLeave` then
// does with the real pane (support/blur-rig.ts). The stand-in page fires no blur of its own: `blur()` is the click on the ×.
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { SETTLE_MS } from '../../app/renderer/pane-leave.ts'
import { sumWork, type PaneWork } from '../../app/renderer/pane-work.ts'
import { BLUR_SETTLE_LIMIT, ChannelSeat, EffortWork } from '../../extensions/efforts/renderer/effort-work.ts'
import { LeaveRig } from './support/blur-rig.ts'
import { loadView } from './support/channel-dom.ts'
import { at, attachment, EFFORT, FakeDaemon, loadEffortPane, monaco, page, settle, type, type EffortModule } from './support/effort-dom.ts'

type Shell = InstanceType<EffortModule['EffortPaneShell']> & PaneWork

const SECRET = 'segredo-do-texto'

let mod: EffortModule
let daemon: FakeDaemon
const alive = new Set<Shell>()

before(async () => {
  mod = await loadEffortPane()
  Object.assign(window, { tether: { ext: { invoke: async () => [] }, pathForFile: () => '' } })
})
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  daemon = new FakeDaemon()
  daemon.now = { ...daemon.now, attachments: [attachment('a.png')] as never }
  page.body.replaceChildren()
  page.activeElement = null
})
afterEach(() => {
  for (const p of alive) p.dispose()
  alive.clear()
  mock.timers.reset()
})

const build = (): Shell => {
  const pane = new mod.EffortPaneShell({
    client: daemon.client, agents: () => [], agentState: () => undefined, desks: () => [], onDidChangeWorld: () => ({ dispose() {} }),
    mountChannel: () => undefined,
  }, new Set())
  alive.add(pane)
  page.body.append(pane.element)
  pane.init({ params: { effortId: EFFORT }, api: { id: `effort:${EFFORT}`, title: '', setTitle() {}, updateParameters() {} }, title: 'Obra' })
  return pane
}
const open = async (): Promise<{ pane: Shell; rig: LeaveRig<Shell> }> => {
  const pane = build()
  await settle()
  return { pane, rig: new LeaveRig(pane, p => { alive.delete(p); p.dispose(); p.element.remove() }) }
}
const labels = (pane: PaneWork): string[] => {
  const p = pane.pending()
  return p === 'unknown' ? ['unknown'] : p.map(i => i.label)
}

interface Field { name: string; verb: string; saving: string; unsaved: string; selector: string; open(p: Shell): void }
const prop = (key: string, label: string): Field => ({
  name: label, verb: 'set', saving: `${label}: sendo salvo`, unsaved: `${label}: não salvo`, selector: `[data-prop="${key}"] .ef-pr-input`,
  open: p => { at(p, `[data-prop="${key}"] .ef-pr-view`).click() },
})
const TITLE: Field = { name: 'title', verb: 'set', saving: 'título sendo salvo', unsaved: 'título não salvo', selector: '.ef-ep-title', open: () => {} }
const FIELDS: Field[] = [
  TITLE, prop('now', 'Agora'), prop('next', 'Próximo'), prop('link', 'Issue'),
  { name: 'attachment', verb: 'rename_attachment', saving: 'nome do anexo sendo salvo', unsaved: 'nome do anexo não salvo', selector: '.ef-at-input', open: p => { at(p, '.ef-at-row[data-name="a.png"] .ef-at-act').click() } },
]

/** She writes in the field and presses the ×, which takes the focus first. */
const leaveField = (pane: Shell, f: Field, text = SECRET): void => {
  f.open(pane)
  type(pane, f.selector, text).blur()
}
/** An act she asked for: "Concluir". */
const conclude = (pane: Shell): void => { at(pane, '.ef-ep-close').click() }
const ACT = 'mudança em andamento'

describe('effort: closing right after leaving a field', () => {
  for (const f of FIELDS) {
    test(`${f.name}: saved in time, it closes with no question and one save`, async () => {
      const { pane, rig } = await open()
      leaveField(pane, f)
      await rig.close()
      assert.deepEqual([rig.asked, rig.pane === pane, daemon.acts], [[], true, [f.verb]])
      daemon.last(f.verb).resolve()
      await settle()
      assert.deepEqual([rig.asked, rig.result?.done, daemon.acts], [[], ['one'], [f.verb]])
    })

    test(`${f.name}: refused, it asks about the text, never with nothing pending, and "Cancelar" keeps it in the field`, async () => {
      const { pane, rig } = await open()
      leaveField(pane, f)
      await rig.close()
      daemon.last(f.verb).reject(new Error('não'))
      for (let i = 0; i < 30; i++) {
        assert.notDeepEqual(labels(pane), [], `microtask ${i}`)
        await undefined
      }
      await settle()
      assert.deepEqual(rig.asked, [[f.unsaved]])
      assert.doesNotMatch(JSON.stringify([rig.questions, pane.pending()]), new RegExp(SECRET))
      await rig.answer(false)
      assert.deepEqual([rig.result?.stop?.reason, at(pane, f.selector).value, labels(pane), daemon.acts], ['cancelled', SECRET, [f.unsaved], [f.verb]])
    })

    test(`${f.name}: with no answer it asks at the limit, and an answer after "Cancelar" is still followed`, async () => {
      for (const works of [true, false]) {
        const { pane, rig } = await open()
        leaveField(pane, f)
        await rig.close()
        mock.timers.tick(BLUR_SETTLE_LIMIT - 1)
        await settle()
        assert.deepEqual(rig.asked, [])
        mock.timers.tick(1)
        await settle()
        assert.deepEqual(rig.asked, [[f.saving]])
        await rig.answer(false)
        if (works) daemon.last(f.verb).resolve()
        else daemon.last(f.verb).reject(new Error('não'))
        await settle()
        assert.deepEqual([labels(pane), rig.pane === pane], [works ? [] : [f.unsaved], true])
        if (!works) assert.equal(at(pane, f.selector).value, SECRET)
        alive.delete(pane)
        pane.dispose()
        pane.element.remove()
      }
    })

    test(`${f.name}: an answer after it closed touches nothing`, async () => {
      const { pane, rig } = await open()
      leaveField(pane, f)
      await rig.close()
      mock.timers.tick(BLUR_SETTLE_LIMIT)
      await settle()
      await rig.answer(true)
      assert.deepEqual(rig.result?.done, ['one'])
      daemon.last(f.verb).reject(new Error('não'))
      await settle()
      assert.deepEqual([pane.pending(), daemon.acts, rig.asked.length], [[], [f.verb], 1])
    })

    test(`${f.name}: moving carries a text that was refused, and asks nothing when it was saved`, async () => {
      for (const works of [true, false]) {
        const { pane, rig } = await open()
        leaveField(pane, f)
        const before = daemon.acts.length
        await rig.move(build)
        assert.equal(rig.pane, pane)
        if (works) daemon.last(f.verb).resolve()
        else daemon.last(f.verb).reject(new Error('não'))
        await settle()
        const next = rig.pane!
        assert.deepEqual([next === pane, rig.asked, rig.result?.ok, daemon.acts.length], [false, [], true, before])
        assert.deepEqual(labels(next), works ? [] : [f.unsaved])
        if (!works) assert.equal(at(next, f.selector).value, SECRET)
        alive.delete(next)
        next.dispose()
        next.element.remove()
      }
    })
  }

  test('the limit leaves time for the question', () => { assert.ok(BLUR_SETTLE_LIMIT < SETTLE_MS) })

  test('moving with no answer asks at the limit', async () => {
    const { pane, rig } = await open()
    leaveField(pane, TITLE)
    await rig.move(build)
    mock.timers.tick(BLUR_SETTLE_LIMIT)
    await settle()
    assert.deepEqual([rig.asked, rig.pane === pane], [[[TITLE.saving]], true])
    await rig.answer(false)
  })

  test('an explicit act asks at once; with a field also being saved, only the field is waited for', async () => {
    const alone = await open()
    conclude(alone.pane)
    await alone.rig.close()
    assert.deepEqual(alone.rig.asked, [[ACT]])
    await alone.rig.answer(false)

    const both = await open()
    leaveField(both.pane, TITLE)
    const title = daemon.last('set')
    conclude(both.pane)
    await both.rig.close()
    assert.deepEqual(both.rig.asked, [])
    title.resolve()
    await settle()
    assert.deepEqual(both.rig.asked, [[ACT]])
    await both.rig.answer(false)
  })

  test('what is typed while it waits is neither saved nor hidden', async () => {
    for (const works of [true, false]) {
      const { pane, rig } = await open()
      const before = daemon.acts.length
      leaveField(pane, TITLE)
      await rig.close()
      type(pane, TITLE.selector, 'mais novo')
      if (works) daemon.last('set').resolve()
      else daemon.last('set').reject(new Error('não'))
      await settle()
      assert.deepEqual([rig.asked, at(pane, TITLE.selector).value, daemon.acts.length], [[[TITLE.unsaved]], 'mais novo', before + 1])
      await rig.answer(false)
      assert.equal(at(pane, TITLE.selector).value, 'mais novo')
    }
  })

  test('another text in a property, open again while the first is saved, stays with the one refused', async () => {
    const now = FIELDS[1]!
    const { pane, rig } = await open()
    leaveField(pane, now)
    await rig.close()
    now.open(pane)
    type(pane, now.selector, 'mais novo')
    daemon.last('set').reject(new Error('não'))
    await settle()
    assert.deepEqual([at(pane, now.selector).value, labels(pane)], ['mais novo', [now.unsaved, now.unsaved]])
    assert.deepEqual(daemon.acts, ['set'])
  })

  test('two saves of the title answered out of order keep the last text', async () => {
    for (const [first, second] of [[true, false], [false, true], [false, false]] as const) {
      const { pane, rig } = await open()
      leaveField(pane, TITLE, 'um')
      const one = daemon.last('set')
      leaveField(pane, TITLE, 'dois')
      const two = daemon.last('set')
      await rig.close()
      if (second) two.resolve()
      else two.reject(new Error('não'))
      await settle()
      assert.deepEqual([rig.pane === pane, rig.asked], [true, []], 'the first is still waited for')
      if (first) one.resolve()
      else one.reject(new Error('não'))
      await settle()
      assert.deepEqual([rig.asked, rig.result?.ok], second ? [[], true] : [[[TITLE.unsaved]], undefined])
      if (second) continue
      assert.equal(at(pane, TITLE.selector).value, 'dois')
      await rig.answer(false)
    }
  })

  for (const actor of ['agent', 'remote'] as const) {
    test(`${actor}: closes once saved; refused, with no question, when something is left`, async () => {
      const ok = await open()
      leaveField(ok.pane, TITLE)
      await ok.rig.close(actor)
      daemon.last('set').resolve()
      await settle()
      assert.deepEqual([ok.rig.result?.ok, ok.rig.asked], [true, []])

      const refused = await open()
      leaveField(refused.pane, TITLE)
      await refused.rig.close(actor)
      daemon.last('set').reject(new Error('não'))
      await settle()
      assert.deepEqual([refused.rig.result?.stop?.reason, refused.rig.asked, at(refused.pane, TITLE.selector).value], ['unsaved', [], SECRET])

      const silent = await open()
      leaveField(silent.pane, TITLE)
      await silent.rig.close(actor)
      mock.timers.tick(BLUR_SETTLE_LIMIT)
      await settle()
      assert.deepEqual([silent.rig.result?.stop?.reason, silent.rig.asked, silent.rig.pane === silent.pane], ['unsaved', [], true])
    })
  }
})

describe('effort: settle by itself', () => {
  /** What `settle` answered; undefined while it waits. */
  const watch = (work: PaneWork): { answer?: boolean } => {
    const seen: { answer?: boolean } = {}
    void work.settle!().then(v => { seen.answer = v })
    return seen
  }

  test('two calls at once, each with its own limit', async () => {
    const { pane } = await open()
    leaveField(pane, TITLE)
    const one = watch(pane)
    mock.timers.tick(BLUR_SETTLE_LIMIT / 2)
    const two = watch(pane)
    mock.timers.tick(BLUR_SETTLE_LIMIT / 2)
    await settle()
    assert.deepEqual([one.answer, two.answer], [true, undefined])
    daemon.last('set').resolve()
    await settle()
    assert.equal(two.answer, true)
  })

  test('a save that starts while it waits is waited for, with the same limit', async () => {
    const work = new EffortWork(() => {})
    const ends: Array<() => void> = []
    const save = (): void => { void work.saveField('title', 'título sendo salvo', () => new Promise<void>(resolve => { ends.push(resolve) })) }
    save()
    const seen = watch(work)
    mock.timers.tick(BLUR_SETTLE_LIMIT - 1)
    save()
    ends[0]!()
    await settle()
    assert.equal(seen.answer, undefined)
    mock.timers.tick(1)
    await settle()
    assert.deepEqual([seen.answer, labels(work)], [true, ['título sendo salvo']])
  })

  test('its timer never stays: not once saved, with nothing to wait for, nor after a dispose', async () => {
    const cleared = mock.method(globalThis, 'clearTimeout')
    const set = mock.method(globalThis, 'setTimeout')
    try {
      const limits = (): number => set.mock.calls.filter(c => c.arguments[1] === BLUR_SETTLE_LIMIT).length
      const left = (): number => {
        const ended = new Set(cleared.mock.calls.map(c => c.arguments[0] as unknown))
        return set.mock.calls.filter(c => c.arguments[1] === BLUR_SETTLE_LIMIT && !ended.has(c.result)).length
      }
      const { pane } = await open()
      assert.deepEqual([await pane.settle!(), limits()], [true, 0])
      leaveField(pane, TITLE)
      const saved = watch(pane)
      daemon.last('set').resolve()
      await settle()
      assert.deepEqual([saved.answer, limits(), left()], [true, 1, 0])

      leaveField(pane, TITLE, 'outro')
      const seen = [watch(pane), watch(pane)]
      pane.dispose()
      await settle()
      assert.deepEqual([seen.map(s => s.answer), limits(), left()], [[true, true], 3, 0])
      assert.equal(await pane.settle!(), true)
      assert.equal(limits(), 3)
    } finally {
      cleared.mock.restore()
      set.mock.restore()
    }
  })

  test('an embedded part that could not save, or failed, is still a false; one with no settle is not', async () => {
    const part = (settlePart?: () => Promise<boolean>): PaneWork => ({ pending: () => [], ...(settlePart ? { settle: settlePart } : {}) })
    const answers: boolean[] = []
    for (const view of [part(async () => false), part(() => { throw new Error('x') }), part(() => Promise.reject(new Error('x'))), part(async () => true), part()]) {
      const seat = new ChannelSeat('c_1', () => {})
      seat.attach(view)
      answers.push(await sumWork(() => [{ key: 'effort', work: new EffortWork(() => {}) }, { key: 'channel', work: seat }]).settle!())
    }
    assert.deepEqual(answers, [false, false, false, true, true])
    assert.equal(await new ChannelSeat('c_1', () => {}).settle(), true, 'no view')
  })

  test('the Bancada, which saves nothing on blur, gets none', async () => {
    const { WorkbenchPane } = await loadView<{ WorkbenchPane: { prototype: object } }>('extensions/efforts/renderer/workbench-pane.ts', [monaco])
    assert.equal('settle' in WorkbenchPane.prototype, false)
  })
})
