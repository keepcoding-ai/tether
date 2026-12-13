// What a shortcuts screen would lose if it went away (extensions/keybindings-screen/panel.ts): the recording dialog with a
// key combination typed, or "Onde vale" changed. The real screen runs on a stand-in page (support/keybindings-dom.ts) with a
// stand-in table: nothing reads or writes a real keybindings.json. Read as the core reads it (app/renderer/pane-work.ts).
// The first group is what was wrong before the screen answered; the rest is what it answers and how it behaves.
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { PaneLeave, type LeaveActor, type LeaveAnswer, type LeaveNotice, type LeaveQuestion, type LeaveResult, type LeaveView, type MoveUnit } from '../../app/renderer/pane-leave.ts'
import { captureWork, readPending, restoreWork, workOf, type PendingItem } from '../../app/renderer/pane-work.ts'
import {
  ALPHA, bind, BETA, cancelButton, cap, dialogOpen, GAMMA, KeysHouse, list, loadKeybindings, okButton, openDialog, page, plain, press,
  pressPlain, settle, veil, whereButton, type Screen,
} from './support/keybindings-dom.ts'

const X = 'Ctrl+Alt+X'
const LABEL_ALPHA = 'atalho não atribuído: Comando Alfa'

let house: KeysHouse
before(loadKeybindings)
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  page.body.replaceChildren()
  page.activeElement = null
  house = new KeysHouse()
  house.start()
})
afterEach(() => { house.end(); mock.timers.reset() })

const pending = (s: Screen): readonly PendingItem[] => {
  const p = readPending('content', s)
  if (p === 'unknown') throw new Error('the screen did not answer')
  return p
}
const labels = (s: Screen): string[] => pending(s).map(i => i.label)
const capture = (s: Screen): unknown => captureWork(workOf('content', s), pending(s))?.value
const restore = (s: Screen, draft: unknown): boolean => restoreWork(workOf('content', s), draft)
const keys = (s: Screen): string | undefined => s.snapshot().dialog?.keys
const enter = (s: Screen, over: Record<string, unknown> = {}): void => { cap(s)!.fire('keydown', plain('Enter', over)) }
const escape = (s: Screen): void => { cap(s)!.fire('keydown', plain('Escape')) }
const backspace = (s: Screen): void => { cap(s)!.fire('keydown', plain('Backspace')) }
const codesOf = (command: string): string[] => house.lastApplied!.filter(b => b.command === command).map(b => b.keys[0]!.code).sort()
/** The screen with the dialog of the second key of Alfa open and X typed. */
const typed = async (): Promise<Screen> => {
  const s = await house.open()
  openDialog(s, ALPHA, 'edit', 1)
  press(s, 'KeyX')
  return s
}
/** A draft taken from a screen that is gone: Alfa's second key, X typed, "Nota" changed. */
const draftOfGone = async (): Promise<unknown> => {
  const s = await typed()
  whereButton(s, 'note').click()
  const draft = capture(s)
  house.gone(s)
  return draft
}

describe('keybindings work: what was wrong', () => {
  test('a binding is replaced by what it is, not by its place in the list', async () => {
    const s = await typed()
    house.change([bind(ALPHA, 'Digit2'), bind(ALPHA, 'Digit1'), bind(BETA, 'Digit3')])
    enter(s)
    assert.deepEqual(codesOf(ALPHA), ['Digit1', 'KeyX'])
  })

  test('a table that changed under the dialog is not written as it was shown: the dialog says what it will do', async () => {
    const s = await typed()
    house.change([...house.bindings, bind(BETA, 'KeyX')])
    enter(s)
    assert.equal(house.applied.length, 0)
    assert.equal(dialogOpen(s), true)
    assert.match(s.snapshot().dialog!.conflict, /Comando Beta/)
    assert.match(okButton(s)!.textContent, /Comando Beta/)
    enter(s)
    assert.deepEqual(codesOf(BETA), ['Digit3'])
  })

  test('a table read again with the dialog open: the conflict is the one of now, and the keys stay', async () => {
    const s = await typed()
    assert.equal(s.snapshot().dialog!.conflict, '')
    house.change([...house.bindings, bind(GAMMA, 'KeyX')])
    house.fileChanged()
    assert.match(s.snapshot().dialog!.conflict, /Comando Gama/)
    assert.match(okButton(s)!.textContent, /Comando Gama/)
    assert.equal(keys(s), X)
  })

  test('a table that another screen applied reaches this dialog, with no file read', async () => {
    const a = await house.open()
    const b = await house.open()
    openDialog(b, BETA)
    press(b, 'KeyX')
    openDialog(a, GAMMA)
    press(a, 'KeyX')
    enter(a)
    assert.equal(house.applied.length, 1)
    assert.match(b.snapshot().dialog!.conflict, /Comando Gama/)
    assert.equal(keys(b), X)
  })

  for (const how of ['the record command', 'a row', 'restore all'] as const) {
    test(`${how} does not take the combination typed; the dialog stays and gets the focus`, async () => {
      const s = await typed()
      page.activeElement = null
      if (how === 'the record command') house.commandRuns.get('keybindings.record')!()
      else if (how === 'a row') openDialog(s, BETA)
      else s.element.querySelector('[data-act="reset-all"]')!.click()
      assert.equal(keys(s), X)
      assert.equal(s.snapshot().dialog!.command, ALPHA)
      assert.equal(page.activeElement, cap(s))
    })
  }

  test('with nothing typed, another dialog takes the place of the open one, as before', async () => {
    const s = await house.open()
    openDialog(s, ALPHA)
    openDialog(s, BETA)
    assert.equal(s.snapshot().dialog!.command, BETA)
    s.element.querySelector('[data-act="reset-all"]')!.click()
    assert.equal(s.snapshot().dialog, undefined)
    assert.match(veil(s).textContent, /Restaurar todos os padrões/)
  })

  test('the keys do not act on the list under the dialog', async () => {
    const s = await typed()
    pressPlain(list(s), 'Delete')
    pressPlain(list(s), 'Enter')
    pressPlain(s.element.querySelector('.kb-q')!, 'ArrowDown')
    assert.deepEqual([house.applied.length, keys(s), s.snapshot().dialog!.command], [0, X, ALPHA])
  })

  test('a held Enter never confirms in the field', async () => {
    const s = await typed()
    enter(s, { repeat: true })
    assert.deepEqual([house.applied.length, dialogOpen(s), keys(s)], [0, true, X])
  })

  test('a held Enter never confirms on the button', async () => {
    const s = await typed()
    pressPlain(okButton(s)!, 'Enter', { repeat: true })
    assert.deepEqual([house.applied.length, dialogOpen(s), keys(s)], [0, true, X])
  })

  test('a new Enter confirms in the field', async () => {
    const s = await typed()
    enter(s)
    assert.equal(house.applied.length, 1)
    assert.equal(dialogOpen(s), false)
  })

  // The stand-in page does not click a button on Enter, as a browser does, so this one is the screen's own handler.
  test('a new Enter confirms on the button', async () => {
    const s = await typed()
    pressPlain(okButton(s)!, 'Enter')
    assert.equal(house.applied.length, 1)
  })

  test('Space on the button does not confirm; the click that follows it does; Esc cancels', async () => {
    const s = await typed()
    pressPlain(okButton(s)!, ' ')
    assert.equal(house.applied.length, 0)
    okButton(s)!.click()
    assert.equal(house.applied.length, 1)
    const t = await typed()
    escape(t)
    assert.deepEqual([house.applied.length, dialogOpen(t)], [1, false])
  })

  test('the dialog opened and kept by the activation: the field has the keyboard, not the list', async () => {
    const s = await typed()
    list(s).focus()
    s.focus()
    assert.equal(page.activeElement, cap(s))
  })

  test('nothing is written, drawn or opened by a dialog of a screen that is gone', async () => {
    const s = await typed()
    const field = cap(s)!
    const ok = okButton(s)!
    const cancel = cancelButton(s)!
    const note = whereButton(s, 'note')
    house.gone(s)
    field.fire('keydown', plain('Enter'))
    pressPlain(ok, 'Enter')
    ok.click()
    note.click()
    cancel.click()
    s.refresh()
    assert.deepEqual([house.applied.length, house.writes], [0, 0])
    const t = await house.open()
    house.gone(t)
    t.recordSelected()
    assert.equal(dialogOpen(t), false)
  })
})

describe('keybindings work: what is pending', () => {
  test('the type declares it, and the instance itself answers, before its init too', async () => {
    assert.equal(house.type.work, 'content')
    const raw = house.type.create()
    assert.deepEqual(readPending(house.type.work, raw), [])
    const a = await house.open()
    const b = await house.open()
    openDialog(a, ALPHA, 'add')
    press(a, 'KeyX')
    assert.deepEqual([labels(a), labels(b)], [[LABEL_ALPHA], []])
    raw.dispose()
  })

  test('an open dialog with nothing changed, search, search by keys, selection and the reset question are nothing', async () => {
    const s = await house.open()
    const q = s.element.querySelector('.kb-q')!
    q.value = 'alfa'
    q.fire('input')
    pressPlain(list(s), 'ArrowDown')
    assert.deepEqual([pending(s), capture(s)], [[], undefined])
    s.element.querySelector('.kb-rec')!.click()
    s.element.querySelector('.kb-live')!.fire('keydown', plain('KeyX', { ctrlKey: true }))
    assert.deepEqual([pending(s), capture(s)], [[], undefined])
    s.element.querySelector('.kb-rec')!.click()
    openDialog(s, ALPHA)
    assert.deepEqual([pending(s), capture(s)], [[], undefined])
    s.element.querySelector('[data-act="reset-all"]')!.click()
    assert.deepEqual([pending(s), capture(s)], [[], undefined])
  })

  test('a combination typed into a dialog is pending, and typed away it is nothing again', async () => {
    const s = await house.open()
    openDialog(s, GAMMA, 'add')
    press(s, 'KeyX')
    assert.deepEqual(pending(s).map(i => [i.label, i.movable, i.mustSave]), [[ 'atalho não atribuído: Comando Gama', true, undefined]])
    backspace(s)
    assert.deepEqual([pending(s), capture(s)], [[], undefined])
  })

  test('editing: the same keys on the same places is nothing; other keys, or other places, are pending', async () => {
    const s = await house.open()
    openDialog(s, ALPHA, 'edit', 0)
    press(s, 'Digit1')
    assert.deepEqual(pending(s), [])
    whereButton(s, 'terminal').click()
    assert.deepEqual(labels(s), [LABEL_ALPHA])
    whereButton(s, 'terminal').click()
    assert.deepEqual(pending(s), [])
    press(s, 'KeyX')
    assert.deepEqual(labels(s), [LABEL_ALPHA])
    backspace(s)
    assert.deepEqual(pending(s), [])
  })

  test('"Onde vale" changed alone is pending, and back to what it was is nothing', async () => {
    const s = await house.open()
    openDialog(s, ALPHA, 'edit', 0)
    whereButton(s, 'note').click()
    assert.deepEqual(labels(s), [LABEL_ALPHA])
    whereButton(s, 'note').click()
    assert.deepEqual(pending(s), [])
    openDialog(s, GAMMA, 'add')
    whereButton(s, 'note').click()
    assert.deepEqual(labels(s), ['atalho não atribuído: Comando Gama'])
    whereButton(s, 'note').click()
    assert.deepEqual(pending(s), [])
  })

  test('"Onde vale" filled in by the key alone is nothing', async () => {
    const s = await house.open()
    openDialog(s, GAMMA, 'add')
    press(s, 'KeyJ', { altKey: false })
    assert.deepEqual(s.snapshot().dialog!.where, ['window', 'note'])
    backspace(s)
    assert.deepEqual([s.snapshot().dialog!.where, pending(s), capture(s)], [['window', 'note'], [], undefined])
  })

  test('each change has another id, and neither ids nor labels carry keys or places; nothing is logged', async () => {
    const logs = ['log', 'info', 'warn', 'error', 'debug'].map(name => mock.method(console, name as 'log', () => {}))
    const s = await house.open()
    openDialog(s, ALPHA, 'edit', 1)
    const seen: string[] = []
    const strings: string[] = []
    const look = (): void => { const [i] = pending(s); if (i) { seen.push(i.id); strings.push(i.id, i.label) } }
    press(s, 'KeyX'); look()
    press(s, 'KeyY'); look()
    press(s, 'KeyY'); look()
    whereButton(s, 'terminal').click(); look()
    backspace(s); look()
    assert.equal(new Set(seen).size, seen.length)
    assert.ok(seen.length >= 4)
    for (const text of strings) assert.doesNotMatch(text, /Key|Digit|Ctrl|Alt|Shift|window|terminal|note|Janela|Terminal|Nota|\bX\b|\bY\b/)
    assert.equal(typeof (s as unknown as { toJSON?: unknown }).toJSON, 'undefined')
    assert.deepEqual(logs.map(l => l.mock.callCount()), [0, 0, 0, 0, 0])
  })

  test('closing the dialog, by Cancelar, by Esc or by Atribuir, leaves nothing pending', async () => {
    const s = await typed()
    cancelButton(s)!.click()
    assert.deepEqual(pending(s), [])
    openDialog(s, ALPHA, 'add')
    press(s, 'KeyX')
    escape(s)
    assert.deepEqual(pending(s), [])
    openDialog(s, ALPHA, 'add')
    press(s, 'KeyX')
    enter(s)
    assert.deepEqual([pending(s), capture(s)], [[], undefined])
  })

  test('a screen that is gone has nothing pending and nothing to take', async () => {
    const s = await typed()
    house.gone(s)
    assert.deepEqual([pending(s), capture(s), restore(s, undefined)], [[], undefined, false])
  })
})

describe('keybindings work: the reset question', () => {
  const ask = async (): Promise<Screen> => {
    const s = await house.open()
    s.element.querySelector('[data-act="reset-all"]')!.click()
    return s
  }

  test('a held Enter never restores; a new one does; Esc and Cancelar do not', async () => {
    const s = await ask()
    const ok = okButton(s)!
    pressPlain(ok, 'Enter', { repeat: true })
    pressPlain(veil(s), 'Enter', { repeat: true })
    assert.deepEqual([house.applied.length, dialogOpen(s)], [0, true])
    pressPlain(veil(s), 'Escape')
    assert.deepEqual([house.applied.length, dialogOpen(s)], [0, false])
    const t = await ask()
    cancelButton(t)!.click()
    assert.deepEqual([house.applied.length, dialogOpen(t)], [0, false])
    const u = await ask()
    pressPlain(cancelButton(u)!, 'Enter')
    assert.deepEqual([house.applied.length, dialogOpen(u)], [0, false])
    const w = await ask()
    pressPlain(okButton(w)!, 'Enter')
    assert.deepEqual([house.applied.length, dialogOpen(w)], [1, false])
  })

  test('with the question open, activation gives the keyboard to its button', async () => {
    const s = await ask()
    list(s).focus()
    s.focus()
    assert.equal(page.activeElement, okButton(s))
  })
})

describe('keybindings work: the writing is not the tab\'s', () => {
  test('after Atribuir nothing is pending, whatever happens to the screen; the table is already in force', async () => {
    const s = await typed()
    enter(s)
    assert.deepEqual([pending(s), house.writes, house.applied.length], [[], 1, 1])
    house.gone(s)
    assert.equal(house.writes, 1)
  })

  test('a write that fails is only told to the console; the table in force keeps the keys', async () => {
    const errors = mock.method(console, 'error', () => {})
    house.writeFails = true
    const s = await typed()
    enter(s)
    await settle()
    assert.deepEqual(errors.mock.calls.map(c => c.arguments), [['keybindings.json: falhou']])
    assert.deepEqual([pending(s), codesOf(ALPHA)], [[], ['Digit1', 'KeyX']])
  })
})

describe('keybindings work: commit', () => {
  test('the shortcut it replaces is not found any more: nothing is written, the keys stay, and it says why', async () => {
    const s = await typed()
    house.change([bind(ALPHA, 'Digit1'), bind(BETA, 'Digit3')])
    house.fileChanged()
    assert.match(s.snapshot().dialog!.note ?? '', /mudou/)
    enter(s)
    enter(s)
    assert.deepEqual([house.applied.length, dialogOpen(s), keys(s), labels(s)], [0, true, X, [LABEL_ALPHA]])
  })

  test('two shortcuts that look the same: in doubt nothing is written', async () => {
    const s = await typed()
    house.change([bind(ALPHA, 'Digit2'), bind(ALPHA, 'Digit2'), bind(BETA, 'Digit3')])
    enter(s)
    assert.deepEqual([house.applied.length, dialogOpen(s), keys(s)], [0, true, X])
  })

  test('adding does not use the place of any row', async () => {
    const s = await house.open()
    openDialog(s, ALPHA, 'add')
    press(s, 'KeyX')
    house.change([bind(ALPHA, 'Digit2'), bind(BETA, 'Digit3')])
    enter(s)
    assert.deepEqual(codesOf(ALPHA), ['Digit2', 'KeyX'])
  })

  test('the table does not take it: the dialog stays with the keys and says so, and a change clears the notice', async () => {
    const s = await typed()
    house.applyThrows = true
    enter(s)
    assert.deepEqual([dialogOpen(s), keys(s), labels(s)], [true, X, [LABEL_ALPHA]])
    assert.match(s.snapshot().dialog!.note, /Não foi possível/)
    house.applyThrows = false
    press(s, 'KeyY')
    assert.equal(s.snapshot().dialog!.note, '')
    enter(s)
    assert.equal(house.applied.length, 1)
  })

  test('a change that touches nothing of the dialog does not stop it', async () => {
    const s = await typed()
    house.change([...house.bindings, bind(GAMMA, 'KeyZ')])
    house.fileChanged()
    enter(s)
    assert.deepEqual(codesOf(ALPHA), ['Digit1', 'KeyX'])
  })
})

describe('keybindings work: restore', () => {
  test('it gives the dialog back with the keys, the places and the shortcut it replaces, writes nothing and takes no focus', async () => {
    const draft = await draftOfGone()
    const s = await house.open()
    page.activeElement = null
    assert.equal(restore(s, draft), true)
    assert.deepEqual([s.snapshot().dialog!.command, keys(s), s.snapshot().dialog!.where], [ALPHA, X, ['window', 'note']])
    assert.deepEqual([labels(s), capture(s) !== undefined, page.activeElement], [[LABEL_ALPHA], true, null])
    assert.deepEqual([house.applied.length, house.writes], [0, 0])
    enter(s)
    assert.deepEqual(codesOf(ALPHA), ['Digit1', 'KeyX'])
    assert.deepEqual(house.lastApplied!.find(b => b.keys[0]!.code === 'KeyX')!.where, ['window', 'note'])
  })

  test('the keyboard goes to the field only when the screen is activated; the keys do not act on the list meanwhile', async () => {
    const draft = await draftOfGone()
    const s = await house.open()
    restore(s, draft)
    list(s).focus()
    pressPlain(list(s), 'Delete')
    pressPlain(list(s), 'Enter')
    assert.deepEqual([house.applied.length, keys(s)], [0, X])
    s.focus()
    assert.equal(page.activeElement, cap(s))
  })

  test('the draft is a copy: what is typed afterwards in the first screen is not in it', async () => {
    const s = await typed()
    const draft = capture(s)
    press(s, 'KeyY')
    const t = await house.open()
    assert.equal(restore(t, draft), true)
    assert.equal(keys(t), X)
  })

  test('the same draft does not come back twice', async () => {
    const draft = await draftOfGone()
    const a = await house.open()
    assert.equal(restore(a, draft), true)
    assert.equal(restore(a, draft), false)
    escape(a)
    assert.equal(restore(a, draft), false)
    const b = await house.open()
    assert.deepEqual([restore(b, draft), dialogOpen(b)], [false, false])
  })

  test('another dialog open, even one with nothing typed or the reset question: false, and nothing changes', async () => {
    const draft = await draftOfGone()
    const s = await house.open()
    openDialog(s, BETA)
    assert.equal(restore(s, draft), false)
    assert.deepEqual([s.snapshot().dialog!.command, keys(s)], [BETA, ''])
    escape(s)
    s.element.querySelector('[data-act="reset-all"]')!.click()
    const before = veil(s).textContent
    assert.equal(restore(s, draft), false)
    assert.deepEqual([veil(s).textContent, s.snapshot().dialog], [before, undefined])
    cancelButton(s)!.click()
    assert.equal(restore(s, draft), true)
  })

  test('a dialog with something typed keeps it: false', async () => {
    const draft = await draftOfGone()
    const s = await house.open()
    openDialog(s, GAMMA, 'add')
    press(s, 'KeyZ')
    assert.equal(restore(s, draft), false)
    assert.deepEqual([s.snapshot().dialog!.command, keys(s)], [GAMMA, 'Ctrl+Alt+Z'])
  })

  test('the command is gone, or the list of commands has not loaded: false, and nothing opens', async () => {
    const draft = await draftOfGone()
    const s = await house.open()
    house.commands = house.commands.filter(c => c.id !== ALPHA)
    assert.deepEqual([restore(s, draft), dialogOpen(s)], [false, false])
    house.commands = []
    assert.deepEqual([restore(s, draft), dialogOpen(s)], [false, false])
    house.commands = [{ id: ALPHA, title: 'Comando Alfa', group: 'App' }]
    assert.equal(restore(s, draft), true)
  })

  test('the shortcut it replaces is not found, or is in doubt: false', async () => {
    const draft = await draftOfGone()
    const s = await house.open()
    house.change([bind(ALPHA, 'Digit1'), bind(BETA, 'Digit3')])
    assert.deepEqual([restore(s, draft), dialogOpen(s)], [false, false])
    house.change([bind(ALPHA, 'Digit2'), bind(ALPHA, 'Digit2')])
    assert.deepEqual([restore(s, draft), dialogOpen(s)], [false, false])
    house.change([bind(ALPHA, 'Digit1', ['window', 'note']), bind(ALPHA, 'Digit2', ['note'])])
    assert.deepEqual([restore(s, draft), dialogOpen(s)], [false, false])
  })

  test('the table of now is what counts: the shortcut moved in the list is still found, and the conflict is the one of now', async () => {
    const draft = await draftOfGone()
    const s = await house.open()
    house.change([bind(ALPHA, 'Digit2'), bind(ALPHA, 'Digit1'), bind(BETA, 'Digit3'), bind(GAMMA, 'KeyX')])
    assert.equal(restore(s, draft), true)
    assert.match(s.snapshot().dialog!.conflict, /Comando Gama/)
    assert.match(okButton(s)!.textContent, /Comando Gama/)
    enter(s)
    assert.deepEqual(codesOf(ALPHA), ['Digit1', 'KeyX'])
    assert.deepEqual(codesOf(GAMMA), [])
  })

  test('adding comes back as adding', async () => {
    const s = await house.open()
    openDialog(s, GAMMA, 'add')
    press(s, 'KeyX')
    const draft = capture(s)
    house.gone(s)
    const t = await house.open()
    assert.equal(restore(t, draft), true)
    enter(t)
    assert.deepEqual(codesOf(GAMMA), ['KeyX'])
  })

  test('before its init it takes the dialog too, and after the dispose it takes nothing', async () => {
    const draft = await draftOfGone()
    const raw = house.type.create()
    assert.equal(restoreWork(workOf('content', raw), draft), true)
    assert.deepEqual([dialogOpen(raw), raw.snapshot().dialog!.command, labels(raw)], [true, ALPHA, [LABEL_ALPHA]])
    raw.dispose()
    const again = await draftOfGone()
    const gone = await house.open()
    house.gone(gone)
    assert.equal(restore(gone, again), false)
  })

  test('not a draft of this screen: false', async () => {
    const s = await house.open()
    for (const bad of [undefined, null, {}, 'x', { command: ALPHA }]) assert.equal(restore(s, bad), false)
    assert.equal(dialogOpen(s), false)
  })
})

/** The real PaneLeave over real screens; the rest is a stand-in. */
class Leaving {
  readonly screens = new Map<string, Screen>()
  questions: LeaveQuestion[] = []
  notices: LeaveNotice[] = []
  confirm: LeaveAnswer = false
  readonly leave = new PaneLeave({
    view: (id): LeaveView | undefined => { const s = this.screens.get(id); return s ? { id, title: 'Atalhos de teclado', instance: s, work: house.type.work } : undefined },
    isPinned: () => false,
    ask: async q => { this.questions.push(q); return this.confirm },
    notify: n => { this.notices.push(n) },
    remove: v => { this.take(v.id) },
    hooks: [],
    timer: (ms, fn) => { const t = setTimeout(fn, ms); return () => { clearTimeout(t) } },
  })

  async add(id: string): Promise<Screen> {
    const s = await house.open()
    this.screens.set(id, s)
    return s
  }

  take(id: string): void {
    const s = this.screens.get(id)
    if (s) house.gone(s)
    this.screens.delete(id)
  }

  build(id: string): void { this.screens.set(id, house.make()) }

  close(ids: string[], actor: LeaveActor = 'person'): Promise<LeaveResult> { return this.leave.close({ actor, panes: () => ids }) }

  move(id: string, add: () => void = () => { this.build(id) }): Promise<LeaveResult> {
    const unit: MoveUnit = { ids: [id], remove: () => { this.take(id) }, add, back: () => { this.build(id) } }
    return this.leave.move({ actor: 'person', units: () => [unit] })
  }
}

describe('keybindings work: closing and moving for real', () => {
  test('a combination typed: "Salvar e fechar" is her Atribuir, then it closes', async () => {
    const l = new Leaving()
    const s = await l.add('p')
    openDialog(s, ALPHA, 'edit', 1)
    press(s, 'KeyX')
    l.confirm = 'save'
    assert.equal((await l.close(['p'])).ok, true)
    assert.deepEqual(l.questions.map(q => q.save), ['Salvar e fechar'])
    assert.deepEqual([l.screens.size, house.applied.length, codesOf(ALPHA)], [0, 1, ['Digit1', 'KeyX']])
  })

  test('a combination another command uses: not offered (she confirms that in the dialog), nothing written', async () => {
    const l = new Leaving()
    const s = await l.add('p')
    openDialog(s, ALPHA, 'edit', 1)
    press(s, 'Digit3')
    l.confirm = 'save'
    assert.equal((await l.close(['p'])).stop?.reason, 'cancelled')
    assert.equal(l.questions[0]!.save, undefined)
    assert.deepEqual([l.screens.get('p'), house.applied.length, dialogOpen(s)], [s, 0, true])
  })

  test('the table does not take it: the screen stays with the keys, and is told', async () => {
    const l = new Leaving()
    const s = await l.add('p')
    openDialog(s, ALPHA, 'edit', 1)
    press(s, 'KeyX')
    house.applyThrows = true
    l.confirm = 'save'
    const result = await l.close(['p'])
    assert.deepEqual([result.stop?.reason, result.stop?.step], ['unsaved', 'save'])
    assert.deepEqual([l.screens.get('p'), keys(s)], [s, X])
    assert.deepEqual(l.notices.map(n => n.message), [`Não deu para salvar: ${LABEL_ALPHA}. A guia continua aberta.`])
  })

  test('nothing changed: closes with no question', async () => {
    const l = new Leaving()
    const s = await l.add('p')
    openDialog(s, ALPHA)
    assert.equal((await l.close(['p'])).ok, true)
    assert.deepEqual([l.screens.size, l.questions], [0, []])
  })

  test('a combination typed: asks; Cancelar keeps the dialog and the keys, and discarding closes', async () => {
    const l = new Leaving()
    const s = await l.add('p')
    openDialog(s, ALPHA, 'edit', 1)
    press(s, 'KeyX')
    assert.equal((await l.close(['p'])).stop?.reason, 'cancelled')
    assert.deepEqual([l.screens.get('p'), keys(s), l.questions[0]!.guides[0]!.labels], [s, X, [LABEL_ALPHA]])
    l.confirm = true
    assert.equal((await l.close(['p'])).ok, true)
    assert.deepEqual([l.screens.size, house.applied.length, house.writes], [0, 0, 0])
  })

  for (const actor of ['agent', 'remote'] as const) {
    test(`the ${actor} is refused with no question`, async () => {
      const l = new Leaving()
      const s = await l.add('p')
      openDialog(s, ALPHA, 'add')
      press(s, 'KeyX')
      const result = await l.close(['p'], actor)
      assert.equal(result.stop?.reason, 'unsaved')
      assert.match(result.stop!.message, /atalho não atribuído: Comando Alfa/)
      assert.deepEqual([l.screens.get('p'), l.questions, keys(s)], [s, [], X])
    })
  }

  test('moved: the dialog is open again where it went, with no question and nothing written', async () => {
    const l = new Leaving()
    const s = await l.add('p')
    openDialog(s, ALPHA, 'edit', 1)
    press(s, 'KeyX')
    whereButton(s, 'note').click()
    assert.equal((await l.move('p')).ok, true)
    const there = l.screens.get('p')!
    assert.notEqual(there, s)
    assert.deepEqual([there.snapshot().dialog!.command, keys(there), there.snapshot().dialog!.where, labels(there)], [ALPHA, X, ['window', 'note'], [LABEL_ALPHA]])
    assert.deepEqual([l.questions, house.applied.length, house.writes], [[], 0, 0])
    enter(there)
    assert.deepEqual(codesOf(ALPHA), ['Digit1', 'KeyX'])
  })

  test('moved with nothing changed: nothing to give back', async () => {
    const l = new Leaving()
    const s = await l.add('p')
    openDialog(s, ALPHA)
    assert.equal((await l.move('p')).ok, true)
    assert.deepEqual([dialogOpen(l.screens.get('p')!), l.notices], [false, []])
  })

  test('the destination fails: the dialog comes back where it was, and the person is told', async () => {
    const l = new Leaving()
    const s = await l.add('p')
    openDialog(s, ALPHA, 'edit', 1)
    press(s, 'KeyX')
    const result = await l.move('p', () => { throw new Error('no destination') })
    assert.equal(result.ok, false)
    const back = l.screens.get('p')!
    assert.notEqual(back, s)
    assert.deepEqual([keys(back), labels(back), house.applied.length], [X, [LABEL_ALPHA], 0])
  })

  test('two screens each answer for themselves', async () => {
    const l = new Leaving()
    const a = await l.add('a')
    const b = await l.add('b')
    openDialog(a, ALPHA, 'edit', 1)
    press(a, 'KeyX')
    openDialog(b, BETA)
    assert.deepEqual([labels(a), pending(b)], [[LABEL_ALPHA], []])
    assert.equal((await l.close(['b'])).ok, true)
    assert.deepEqual([l.questions, [...l.screens.keys()], keys(a)], [[], ['a'], X])
    const c = await l.add('c')
    openDialog(c, GAMMA, 'add')
    press(c, 'KeyZ')
    assert.equal((await l.close(['a'])).stop?.reason, 'cancelled')
    assert.deepEqual(l.questions[0]!.guides.map(g => g.labels), [[LABEL_ALPHA]])
    assert.deepEqual([labels(c), keys(a), keys(c)], [['atalho não atribuído: Comando Gama'], X, 'Ctrl+Alt+Z'])
  })

  /** What makes the dialog impossible to open again, and what puts it right. */
  const breaks: Array<[string, () => void, () => void]> = [
    ['the shortcut it replaces is gone', () => { house.change([bind(ALPHA, 'Digit1'), bind(BETA, 'Digit3')]) }, () => { house.change([bind(ALPHA, 'Digit1'), bind(ALPHA, 'Digit2'), bind(BETA, 'Digit3')]) }],
    ['the shortcut it replaces is there twice', () => { house.change([bind(ALPHA, 'Digit2'), bind(ALPHA, 'Digit2')]) }, () => { house.change([bind(ALPHA, 'Digit1'), bind(ALPHA, 'Digit2')]) }],
    ['the command is gone', () => { house.commands = house.commands.filter(c => c.id !== ALPHA) }, () => { house.commands = [{ id: ALPHA, title: 'Comando Alfa', group: 'App' }] }],
  ]

  for (const [what, spoil, mend] of breaks) {
    test(`${what}: the dialog is no longer movable, and is again when it is back`, async () => {
      const s = await typed()
      assert.deepEqual(pending(s).map(i => i.movable), [true])
      const id = pending(s)[0]!.id
      spoil()
      assert.deepEqual(pending(s).map(i => [i.label, i.movable, i.id]), [[LABEL_ALPHA, false, id]])
      mend()
      assert.deepEqual(pending(s).map(i => i.movable), [true])
    })

    test(`${what}: a move asks first; Cancelar keeps the dialog and the keys, "Mover mesmo assim" writes nothing`, async () => {
      const l = new Leaving()
      const s = await l.add('p')
      openDialog(s, ALPHA, 'edit', 1)
      press(s, 'KeyX')
      spoil()
      assert.equal((await l.move('p')).stop?.reason, 'cancelled')
      assert.deepEqual([l.questions.map(q => q.kind), l.questions[0]!.guides[0]!.labels, l.screens.get('p'), keys(s)], [['move'], [LABEL_ALPHA], s, X])
      l.confirm = true
      assert.equal((await l.move('p')).ok, true)
      assert.deepEqual([l.questions.length, dialogOpen(l.screens.get('p')!), house.applied.length, house.writes], [2, false, 0, 0])
    })
  }

  test('a move of one screen leaves the other one\'s dialog alone', async () => {
    const l = new Leaving()
    const a = await l.add('a')
    const b = await l.add('b')
    openDialog(a, ALPHA, 'edit', 1)
    press(a, 'KeyX')
    openDialog(b, GAMMA, 'add')
    press(b, 'KeyZ')
    assert.equal((await l.move('a')).ok, true)
    assert.deepEqual([keys(l.screens.get('a')!), keys(b), l.questions], [X, 'Ctrl+Alt+Z', []])
  })
})
