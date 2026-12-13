// What a settings page would lose if it went away (extensions/settings-screen/work.ts), each instance by itself: what was
// typed and not saved, what is in progress, and answers that come in any order. The real page runs on a stand-in one
// (support/settings-dom.ts), with the clock in the test's hands. Read as the core reads it (app/renderer/pane-work.ts).
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { PaneLeave, SETTLE_MS as CORE_LIMIT, type LeaveActor, type LeaveAnswer, type LeaveNotice, type LeaveQuestion, type LeaveResult, type LeaveView } from '../../app/renderer/pane-leave.ts'
import { captureWork, readPending, restoreWork, workOf, type PendingItem } from '../../app/renderer/pane-work.ts'
import {
  control, entry, error, FLAG, hasRow, loadSettings, MODE, NAME, page, reset, settle, SettingsHouse, SIZE, sizeSchema, text, type,
  type Screen,
} from './support/settings-dom.ts'

const SECRET = 'segredo-digitado'
const DEADLINE = 500
/** How long `settle` waits (`SETTLE_LIMIT`). */
const LIMIT = 3_000

let house: SettingsHouse
before(loadSettings)
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  page.body.replaceChildren()
  page.activeElement = null
  house = new SettingsHouse()
  house.start()
})
afterEach(() => { house.end(); mock.timers.reset() })

const pending = (s: Screen): readonly PendingItem[] => {
  const p = readPending('content', s)
  if (p === 'unknown') throw new Error('the page did not answer')
  return p
}
const labels = (s: Screen): string[] => pending(s).map(i => i.label)
const capture = (s: Screen): unknown => captureWork(workOf('content', s), pending(s))?.value
const restore = (s: Screen, draft: unknown): boolean => restoreWork(workOf('content', s), draft)
const leaveField = (s: Screen, key: string): void => { page.activeElement = null; control(s, key).fire('change') }
const enter = (s: Screen, key: string): void => { control(s, key).fire('keydown', { key: 'Enter' }) }
const draftOf = async (key: string, value: string): Promise<unknown> => {
  const s = await house.open()
  type(s, key, value)
  const draft = capture(s)
  house.gone(s)
  return draft
}
const addExtension = async (): Promise<void> => {
  house.entries.push({ ...entry('extensions.x.on', { type: 'boolean', default: true, title: 'Ligado' }), node: 'x', nodeTitle: 'X' })
  await house.changed()
}

describe('settings work: what was lost', () => {
  test('an invalid text out of focus survives a repaint, with its error', async () => {
    const s = await house.open()
    type(s, SIZE, '999')
    page.activeElement = null
    await house.changed()
    assert.equal(text(s, SIZE), '999')
    assert.notEqual(error(s, SIZE), '')
  })

  test('a valid text waiting out of focus survives a repaint, and is saved', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    page.activeElement = null
    await house.changed()
    assert.equal(text(s, SIZE), '20')
    mock.timers.tick(DEADLINE)
    assert.deepEqual(house.sent, [`${SIZE}=20`])
  })

  test('a valid text waiting survives a rebuilt list, and is saved once', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    await addExtension()
    assert.equal(text(s, SIZE), '20')
    mock.timers.tick(DEADLINE)
    assert.deepEqual(house.sent, [`${SIZE}=20`])
  })

  test('a refused text survives a repaint, with its error', async () => {
    const s = await house.open()
    type(s, NAME, SECRET)
    leaveField(s, NAME)
    await house.calls[0]!.refuse()
    await house.changed()
    assert.deepEqual([text(s, NAME), error(s, NAME)], [SECRET, 'Recusado.'])
  })

  test('a refusal does not take the error of a newer text', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    enter(s, SIZE)
    type(s, SIZE, '999')
    const own = error(s, SIZE)
    await house.calls[0]!.refuse()
    assert.deepEqual([text(s, SIZE), error(s, SIZE)], ['999', own])
  })

  test('back to the old value while another is being saved: the old value is what stays', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    enter(s, SIZE)
    type(s, SIZE, '10')
    mock.timers.tick(DEADLINE)
    assert.deepEqual(house.sent, [`${SIZE}=20`, `${SIZE}=10`])
  })

  test('↺ takes an invalid text out of the field of a setting already at its default', async () => {
    const s = await house.open()
    type(s, SIZE, '999')
    page.activeElement = null
    house.tells = false
    reset(s, SIZE)
    await house.calls[0]!.ok()
    assert.equal(text(s, SIZE), '10')
  })

  test('nothing is written or drawn once the page is gone', async () => {
    const s = await house.open()
    const size = control(s, SIZE)
    const flag = control(s, FLAG)
    type(s, SIZE, '20')
    type(s, NAME, 'a')
    enter(s, NAME)
    house.gone(s)
    size.fire('change')
    flag.click()
    mock.timers.tick(DEADLINE)
    await house.calls[0]!.refuse()
    await s.refresh().catch(() => {})
    assert.deepEqual([house.sent, error(s, NAME)], [[`${NAME}=a`], ''])
  })
})

describe('settings work: what is pending', () => {
  test('the type declares it, and the instance itself answers, before its init too', async () => {
    assert.equal(house.type.work, 'content')
    const raw = house.type.create()
    assert.deepEqual(readPending(house.type.work, raw), [])
    const a = await house.open()
    const b = await house.open()
    type(a, SIZE, '999')
    assert.deepEqual([labels(a), labels(b)], [['não salvo: Tamanho'], []])
    raw.dispose()
  })

  test('search is nothing; valid and invalid texts are pending, and the value in force is nothing again', async () => {
    const s = await house.open()
    const q = s.element.querySelector('.st-q')!
    q.value = SECRET
    q.fire('input')
    assert.deepEqual([pending(s), capture(s)], [[], undefined])
    for (const value of ['20', '999', '']) {
      type(s, SIZE, value)
      assert.deepEqual(pending(s).map(i => [i.label, i.movable, i.mustSave]), [['não salvo: Tamanho', true, undefined]])
    }
    for (const value of ['10', ' 10', '10.0']) {
      type(s, SIZE, value)
      assert.deepEqual(pending(s), [])
      await house.changed()
      assert.equal(text(s, SIZE), value, 'the field she is in is not rewritten')
      type(s, SIZE, '999')
    }
    mock.timers.tick(DEADLINE)
    assert.deepEqual(house.sent, [])
  })

  test('each edit has another id', async () => {
    const s = await house.open()
    const seen = ['20', '21', '20'].map(v => { type(s, SIZE, v); return pending(s)[0]!.id })
    assert.equal(new Set(seen).size, 3)
  })

  test('switches, selects and ↺ in progress are pending and not movable', async () => {
    const s = await house.open()
    control(s, FLAG).click()
    reset(s, MODE)
    assert.deepEqual(pending(s).map(i => [i.label, i.movable]), [['salvando: Chave', false], ['restaurando: Modo', false]])
    await house.calls[0]!.ok()
    await house.calls[1]!.ok()
    assert.deepEqual(pending(s), [])
  })

  test('the value in force becomes what was typed: nothing is pending', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    house.put(SIZE, 20)
    await house.changed()
    assert.deepEqual(pending(s), [])
    mock.timers.tick(DEADLINE)
    assert.deepEqual(house.sent, [])
  })

  for (const how of ['refuse', 'fail'] as const) {
    test(`a write that does not work (${how}): the text is pending again, at no moment nothing, and is not sent again`, async () => {
      const s = await house.open()
      type(s, NAME, SECRET)
      leaveField(s, NAME)
      assert.deepEqual(labels(s), ['salvando: Nome'])
      let empty = false
      const answered = house.calls[0]![how](SECRET)
      for (let i = 0; i < 20; i++) { // between one microtask and the next
        if (pending(s).length === 0) empty = true
        await undefined
      }
      await answered
      assert.equal(empty, false)
      assert.deepEqual([labels(s), text(s, NAME)], [['não salvo: Nome'], SECRET])
      assert.notEqual(error(s, NAME), '')
      if (how === 'fail') assert.equal(error(s, NAME).includes(SECRET), false, 'our own message quotes nothing')
      leaveField(s, NAME)
      enter(s, NAME)
      assert.equal(await s.settle!(), true)
      mock.timers.tick(DEADLINE)
      assert.equal(house.calls.length, 1)
    })
  }

  test('the typed value is in no id, label, param or log', async () => {
    const said: unknown[] = []
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map(m => mock.method(console, m, (...a: unknown[]) => { said.push(a) }))
    try {
      const s = await house.open()
      type(s, NAME, SECRET)
      said.push(pending(s))
      leaveField(s, NAME)
      said.push(pending(s))
      await house.calls[0]!.fail(SECRET)
      said.push(pending(s), error(s, NAME), (s as { toJSON?(): unknown }).toJSON?.())
      const next = await house.open()
      restore(next, capture(s))
      said.push(pending(next), house.type)
      const layout = (house.type as unknown as { optionsOf(p: object): object }).optionsOf({ id: 'settings:1' })
      said.push(layout)
    } finally { for (const x of spies) x.mock.restore() }
    assert.equal(JSON.stringify(said).includes(SECRET), false)
  })
})

describe('settings work: answers in any order', () => {
  /** A is being saved, then B. */
  const two = async (): Promise<Screen> => {
    const s = await house.open()
    type(s, NAME, 'A'); enter(s, NAME)
    type(s, NAME, 'B'); enter(s, NAME)
    return s
  }

  test('A and B are refused, in any order: B stays with its error', async () => {
    for (const order of [[0, 1], [1, 0]]) {
      house.calls = []
      const s = await two()
      for (const i of order) await house.calls[i]!.refuse(`erro ${i}`)
      assert.deepEqual([text(s, NAME), error(s, NAME), labels(s)], ['B', 'erro 1', ['não salvo: Nome']])
    }
  })

  test('B is saved, then A is refused: nothing is pending and there is no error', async () => {
    const s = await two()
    await house.calls[1]!.ok()
    await house.calls[0]!.refuse()
    assert.deepEqual([text(s, NAME), error(s, NAME), pending(s)], ['B', '', []])
  })

  test('B is refused, then A is saved: B stays pending with its error', async () => {
    const s = await two()
    await house.calls[1]!.refuse()
    await house.calls[0]!.ok()
    assert.deepEqual([text(s, NAME), error(s, NAME), labels(s)], ['B', 'Recusado.', ['não salvo: Nome']])
  })

  for (const tells of [true, false]) {
    test(`typing while A is saved keeps the newer text, and it is saved (the change is told ${tells ? 'before' : 'after'} the answer)`, async () => {
      const s = await house.open()
      house.tells = tells
      type(s, SIZE, '20'); enter(s, SIZE)
      type(s, SIZE, '30')
      page.activeElement = null
      assert.deepEqual(labels(s), ['salvando: Tamanho', 'não salvo: Tamanho'])
      await house.calls[0]!.ok()
      await house.changed()
      assert.deepEqual([text(s, SIZE), labels(s)], ['30', ['não salvo: Tamanho']])
      mock.timers.tick(DEADLINE)
      assert.deepEqual(house.sent, [`${SIZE}=20`, `${SIZE}=30`])
    })
  }

  for (const when of ['before', 'during'] as const) {
    test(`a list read ${when} the save, that comes after its answer, does not bring the old value back`, async () => {
      const s = await house.open()
      house.tells = false
      house.loading = true
      if (when === 'before') await house.changed() // this read has the old value
      type(s, SIZE, '20'); enter(s, SIZE)
      if (when === 'during') await house.changed()
      await house.calls[0]!.ok()
      type(s, SIZE, '10')
      await house.answerLists()
      assert.deepEqual([text(s, SIZE), labels(s)], ['10', ['não salvo: Tamanho']])
      mock.timers.tick(DEADLINE)
      assert.deepEqual(house.sent, [`${SIZE}=20`, `${SIZE}=10`])
    })
  }

  test('the same text again while it is saved is not sent twice; refused, it is pending', async () => {
    const s = await house.open()
    type(s, SIZE, '20'); enter(s, SIZE)
    type(s, SIZE, '2'); type(s, SIZE, '20')
    assert.deepEqual(labels(s), ['salvando: Tamanho'])
    mock.timers.tick(DEADLINE)
    assert.equal(house.calls.length, 1)
    await house.calls[0]!.refuse()
    assert.deepEqual([labels(s), error(s, SIZE)], [['não salvo: Tamanho'], 'Recusado.'])
  })

  test('↺ while saving: the save that fails late brings nothing back', async () => {
    const s = await house.open()
    type(s, NAME, 'A'); enter(s, NAME)
    reset(s, NAME)
    assert.deepEqual(labels(s), ['salvando: Nome', 'restaurando: Nome'])
    await house.calls[1]!.ok()
    await house.calls[0]!.refuse()
    assert.deepEqual([text(s, NAME), error(s, NAME), pending(s)], ['nada', '', []])
  })

  test('↺ cancels what was waiting; typed while it restores, the newer text stays', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    reset(s, SIZE)
    mock.timers.tick(DEADLINE)
    assert.deepEqual([house.sent, labels(s)], [[`${SIZE}:reset`], ['restaurando: Tamanho']])
    type(s, SIZE, '30')
    await house.calls[0]!.ok()
    assert.deepEqual([text(s, SIZE), labels(s)], ['30', ['não salvo: Tamanho']])
  })

  test('↺ that does not work gives the text on the screen back as pending, and never saves it by itself', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    reset(s, SIZE)
    await house.calls[0]!.refuse()
    assert.deepEqual([text(s, SIZE), error(s, SIZE), labels(s)], ['20', 'Recusado.', ['não salvo: Tamanho']])
    mock.timers.tick(DEADLINE)
    assert.equal(await s.settle!(), true)
    assert.equal(house.calls.length, 1)
  })
})

describe('settings work: the list is rebuilt', () => {
  test('another schema: the text is checked again', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    house.entries[0] = entry(SIZE, sizeSchema({ max: 15 }))
    await house.changed()
    assert.equal(text(s, SIZE), '20')
    assert.match(error(s, SIZE), /15/)
    mock.timers.tick(DEADLINE)
    leaveField(s, SIZE)
    assert.deepEqual([house.sent, labels(s)], [[], ['não salvo: Tamanho']])
  })

  test('the row goes: its text is still pending and captured, is not saved, and comes back with the row', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    const gone = house.entries.shift()!
    await house.changed()
    assert.equal(hasRow(s, SIZE), false)
    mock.timers.tick(DEADLINE)
    assert.deepEqual([house.sent, labels(s), capture(s) !== undefined], [[], ['não salvo: Tamanho'], true])
    house.entries.unshift(gone)
    await house.changed()
    assert.deepEqual([text(s, SIZE), labels(s)], ['20', ['não salvo: Tamanho']])
  })

  test('the field becomes a switch: the text waits, and comes back with a field', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    const was = house.entries[0]!
    house.entries[0] = entry(SIZE, { type: 'boolean', default: false, title: 'Tamanho' })
    await house.changed()
    mock.timers.tick(DEADLINE)
    assert.deepEqual([house.sent, labels(s)], [[], ['não salvo: Tamanho']])
    control(s, SIZE).click()
    await house.calls[0]!.ok()
    assert.deepEqual(labels(s), ['não salvo: Tamanho'])
    house.entries[0] = was
    await house.changed()
    assert.equal(text(s, SIZE), '20')
  })
})

describe('settings work: settle', () => {
  test('saves at once what waits, once, and waits for it and for what begins meanwhile', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    type(s, NAME, 'A')
    leaveField(s, NAME)
    let done: boolean | undefined
    void s.settle!().then(v => { done = v })
    assert.deepEqual(house.sent, [`${NAME}=A`, `${SIZE}=20`])
    control(s, FLAG).click()
    await house.calls[0]!.ok()
    await house.calls[1]!.ok()
    assert.equal(done, undefined)
    reset(s, MODE)
    await house.calls[2]!.ok()
    assert.equal(done, undefined)
    await house.calls[3]!.ok()
    assert.equal(done, true)
    mock.timers.tick(DEADLINE)
    assert.deepEqual([house.calls.length, pending(s)], [4, []])
  })

  test('two at once write the same value once', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    const both = Promise.all([s.settle!(), s.settle!()])
    assert.deepEqual(house.sent, [`${SIZE}=20`])
    await house.calls[0]!.ok()
    assert.deepEqual([await both, house.calls.length], [[true, true], 1])
  })

  test('past its limit it writes nothing more, even when the late answer comes', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    const settling = s.settle!()
    mock.timers.tick(LIMIT)
    assert.equal(await settling, true)
    type(s, NAME, 'A')
    await house.calls[0]!.ok()
    assert.deepEqual([house.sent, labels(s)], [[`${SIZE}=20`], ['não salvo: Nome']])
  })

  test('its limit is always cleared: answered, over, or the page gone meanwhile', async () => {
    for (const end of ['answered', 'over', 'gone'] as const) {
      house.calls = []
      const s = await house.open()
      control(s, FLAG).click()
      const set = mock.method(globalThis, 'setTimeout')
      const cleared = mock.method(globalThis, 'clearTimeout')
      try {
        const settling = s.settle!()
        if (end === 'answered') await house.calls[0]!.ok()
        else if (end === 'over') mock.timers.tick(LIMIT)
        else house.gone(s)
        assert.equal(await settling, true, end)
        const limits = set.mock.calls.filter(c => c.arguments[1] === LIMIT).map(c => c.result)
        assert.equal(limits.length, 1, end)
        assert.ok(cleared.mock.calls.some(c => c.arguments[0] === limits[0]), end)
        if (end !== 'gone') continue
        assert.equal(await s.settle!(), true)
        assert.equal(set.mock.calls.filter(c => c.arguments[1] === LIMIT).length, 1, 'none once it is gone')
      } finally { set.mock.restore(); cleared.mock.restore() }
    }
  })

  test('an invalid text does not stop it', async () => {
    const s = await house.open()
    type(s, SIZE, '999')
    assert.equal(await s.settle!(), true)
    assert.deepEqual([house.sent, labels(s)], [[], ['não salvo: Tamanho']])
  })

  test('with errors in the file, what is typed has no deadline and is not saved by it; leaving the field still tries', async () => {
    house.errors = [{ message: 'x', offset: 0, length: 1 }]
    const s = await house.open()
    type(s, SIZE, '20')
    assert.equal(await s.settle!(), true)
    mock.timers.tick(DEADLINE)
    assert.deepEqual([house.sent, labels(s)], [[], ['não salvo: Tamanho']])
    leaveField(s, SIZE)
    assert.deepEqual(house.sent, [`${SIZE}=20`])
  })
})

describe('settings work: restore', () => {
  test('puts texts back, valid and invalid, and nothing she did not touch is saved', async () => {
    const from = await house.open()
    type(from, SIZE, '999')
    type(from, NAME, 'A')
    const draft = capture(from)
    house.gone(from)
    const s = await house.open()
    const focus = control(s, FLAG)
    focus.focus()
    assert.equal(restore(s, draft), true)
    assert.equal(page.activeElement, focus)
    assert.deepEqual([text(s, SIZE), text(s, NAME), labels(s)], ['999', 'A', ['não salvo: Tamanho', 'não salvo: Nome']])
    assert.notEqual(error(s, SIZE), '')
    mock.timers.tick(DEADLINE)
    assert.equal(await s.settle!(), true, 'settle')
    control(s, NAME).fire('change') // with no edit
    s.leaving!()()
    await house.changed()
    mock.timers.tick(DEADLINE)
    assert.deepEqual(house.sent, [])
    type(s, NAME, 'AB')
    mock.timers.tick(DEADLINE)
    assert.deepEqual(house.sent, [`${NAME}=AB`])
  })

  test('Enter in the field is an act of hers: it saves', async () => {
    const draft = await draftOf(NAME, 'A')
    const s = await house.open()
    restore(s, draft)
    enter(s, NAME)
    assert.deepEqual(house.sent, [`${NAME}=A`])
  })

  test('before the list, or with no list: all is kept, pending and captured, then shown', async () => {
    for (const broken of [false, true]) {
      const draft = await draftOf(SIZE, '20')
      house.loading = !broken
      house.broken = broken
      const raw = house.type.create()
      assert.equal(restore(raw, draft), true)
      assert.deepEqual(labels(raw), ['não salvo: Tamanho'])
      const again = capture(raw)
      raw.dispose()
      const s = await house.open()
      assert.equal(restore(s, again), true)
      assert.deepEqual([labels(s), capture(s) !== undefined], [['não salvo: Tamanho'], true])
      house.broken = false
      if (broken) await house.changed()
      else await house.answerLists()
      assert.deepEqual([text(s, SIZE), labels(s)], ['20', ['não salvo: Tamanho']])
      mock.timers.tick(DEADLINE)
      assert.deepEqual(house.sent, [])
    }
  })

  test('what she typed since is not written over: that part waits, and no other comes twice', async () => {
    const from = await house.open()
    type(from, SIZE, '20')
    type(from, NAME, 'A')
    const draft = capture(from)
    house.gone(from)
    const s = await house.open()
    type(s, SIZE, '30')
    assert.equal(restore(s, draft), false)
    assert.deepEqual([text(s, SIZE), text(s, NAME)], ['30', 'A'])
    type(s, NAME, 'nada')
    assert.equal(restore(s, draft), false)
    assert.equal(text(s, NAME), 'nada')
    type(s, SIZE, '10')
    assert.equal(restore(s, draft), true)
    assert.equal(text(s, SIZE), '20')
    type(s, SIZE, '10')
    assert.equal(restore(s, draft), true)
    assert.deepEqual([text(s, SIZE), pending(s)], ['10', []])
  })

  test('not while the field is being saved; never another thing, nor once the page is gone', async () => {
    const draft = await draftOf(SIZE, '20')
    const s = await house.open()
    type(s, SIZE, '30'); enter(s, SIZE)
    assert.equal(restore(s, draft), false)
    for (const other of [undefined, null, {}, 'x']) assert.equal(restore(s, other), false)
    house.gone(s)
    assert.deepEqual([restore(s, draft), pending(s)], [false, []])
  })

  test('the value in force is other now: the text stays and nothing is saved over it', async () => {
    const draft = await draftOf(SIZE, '20')
    house.put(SIZE, 40)
    const s = await house.open()
    restore(s, draft)
    house.put(SIZE, 50)
    await house.changed()
    mock.timers.tick(DEADLINE)
    assert.deepEqual([text(s, SIZE), labels(s), house.sent], ['20', ['não salvo: Tamanho'], []])
  })

  test('a refused text comes back with its error, and is not saved by leaving the field', async () => {
    const from = await house.open()
    type(from, NAME, 'A'); enter(from, NAME)
    await house.calls[0]!.refuse()
    const draft = capture(from)
    house.gone(from)
    const s = await house.open()
    restore(s, draft)
    leaveField(s, NAME)
    assert.deepEqual([text(s, NAME), error(s, NAME), house.calls.length], ['A', 'Recusado.', 1])
  })
})

describe('settings work: leaving', () => {
  test('a change during the removal saves nothing; if the page stays, what waited waits again', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    const undo = s.leaving!()
    leaveField(s, SIZE)
    mock.timers.tick(DEADLINE * 2)
    assert.deepEqual([house.sent, labels(s)], [[], ['não salvo: Tamanho']])
    undo()
    undo()
    mock.timers.tick(DEADLINE - 1)
    assert.deepEqual(house.sent, [])
    mock.timers.tick(1)
    assert.deepEqual(house.sent, [`${SIZE}=20`])
  })

  test('undone after the page is gone, it saves nothing', async () => {
    const s = await house.open()
    type(s, SIZE, '20')
    const undo = s.leaving!()
    house.gone(s)
    undo()
    mock.timers.tick(DEADLINE)
    assert.deepEqual(house.sent, [])
  })
})

/** The real PaneLeave over one real page; the rest is a stand-in. */
class Leaving {
  screen: Screen
  open = true
  questions: LeaveQuestion[] = []
  notices: LeaveNotice[] = []
  confirm: LeaveAnswer = false
  readonly leave = new PaneLeave({
    view: (): LeaveView | undefined => (this.open ? { id: 'p', title: 'Configurações', instance: this.screen, work: house.type.work } : undefined),
    isPinned: () => false,
    ask: async q => { this.questions.push(q); return this.confirm },
    notify: n => { this.notices.push(n) },
    remove: () => { this.take() },
    hooks: [],
    timer: (ms, fn) => { const t = setTimeout(fn, ms); return () => { clearTimeout(t) } },
  })

  constructor(screen: Screen) { this.screen = screen }

  /** The removal takes the focus out of the field, which tells a change. */
  private take(): void {
    if (hasRow(this.screen, SIZE)) control(this.screen, SIZE).fire('change')
    house.gone(this.screen)
    this.open = false
  }

  close(actor: LeaveActor = 'person'): Promise<LeaveResult> { return this.leave.close({ actor, panes: () => ['p'] }) }

  move(): Promise<LeaveResult> {
    const add = (): void => {
      this.screen = house.type.create()
      page.body.append(this.screen.element)
      this.screen.init({ params: {}, title: '', api: { id: 'p', isActive: false, onDidActiveChange: () => ({ dispose() {} }) } })
      this.open = true
    }
    return this.leave.move({ actor: 'person', units: () => [{ ids: ['p'], remove: () => { this.take() }, add, back: add }] })
  }
}

describe('settings work: closing and moving for real', () => {
  /** A page with a text given back (not saved by itself: she did not type it here). */
  const givenBack = async (key: string, value: string): Promise<Leaving> => {
    const draft = await draftOf(key, value)
    const l = new Leaving(await house.open())
    assert.equal(restore(l.screen, draft), true)
    return l
  }

  test('a text given back: "Salvar e fechar" writes it as Enter would, then closes', async () => {
    const l = await givenBack(NAME, 'A')
    l.confirm = 'save'
    const closing = l.close()
    await settle()
    assert.deepEqual(l.questions.map(q => q.save), ['Salvar e fechar'])
    assert.equal(l.open, true, 'nothing goes before the answer')
    await house.calls[0]!.ok()
    assert.equal((await closing).ok, true)
    assert.deepEqual([l.open, house.sent, l.notices], [false, [`${NAME}=A`], []])
  })

  test('a text given back, refused when saved: the page stays with the text and its error, and is told', async () => {
    const l = await givenBack(NAME, 'A')
    l.confirm = 'save'
    const closing = l.close()
    await settle()
    await house.calls[0]!.refuse()
    const result = await closing
    assert.deepEqual([result.stop?.reason, result.stop?.step], ['unsaved', 'save'])
    assert.deepEqual([l.open, text(l.screen, NAME), error(l.screen, NAME)], [true, 'A', 'Recusado.'])
    assert.deepEqual(l.notices.map(n => n.message), ['Não deu para salvar: não salvo: Nome. A guia continua aberta.'])
  })

  test('an invalid text cannot be saved: only cancel and discard', async () => {
    const l = await givenBack(NAME, 'A')
    type(l.screen, SIZE, '999')
    assert.equal((await l.close()).stop?.reason, 'cancelled')
    assert.equal(l.questions[0]!.save, undefined)
    assert.deepEqual(house.sent, [])
  })

  test('a valid text that waits: saved once, closed with no question', async () => {
    const l = new Leaving(await house.open())
    type(l.screen, SIZE, '20')
    const closing = l.close()
    await settle()
    assert.equal(l.open, true)
    await house.calls[0]!.ok()
    assert.equal((await closing).ok, true)
    mock.timers.tick(DEADLINE)
    assert.deepEqual([house.sent, l.questions], [[`${SIZE}=20`], []])
  })

  test('an invalid text: asks; Cancelar keeps it, and discarding closes', async () => {
    const l = new Leaving(await house.open())
    type(l.screen, SIZE, '999')
    assert.equal((await l.close()).stop?.reason, 'cancelled')
    assert.deepEqual([l.open, text(l.screen, SIZE), l.questions[0]!.guides[0]!.labels], [true, '999', ['não salvo: Tamanho']])
    l.confirm = true
    assert.equal((await l.close()).ok, true)
    assert.deepEqual([l.open, house.sent], [false, []])
  })

  test('a refused save: asks, and the text stays with its error', async () => {
    const l = new Leaving(await house.open())
    type(l.screen, SIZE, '20')
    const closing = l.close()
    await settle()
    await house.calls[0]!.refuse()
    assert.equal((await closing).stop?.reason, 'cancelled')
    assert.deepEqual([text(l.screen, SIZE), error(l.screen, SIZE), l.questions.length, house.calls.length], ['20', 'Recusado.', 1, 1])
  })

  /** A close with a save that has not answered in 3 s: the question or the refusal has come. */
  const late = async (confirm = false, actor: LeaveActor = 'person'): Promise<{ l: Leaving; result: LeaveResult }> => {
    const l = new Leaving(await house.open())
    l.confirm = confirm
    type(l.screen, SIZE, '20')
    const closing = l.close(actor)
    await settle()
    mock.timers.tick(LIMIT - 1)
    await settle()
    assert.deepEqual([l.open, l.questions], [true, []])
    mock.timers.tick(1)
    await settle()
    mock.timers.tick(CORE_LIMIT) // whoever still waits gives up
    return { l, result: await closing }
  }

  test('the limit is shorter than the core\'s', () => { assert.ok(LIMIT < CORE_LIMIT) })

  test('a save with no answer: asks; Cancelar keeps the pane, and asking again writes nothing again', async () => {
    const { l, result } = await late()
    assert.equal(result.stop?.reason, 'cancelled')
    assert.deepEqual([l.open, l.questions[0]!.guides[0]!.labels, l.notices], [true, ['salvando: Tamanho'], []])
    assert.deepEqual(pending(l.screen).map(i => [i.label, i.movable]), [['salvando: Tamanho', false]])
    const again = l.close()
    await settle()
    mock.timers.tick(LIMIT)
    assert.equal((await again).stop?.reason, 'cancelled')
    assert.deepEqual([l.questions.length, house.calls.length], [2, 1])
  })

  for (const how of ['ok', 'refuse', 'fail'] as const) {
    test(`a save with no answer, discarded: it closes, and the late answer (${how}) does nothing`, async () => {
      const { l, result } = await late(true)
      assert.equal(result.ok, true)
      assert.deepEqual([l.open, l.questions.length], [false, 1])
      const all = mock.method(l.screen as unknown as { refresh(): Promise<void> }, 'refresh')
      await house.calls[0]![how]()
      mock.timers.tick(CORE_LIMIT)
      assert.deepEqual([house.calls.length, pending(l.screen), error(l.screen, SIZE), all.mock.callCount()], [1, [], '', 0])
    })

    test(`a save with no answer, Cancelar, then the answer (${how}): nothing is lost`, async () => {
      const { l } = await late()
      await house.calls[0]![how]()
      assert.equal(text(l.screen, SIZE), '20')
      assert.deepEqual([labels(l.screen), error(l.screen, SIZE) !== ''], how === 'ok' ? [[], false] : [['não salvo: Tamanho'], true])
      mock.timers.tick(CORE_LIMIT)
      assert.equal(house.calls.length, 1)
    })

    test(`a save with no answer, Cancelar, a newer text, then the answer (${how}): the newer text stays`, async () => {
      const { l } = await late()
      type(l.screen, SIZE, '30')
      await house.calls[0]![how]()
      assert.deepEqual([text(l.screen, SIZE), error(l.screen, SIZE), labels(l.screen)], ['30', '', ['não salvo: Tamanho']])
      mock.timers.tick(DEADLINE)
      assert.deepEqual(house.sent, [`${SIZE}=20`, `${SIZE}=30`])
    })
  }

  for (const actor of ['agent', 'remote'] as const) {
    test(`a save with no answer: the ${actor} is refused with what is in progress, with no question`, async () => {
      const { l, result } = await late(true, actor)
      assert.equal(result.stop?.reason, 'unsaved')
      assert.match(result.stop!.message, /salvando: Tamanho/)
      assert.deepEqual([l.open, l.questions], [true, []])
    })
  }

  test('one answers and begins another, and one never does: the same 3 s for all', async () => {
    const l = new Leaving(await house.open())
    type(l.screen, SIZE, '20')
    control(l.screen, FLAG).click()
    const closing = l.close()
    await settle()
    mock.timers.tick(2_000)
    await house.calls[0]!.ok()
    reset(l.screen, MODE)
    await settle()
    mock.timers.tick(999)
    await settle()
    assert.equal(l.questions.length, 0)
    mock.timers.tick(1)
    await settle()
    assert.deepEqual(l.questions[0]?.guides[0]!.labels, ['salvando: Tamanho', 'restaurando: Modo'])
    assert.equal((await closing).stop?.reason, 'cancelled')
  })

  test('an answer just before the limit: closes with no question', async () => {
    const l = new Leaving(await house.open())
    type(l.screen, SIZE, '20')
    const closing = l.close()
    await settle()
    mock.timers.tick(LIMIT - 1)
    await house.calls[0]!.ok()
    assert.equal((await closing).ok, true)
    assert.deepEqual([l.open, l.questions], [false, []])
  })

  test('moved with an invalid text: it is there, with no question, and nothing is saved', async () => {
    const l = new Leaving(await house.open())
    const before = l.screen
    type(l.screen, SIZE, '999')
    assert.equal((await l.move()).ok, true)
    await settle()
    assert.notEqual(l.screen, before)
    assert.deepEqual([text(l.screen, SIZE), labels(l.screen)], ['999', ['não salvo: Tamanho']])
    mock.timers.tick(DEADLINE)
    assert.deepEqual([house.sent, l.questions], [[], []])
    l.screen.dispose()
  })
})
