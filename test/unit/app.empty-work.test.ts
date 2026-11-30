// What an empty pane would lose if it went away (app/renderer/empty-panel.ts, read as the core reads it: pane-work.ts): a
// folder the person typed, and the opening of what was picked while the daemon answers. The real pane and the real chooser run
// on a stand-in page (support/empty-dom.ts) against a made-up host: no daemon, no layout file, no folder of the person.
// The first group says what happens today and must hold before and after; the rest is what the pane answers.
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { PaneLeave, type LeaveNotice, type LeaveQuestion, type LeaveResult, type LeaveView, type MoveUnit } from '../../app/renderer/pane-leave.ts'
import { captureWork, readPending, restoreWork, workOf, type PendingItem } from '../../app/renderer/pane-work.ts'
import {
  blankAction, browse, cancelButton, chooserOf, contribute, EmptyHouse, errorText, expand, field, folderText, highlight, highlightKind,
  isBusy, ITEM_CLAUDE, ITEM_SOUL, leaveFolder, loadEmpty, open, openRecents, page, pickRecent, press, search, settle, type, type Pane,
} from './support/empty-dom.ts'

/** A folder of the person: it must never show in an id, a label, a log, a question or an attribute of the pane. */
const TYPED = 'D:\\segredo\\pessoal'
const OTHER = 'D:\\outra\\pasta'
const BASE = 'D:\\inicial'
const REMEMBERED = 'D:\\lembrada'
const FILL = 'abertura em andamento'
const FOLDER = 'pasta digitada'

const NOTE = {
  groups: [{ id: 'note', label: 'Nota', icon: 'note-pencil' }],
  items: [{ id: 'note-new', group: 'note', name: 'Nova nota', hint: 'arquivo novo', icon: 'note-pencil', keywords: ['nota'], button: { verb: 'create', name: 'nota' } }],
}
const REMEMBERING = { options: [{ id: 'project', label: 'Projeto', folder: 'edit' as const }], initial: () => Promise.resolve({ id: 'project', folder: REMEMBERED }), fixedFolder: () => Promise.resolve('D:\\fixa'), configure() {} }
const FIXED = { options: [{ id: 'fixed', label: 'Fixa', folder: 'fixed' as const }], initial: () => Promise.resolve({ id: 'fixed' }), fixedFolder: () => Promise.resolve('D:\\fixa'), configure() {} }

let house: EmptyHouse
let undo: (() => void) | undefined
before(loadEmpty)
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  page.body.replaceChildren()
  page.activeElement = null
  house = new EmptyHouse()
  undo = contribute(NOTE)
})
afterEach(() => { house.end(); undo?.(); mock.timers.reset() })

const pending = (p: Pane): readonly PendingItem[] => {
  const r = readPending('content', p)
  if (r === 'unknown') throw new Error('the pane did not answer')
  return r
}
const labels = (p: Pane): string[] => pending(p).map(i => i.label)
const ids = (p: Pane): string[] => pending(p).map(i => i.id)
const capture = (p: Pane): unknown => captureWork(workOf('content', p), pending(p))?.value
const restore = (p: Pane, draft: unknown): boolean => restoreWork(workOf('content', p), draft)
const leaving = (p: Pane): (() => void) => {
  const work = workOf('content', p)
  if (typeof work?.leaving !== 'function') throw new Error('the pane does not suspend anything')
  return work.leaving()
}
/** Every line written to the console while `fn` runs. */
async function logged(fn: () => Promise<void> | void): Promise<string> {
  const lines: string[] = []
  const names = ['log', 'info', 'warn', 'error', 'debug'] as const
  const saved = names.map(n => console[n])
  for (const n of names) console[n] = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }
  try { await fn() } finally { names.forEach((n, i) => { console[n] = saved[i]! }) }
  return lines.join('\n')
}
/** A pane with a typed folder that was not left yet. */
const typed = async (opts: { cwd?: string } = { cwd: BASE }, text = TYPED): Promise<Pane> => {
  const p = await house.open(opts)
  type(p, text)
  return p
}

// ---------------------------------------------------------------------------------------------------------------------
describe('empty pane today (holds before and after)', () => {
  test('a folder typed and left reaches the layout through the field change', async () => {
    const p = await house.open({ cwd: BASE })
    type(p, TYPED)
    assert.deepEqual(house.changes, [])
    leaveFolder(p)
    assert.deepEqual(house.changes, [TYPED])
    assert.equal(house.layout.get(p.id), TYPED)
  })

  test('a folder typed and not left is not in the layout yet', async () => {
    const p = await house.open({ cwd: BASE })
    type(p, TYPED)
    assert.equal(house.layout.get(p.id), BASE)
    assert.equal(p.cwd, TYPED)
  })

  test('a folder remembered by an item turns `touched` on with nothing typed', async () => {
    house.destinations.set('note-new', REMEMBERING)
    const p = await house.open({ cwd: BASE })
    highlightKind(p, 'note-new')
    await settle()
    assert.equal(p.snapshot().touched, true)
    assert.equal(p.snapshot().folder, REMEMBERED)
  })

  test('the state handed back by the popup is copied as it comes', async () => {
    const p = await house.open({ cwd: BASE })
    p.setState({ query: 'bash', folder: OTHER, touched: true })
    assert.deepEqual([p.snapshot().query, p.snapshot().folder, p.snapshot().touched], ['bash', OTHER, true])
  })

  test('Abrir asks the host once, the button stays busy, and a second Abrir does nothing', async () => {
    const p = await typed()
    open(p)
    assert.equal(house.fills.length, 1)
    assert.equal(house.fills[0]!.cwd, TYPED)
    assert.equal(isBusy(p), true)
    open(p)
    press(p, 'Enter')
    assert.equal(house.fills.length, 1)
    await house.fills[0]!.reply()
    assert.equal(isBusy(p), false)
  })

  test('a refused opening leaves the error and the text on the screen', async () => {
    const p = await typed()
    open(p)
    await house.fills[0]!.reply('A pasta não existe.')
    assert.match(errorText(p), /A pasta não existe/)
    assert.equal(isBusy(p), false)
    assert.equal(folderText(p), TYPED)
  })

  test('a "+" pane has Cancelar and Esc, which ask the host to withdraw it; a laid-out pane has only Esc, to give the keyboard back', async () => {
    const added = await house.open({ origin: 'add', cwd: BASE })
    press(added, 'Escape')
    cancelButton(added)
    const laid = await house.open({ origin: 'layout', cwd: BASE })
    press(laid, 'Escape')
    assert.deepEqual(house.cancels, [`${added.id}:add`, `${added.id}:add`, `${laid.id}:layout`])
  })

  test('Esc first clears the search, then closes the folder list, and only then cancels', async () => {
    const p = await house.open({ origin: 'add', cwd: BASE })
    search(p, 'bash')
    press(p, 'Escape')
    assert.deepEqual([p.snapshot().query, house.cancels.length], ['', 0])
    openRecents(p)
    press(p, 'Escape')
    assert.deepEqual([p.snapshot().recentsOpen, house.cancels.length], [false, 0])
    press(p, 'Escape')
    assert.equal(house.cancels.length, 1)
  })

  test('the blank view has only its button, and Esc there cancels', async () => {
    const p = await house.open({ origin: 'add', blank: true })
    assert.equal(p.snapshot().blank, true)
    blankAction(p)
    p.element.children[0]!.fire('keydown', { key: 'Escape' })
    assert.equal(house.cancels.length, 1)
  })

  test('a rejection of the host while opening ends the busy state and shows an error', async () => {
    const seen: unknown[] = []
    const onRejection = (err: unknown): void => { seen.push(err) }
    process.on('unhandledRejection', onRejection)
    try {
      const p = await typed()
      open(p)
      await house.fills[0]!.fail()
      await settle()
      assert.equal(isBusy(p), false)
      assert.notEqual(errorText(p), '')
      assert.equal(folderText(p), TYPED)
      assert.deepEqual(seen, [])
    } finally { process.off('unhandledRejection', onRejection) }
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('empty pane work: the folder', () => {
  test('nothing typed: nothing pending, in a laid-out pane and in a "+" pane', async () => {
    assert.deepEqual(pending(await house.open({ cwd: BASE })), [])
    assert.deepEqual(pending(await house.open({ origin: 'add' })), [])
  })

  test('a typed folder is one item, movable, with a label that says nothing of the text', async () => {
    const p = await typed()
    assert.deepEqual(pending(p).map(({ label, movable }) => ({ label, movable })), [{ label: FOLDER, movable: true }])
  })

  test('the id changes on every edit and stays while nothing changes', async () => {
    const p = await typed()
    const first = ids(p)
    assert.deepEqual(ids(p), first)
    type(p, `${TYPED}x`)
    assert.notDeepEqual(ids(p), first)
    type(p, TYPED)
    assert.notDeepEqual(ids(p), first, 'the same text typed again is a new edit')
  })

  test('spaces at the ends and an empty text are not something to lose', async () => {
    const p = await house.open({ cwd: BASE })
    type(p, '   ')
    assert.deepEqual(pending(p), [])
    type(p, '')
    assert.deepEqual(pending(p), [])
    type(p, `  ${TYPED}  `)
    assert.equal(pending(p).length, 1)
  })

  test('a text that went back to the first value is not pending', async () => {
    const p = await typed()
    type(p, ` ${BASE} `)
    assert.deepEqual(pending(p), [])
    const q = await house.open({ origin: 'add' })
    type(q, TYPED)
    type(q, '')
    assert.deepEqual(pending(q), [])
  })

  test('the first value is what the field showed: a profile folder counts as one', async () => {
    const p = await house.open({ origin: 'add' })
    highlight(p, ITEM_SOUL)
    assert.equal(folderText(p), 'D:\\do-perfil')
    type(p, 'D:\\do-perfil')
    assert.deepEqual(pending(p), [])
    type(p, OTHER)
    assert.equal(pending(p).length, 1)
  })

  test('the folder suggested by the habits is not pending, before or after it arrives', async () => {
    house.habits.folders = ['D:\\habito']
    house.holdHabits = true
    const p = await house.open({ origin: 'add' })
    assert.deepEqual(pending(p), [])
    await house.answerHabits()
    assert.equal(p.snapshot().folder, 'D:\\habito')
    assert.deepEqual(pending(p), [])
  })

  test('a field cleared by the person is not filled by a late suggestion into something pending', async () => {
    house.habits.folders = ['D:\\habito']
    house.holdHabits = true
    const p = await house.open({ origin: 'add' })
    type(p, TYPED)
    type(p, '')
    await house.answerHabits()
    assert.deepEqual(pending(p), [])
  })

  test('a folder remembered by an item is not pending', async () => {
    house.destinations.set('note-new', REMEMBERING)
    const p = await house.open({ origin: 'add' })
    highlightKind(p, 'note-new')
    await settle()
    assert.equal(p.snapshot().touched, true)
    assert.deepEqual(pending(p), [])
  })

  test('a folder picked from the recent list or from Procurar… is not pending, and wins over what was typed', async () => {
    house.habits.folders = ['D:\\recente']
    const p = await house.open({ origin: 'add' })
    openRecents(p)
    pickRecent(p, 'D:\\recente')
    assert.deepEqual(pending(p), [])
    type(p, TYPED)
    assert.equal(pending(p).length, 1)
    openRecents(p)
    pickRecent(p, 'D:\\recente')
    assert.deepEqual(pending(p), [])
    assert.equal(p.snapshot().folder, 'D:\\recente')
    type(p, TYPED)
    house.picked = OTHER
    browse(p)
    await settle()
    assert.equal(p.snapshot().folder, OTHER)
    assert.deepEqual(pending(p), [])
  })

  test('saving the folder to the layout does not make it less pending', async () => {
    const p = await typed()
    leaveFolder(p)
    assert.deepEqual(house.changes, [TYPED])
    assert.deepEqual(labels(p), [FOLDER])
  })

  test('search, highlight, destination, an open folder list and the blank view are not pending', async () => {
    house.destinations.set('note-new', REMEMBERING)
    const p = await house.open({ origin: 'add', cwd: BASE })
    search(p, 'nota')
    highlightKind(p, 'note-new')
    openRecents(p)
    await settle()
    assert.deepEqual(pending(p), [])
    assert.deepEqual(pending(await house.open({ blank: true })), [])
  })

  test('the typed folder is not in an id, a label, an attribute of the pane or the log', async () => {
    const out = await logged(async () => {
      const p = await typed()
      leaveFolder(p)
      const draft = capture(p)
      const into = await house.open({ cwd: BASE })
      restore(into, draft)
      for (const q of [p, into]) {
        const told = JSON.stringify([pending(q), Object.entries(q.element.dataset)])
        assert.ok(!told.includes('segredo'), told)
      }
    })
    assert.ok(!out.includes('segredo'), out)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('empty pane work: opening what was picked', () => {
  test('from Abrir to the answer it is one item that cannot be moved, and the folder is not also a draft', async () => {
    const p = await typed()
    open(p)
    assert.deepEqual(pending(p).map(({ label, movable }) => ({ label, movable })), [{ label: FILL, movable: false }])
    const first = ids(p)
    type(p, `${TYPED}2`)
    assert.deepEqual(ids(p), first, 'the item stays the same while it lasts')
    await house.fills[0]!.reply()
    assert.equal(house.fills.length, 1)
  })

  test('a refused opening gives the folder back with no moment of an empty answer', async () => {
    const p = await typed()
    open(p)
    const seen: string[][] = []
    house.fills[0]!.answer('A pasta não existe.')
    for (let i = 0; i < 8; i++) { seen.push(labels(p)); await Promise.resolve() }
    await settle()
    assert.ok(seen.every(l => l.length > 0), JSON.stringify(seen))
    assert.deepEqual(labels(p), [FOLDER])
    assert.match(errorText(p), /não existe/)
    assert.equal(folderText(p), TYPED)
  })

  test('a failure of the host gives the folder back and keeps the text and an error on screen', async () => {
    const p = await typed()
    open(p)
    await house.fills[0]!.fail().catch(() => {})
    await settle()
    assert.deepEqual(labels(p), [FOLDER])
    assert.equal(folderText(p), TYPED)
    assert.equal(isBusy(p), false)
  })

  test('two Abrir in a row are one operation, and it ends once', async () => {
    const p = await typed()
    open(p)
    open(p)
    press(p, 'Enter')
    assert.equal(house.fills.length, 1)
    assert.equal(pending(p).length, 1)
    await house.fills[0]!.reply()
    assert.deepEqual(labels(p), [FOLDER])
    open(p)
    assert.deepEqual(labels(p), [FILL])
  })

  test('with nothing typed, only the operation is pending, and it goes away with the answer', async () => {
    const p = await house.open({ cwd: BASE })
    open(p)
    assert.deepEqual(labels(p), [FILL])
    await house.fills[0]!.reply('Deu errado.')
    assert.deepEqual(pending(p), [])
  })

  test('an opening that did not start (no folder) is no operation', async () => {
    const p = await house.open({ origin: 'add' })
    open(p)
    assert.equal(house.fills.length, 0)
    assert.deepEqual(pending(p), [])
  })

  test('nothing of the pending item is movable: no capture, and a restore says no', async () => {
    const p = await typed()
    const draft = capture(p)
    open(p)
    assert.equal(capture(p), undefined)
    assert.equal(restore(p, draft), false)
    assert.deepEqual(labels(p), [FILL])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('empty pane work: capture and restore', () => {
  test('nothing typed: nothing to capture', async () => {
    assert.equal(capture(await house.open({ cwd: BASE })), undefined)
  })

  test('the draft goes to another pane, which shows it, holds it as pending and writes nothing', async () => {
    const from = await typed()
    const draft = capture(from)
    assert.ok(draft)
    house.gone(from)
    const into = await house.open({ cwd: BASE })
    page.activeElement = null
    assert.equal(restore(into, draft), true)
    assert.equal(folderText(into), TYPED)
    assert.deepEqual(labels(into), [FOLDER])
    assert.deepEqual(house.changes, [])
    assert.equal(house.layout.get(into.id), BASE)
    assert.equal(page.activeElement, null, 'the keyboard stays where it was')
    assert.equal(house.fills.length, 0)
    assert.deepEqual(capture(into) !== undefined, true)
  })

  test('the first value travels: a pane rebuilt from the saved folder still sees it as typed', async () => {
    const from = await typed()
    leaveFolder(from)
    const draft = capture(from)
    house.gone(from)
    const into = await house.open({ cwd: TYPED })
    assert.deepEqual(pending(into), [])
    assert.equal(restore(into, draft), true)
    assert.deepEqual(labels(into), [FOLDER])
  })

  test('search, highlight and destination are not touched', async () => {
    house.destinations.set('note-new', REMEMBERING)
    const from = await typed()
    const draft = capture(from)
    const into = await house.open({ cwd: BASE })
    search(into, 'nota')
    highlightKind(into, 'note-new')
    await settle()
    const before = into.snapshot()
    assert.equal(restore(into, draft), true)
    const after = into.snapshot()
    assert.deepEqual([after.query, after.highlight, after.where], [before.query, before.highlight, before.where])
  })

  test('it says no, and changes nothing, in a blank pane, with another folder already typed, with a fixed folder and with a draft that is not one', async () => {
    const from = await typed()
    const draft = capture(from)
    const blank = await house.open({ blank: true })
    assert.equal(restore(blank, draft), false)
    assert.deepEqual(pending(blank), [])

    const busy = await house.open({ cwd: BASE })
    assert.equal(restore(busy, draft), true)
    const other = await typed({ cwd: BASE }, OTHER)
    assert.equal(restore(other, draft), false)
    assert.equal(folderText(other), OTHER)
    assert.deepEqual(labels(other), [FOLDER])

    house.destinations.set('note-new', FIXED)
    const fixed = await house.open({ origin: 'add' })
    highlightKind(fixed, 'note-new')
    await settle()
    assert.equal(restore(fixed, draft), false)
    assert.deepEqual(pending(fixed), [])

    const plain = await house.open({ cwd: BASE })
    for (const bad of [undefined, null, {}, { text: TYPED }, 'texto']) assert.equal(restore(plain, bad), false)
    assert.deepEqual(pending(plain), [])
    assert.deepEqual(house.changes, [])
  })

  test('the same draft does not come back twice', async () => {
    const from = await typed()
    const draft = capture(from)
    const into = await house.open({ cwd: BASE })
    assert.equal(restore(into, draft), true)
    const first = ids(into)
    assert.equal(restore(into, draft), true)
    assert.deepEqual(ids(into), first)
    assert.equal(pending(into).length, 1)
  })

  test('a folder typed again after it came back is the person\'s, and the old draft does not replace it', async () => {
    const from = await typed()
    const draft = capture(from)
    const into = await house.open({ cwd: BASE })
    assert.equal(restore(into, draft), true)
    type(into, OTHER)
    assert.equal(restore(into, draft), false)
    assert.equal(folderText(into), OTHER)
  })

  test('before the chooser exists it says no', async () => {
    const from = await typed()
    const draft = capture(from)
    assert.equal(restore(house.unmounted(), draft), false)
  })

  test('what arrives later does not erase the folder that came back: habits, profiles, a remembered folder, a profile with its own folder', async () => {
    house.habits.folders = ['D:\\habito']
    house.holdHabits = true
    house.destinations.set('note-new', REMEMBERING)
    const from = await typed()
    const draft = capture(from)
    const into = await house.open({ origin: 'add' })
    assert.equal(restore(into, draft), true)
    await house.answerHabits()
    into.renderProfiles()
    highlight(into, ITEM_SOUL)
    highlightKind(into, 'note-new')
    await settle()
    highlight(into, ITEM_CLAUDE)
    assert.equal(folderText(into), TYPED)
    assert.equal(into.snapshot().folder, TYPED)
    assert.deepEqual(labels(into), [FOLDER])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('empty pane work: leaving', () => {
  test('the change of the folder is ignored while leaving, and done once when the removal is undone', async () => {
    const p = await typed()
    const resume = leaving(p)
    leaveFolder(p)
    assert.deepEqual(house.changes, [])
    resume()
    assert.deepEqual(house.changes, [TYPED])
    resume()
    assert.deepEqual(house.changes, [TYPED], 'undoing twice does nothing more')
  })

  test('with no change ignored, undoing writes nothing', async () => {
    const p = await typed()
    leaving(p)()
    assert.deepEqual(house.changes, [])
  })

  test('a pane that is gone is not written when the removal is undone, and its blur finds nothing', async () => {
    const p = await typed()
    const resume = leaving(p)
    leaveFolder(p)
    house.gone(p)
    resume()
    mock.timers.tick(200)
    assert.deepEqual(house.changes, [])
  })

  test('the pane answers while leaving, and what is typed meanwhile still counts', async () => {
    const p = await typed()
    const resume = leaving(p)
    assert.deepEqual(labels(p), [FOLDER])
    resume()
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('empty pane work: the popup', () => {
  /** The ⤢ of the pane, and the popup chooser that main.ts makes from the state that went out. */
  const expanded = async (p: Pane) => {
    expand(p)
    const state = house.expands.at(-1)!
    return { state, popup: house.popup(state) }
  }
  /** What the popup hands back (the five fields main.ts copies in `onCancel`). */
  const back = (popup: { snapshot(): { query: string; highlight: string | undefined; folder: string; touched: boolean; folderEdit: unknown } }) => {
    const s = popup.snapshot()
    return { query: s.query, highlight: s.highlight, folder: s.folder, touched: s.touched, folderEdit: s.folderEdit }
  }
  /** Every id the pane has shown (an id is never shown for two different texts). */
  const seen = new Set<string>()
  const fresh = (p: Pane): void => { for (const id of ids(p)) { assert.ok(!seen.has(id), `id ${id} came twice`); seen.add(id) } }
  /** The popup's "Abrir", as main.ts makes it with a pane behind: through the instance. */
  const opening = (p: Pane) => house.popup(house.expands.at(-1)!, (choice, cwd) => p.fill(choice, cwd))

  test('the popup keeps a Chooser state: snapshot and setState work as before', async () => {
    const host = house.host
    const c = chooserOf(host, { mode: 'popup', origin: 'add', folder: BASE, state: { touched: false }, onOpen: () => Promise.resolve(undefined), onCancel() {} })
    c.setState({ query: 'bash', folder: OTHER, touched: true })
    const s = c.snapshot()
    assert.deepEqual([s.query, s.folder, s.touched, s.busy], ['bash', OTHER, true, false])
    c.dispose()
  })

  test('a folder typed in the pane goes to the popup and back with nothing changed', async () => {
    const p = await typed()
    const { state, popup } = await expanded(p)
    assert.equal(state.folder, TYPED)
    popup.dispose()
    p.setState(back(popup))
    assert.deepEqual(labels(p), [FOLDER])
    assert.equal(folderText(p), TYPED)
  })

  test('suggestions and remembered folders that come back from the popup are not typed text', async () => {
    house.habits.folders = ['D:\\habito']
    house.destinations.set('note-new', REMEMBERING)
    const p = await house.open({ origin: 'add' })
    const { popup } = await expanded(p)
    await settle()
    highlightKind(popup, 'note-new')
    await settle()
    assert.equal(popup.snapshot().folder, REMEMBERED)
    assert.equal(popup.snapshot().touched, true)
    popup.dispose()
    p.setState(back(popup))
    assert.equal(p.snapshot().folder, REMEMBERED)
    assert.deepEqual(pending(p), [])
  })

  test('a folder typed in the popup is pending in the pane when it comes back, and its field shows it', async () => {
    const p = await house.open({ cwd: BASE })
    const { popup } = await expanded(p)
    type(popup, TYPED)
    popup.dispose()
    p.setState(back(popup))
    assert.deepEqual(labels(p), [FOLDER])
    assert.equal(p.snapshot().folder, TYPED)
    assert.deepEqual(house.changes, [])
  })

  test('typed in the pane, then another typed in the popup: the popup text is the one that stays, against the first value of the pane', async () => {
    const p = await typed()
    const { popup } = await expanded(p)
    type(popup, OTHER)
    popup.dispose()
    p.setState(back(popup))
    assert.equal(p.snapshot().folder, OTHER)
    assert.deepEqual(labels(p), [FOLDER])
    type(p, BASE)
    assert.deepEqual(pending(p), [], 'back to the pane\'s first value')
  })

  test('typed in the pane, then another folder picked in the popup: the pick wins and nothing is pending', async () => {
    house.habits.folders = ['D:\\recente']
    const p = await typed()
    const { popup } = await expanded(p)
    await settle()
    openRecents(popup)
    pickRecent(popup, 'D:\\recente')
    popup.dispose()
    p.setState(back(popup))
    assert.equal(p.snapshot().folder, 'D:\\recente')
    assert.deepEqual(pending(p), [])
  })

  test('setState: a field that is absent keeps the typed folder, one that is present with undefined ends it', async () => {
    const p = await typed()
    p.setState({ query: 'bash' })
    assert.deepEqual(labels(p), [FOLDER])
    assert.equal(folderText(p), TYPED)
    p.setState({ folderEdit: undefined })
    assert.deepEqual(pending(p), [])
    assert.equal(p.snapshot().folder, TYPED, 'the folder itself stays')
  })

  test('setState never leaves the typed text and the folder with different values', async () => {
    const p = await typed()
    p.setState({ folder: OTHER })
    assert.equal(p.snapshot().folderEdit, undefined, 'a folder that comes alone ends the typed text')
    assert.deepEqual(pending(p), [])
    const from = await typed({ cwd: BASE }, TYPED)
    const edit = from.snapshot().folderEdit
    const into = await house.open({ cwd: BASE })
    into.setState({ folder: OTHER, folderEdit: edit })
    assert.equal(into.snapshot().folder, TYPED, 'both together: the typed text wins')
    assert.equal(into.snapshot().touched, true)
    assert.deepEqual(labels(into), [FOLDER])
  })

  test('every typed text has a revision of its own, across the pane and the popup, also after a pick and a new typing', async () => {
    house.habits.folders = ['D:\\recente']
    const p = await typed()
    fresh(p)
    const { popup } = await expanded(p)
    await settle()
    type(popup, OTHER)
    popup.dispose()
    p.setState(back(popup))
    fresh(p)
    const { popup: again } = await expanded(p)
    await settle()
    openRecents(again)
    pickRecent(again, 'D:\\recente')
    again.dispose()
    p.setState(back(again))
    assert.deepEqual(pending(p), [])
    type(p, TYPED)
    fresh(p)
    type(p, TYPED)
    fresh(p)
  })

  test('the first value of the pane stays in the popup; a popup that starts the typing starts from what its field showed', async () => {
    const p = await typed()
    const { popup } = await expanded(p)
    assert.equal(popup.snapshot().folderEdit?.base, BASE)
    type(popup, BASE)
    popup.dispose()
    p.setState(back(popup))
    assert.deepEqual(pending(p), [], 'back to where the pane started')

    const q = await house.open({ origin: 'add' })
    highlight(q, ITEM_SOUL)
    const { popup: second } = await expanded(q)
    type(second, OTHER)
    assert.equal(second.snapshot().folderEdit?.base, 'D:\\do-perfil', 'what its own field showed')
  })

  test('the popup has no folder edit of its own when it only came with a suggestion or a remembered folder', async () => {
    house.destinations.set('note-new', REMEMBERING)
    const p = await house.open({ origin: 'add' })
    const { popup } = await expanded(p)
    highlightKind(popup, 'note-new')
    await settle()
    assert.equal(popup.snapshot().folderEdit, undefined)
  })

  test('closing the pane while the popup is open: the popup text is not the pane\'s, and what comes back is ignored', async () => {
    const p = await house.open({ cwd: BASE })
    const { popup } = await expanded(p)
    type(popup, TYPED)
    assert.deepEqual(pending(p), [], 'the pane knows nothing of the text in the popup')
    house.gone(p)
    popup.dispose()
    p.setState(back(popup))
    assert.equal(p.snapshot().folder, BASE)
    assert.deepEqual(pending(p), [])
  })

  test('opening from the popup is an opening in progress of the pane, and ends with the answer', async () => {
    const p = await typed()
    expand(p)
    const popup = opening(p)
    open(popup)
    assert.equal(house.fills.length, 1)
    assert.equal(house.fills[0]!.panelId, p.id)
    assert.equal(house.fills[0]!.cwd, TYPED)
    assert.deepEqual(labels(p), [FILL])
    assert.equal(isBusy(popup), true)
    await house.fills[0]!.reply()
    assert.equal(isBusy(popup), false)
    assert.deepEqual(labels(p), [FOLDER])
  })

  test('a refusal from the host shows in the popup and gives the folder back', async () => {
    const p = await typed()
    expand(p)
    const popup = opening(p)
    open(popup)
    await house.fills[0]!.reply('A pasta não existe.')
    assert.match(errorText(popup), /não existe/)
    assert.equal(isBusy(popup), false)
    assert.deepEqual(labels(p), [FOLDER])
  })

  test('an exception of the host while opening from the popup shows the fixed message and frees the button', async () => {
    const seenRejections: unknown[] = []
    const onRejection = (err: unknown): void => { seenRejections.push(err) }
    process.on('unhandledRejection', onRejection)
    try {
      const p = await typed()
      expand(p)
      const popup = opening(p)
      open(popup)
      await house.fills[0]!.fail()
      await settle()
      assert.match(errorText(popup), /Não deu para abrir/)
      assert.equal(isBusy(popup), false)
      assert.deepEqual(labels(p), [FOLDER])
      assert.deepEqual(seenRejections, [])
    } finally { process.off('unhandledRejection', onRejection) }
  })

  test('the pane gone while the popup is open: Abrir still asks the host, which opens it where the person is', async () => {
    const p = await typed()
    expand(p)
    const popup = opening(p)
    house.gone(p)
    open(popup)
    assert.equal(house.fills.length, 1)
    assert.equal(house.fills[0]!.panelId, p.id)
    assert.deepEqual(pending(p), [])
    await house.fills[0]!.reply()
    assert.equal(isBusy(popup), false)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('empty pane work: after dispose', () => {
  test('nothing that arrives later changes the pane or calls the host', async () => {
    house.habits.folders = ['D:\\habito']
    house.holdHabits = true
    house.destinations.set('note-new', REMEMBERING)
    const p = await typed()
    open(p)
    const fill = house.fills[0]!
    const resume = leaving(p)
    const input = field(p)
    const folderBefore = p.snapshot().folder
    house.gone(p)
    assert.deepEqual(pending(p), [])
    await fill.reply('Erro depois.')
    await house.answerHabits()
    input.value = OTHER
    input.fire('input')
    input.fire('change')
    resume()
    mock.timers.tick(500)
    assert.equal(p.snapshot().folder, folderBefore, 'an event after dispose does not edit the folder')
    p.setState({ folder: OTHER, touched: true })
    assert.equal(p.snapshot().folder, folderBefore)
    assert.deepEqual(pending(p), [])
    assert.deepEqual(house.changes, [])
    assert.equal(restore(p, capture(await typed())), false)
  })

  test('what the host did with a fill when the pane went away stays the host\'s: the fill is called once and not again', async () => {
    const p = await typed()
    open(p)
    house.gone(p)
    await house.fills[0]!.reply()
    assert.equal(house.fills.length, 1)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('empty pane work: the real PaneLeave', () => {
  class World {
    panes = new Map<string, LeaveView>()
    questions: LeaveQuestion[] = []
    notices: LeaveNotice[] = []
    removed: string[] = []
    answers: boolean[] = []
    /** What happens inside the removal of a pane: the page may blur a field then. */
    onRemove: (p: Pane) => void = () => {}
    readonly leave = new PaneLeave({
      view: id => this.panes.get(id),
      isPinned: () => false,
      ask: q => { this.questions.push(q); return Promise.resolve(this.answers.shift() ?? false) },
      notify: n => { this.notices.push(n) },
      remove: v => { this.removed.push(v.id); this.onRemove(v.instance as Pane); this.panes.delete(v.id); house.gone(v.instance as Pane) },
      hooks: [],
      timer: () => () => {},
    })

    add(p: Pane): Pane { this.panes.set(p.id, { id: p.id, title: 'Vazio', instance: p, work: 'content' }); return p }
    pane(id: string): Pane { return this.panes.get(id)!.instance as Pane }
    close(p: Pane, actor: 'person' | 'agent' | 'remote' = 'person'): Promise<LeaveResult> { return this.leave.close({ actor, panes: () => [p.id] }) }
    /** A move of one pane: the destination is built from the saved params (what the layout holds), as the app does. */
    unit(p: Pane, mode: 'ok' | 'fails' = 'ok'): MoveUnit {
      const id = p.id
      const build = (): void => { this.add(house.create({ id, cwd: house.layout.get(id) ?? BASE })) }
      let attempts = 0
      return {
        ids: [id],
        remove: () => { this.panes.delete(id); house.gone(p) },
        add: () => { attempts++; if (mode === 'fails' && attempts === 1) throw new Error('the destination failed'); build() },
        back: missing => { if (missing.includes(id)) build() },
      }
    }
    move(p: Pane, mode: 'ok' | 'fails' = 'ok', actor: 'person' | 'agent' | 'remote' = 'person'): Promise<LeaveResult> {
      const unit = this.unit(p, mode)
      return this.leave.move({ actor, units: () => [unit] })
    }
  }
  const sure = (r: LeaveResult): void => { assert.equal(r.ok, true, JSON.stringify(r)) }

  test('only a suggestion, a remembered folder or one picked from the list closes without a question', async () => {
    house.habits.folders = ['D:\\habito']
    house.destinations.set('note-new', REMEMBERING)
    const w = new World()
    const suggested = w.add(await house.open({ origin: 'add' }))
    const remembered = w.add(await house.open({ origin: 'add' }))
    highlightKind(remembered, 'note-new')
    await settle()
    const picked = w.add(await house.open({ origin: 'add' }))
    type(picked, TYPED)
    openRecents(picked)
    pickRecent(picked, 'D:\\habito')
    for (const p of [suggested, remembered, picked]) sure(await w.close(p))
    assert.deepEqual(w.questions, [])
    assert.equal(w.removed.length, 3)
  })

  test('a typed folder asks, and Cancelar keeps the pane and the text', async () => {
    const w = new World()
    const p = w.add(await typed())
    const r = await w.close(p)
    assert.equal(r.ok, false)
    assert.equal(r.stop?.reason, 'cancelled')
    assert.equal(w.questions.length, 1)
    assert.deepEqual(w.questions[0]!.guides.map(g => g.labels), [[FOLDER]])
    assert.ok(!JSON.stringify([w.questions, w.notices, r]).includes('segredo'))
    assert.deepEqual(w.removed, [])
    assert.equal(folderText(p), TYPED)
    assert.deepEqual(labels(p), [FOLDER])
  })

  test('confirmed, it closes', async () => {
    const w = new World()
    const p = w.add(await typed())
    w.answers = [true]
    sure(await w.close(p))
    assert.deepEqual(w.removed, [p.id])
  })

  test('an agent is refused when there is something pending and closes normally when there is not', async () => {
    const w = new World()
    const withText = w.add(await typed())
    const refused = await w.close(withText, 'agent')
    assert.equal(refused.stop?.reason, 'unsaved')
    assert.deepEqual(w.questions, [])
    assert.deepEqual(w.removed, [])
    const clean = w.add(await house.open({ cwd: BASE }))
    sure(await w.close(clean, 'agent'))
    assert.deepEqual(w.removed, [clean.id])
  })

  test('moving gives the typed folder back in the new pane without writing it anywhere', async () => {
    const w = new World()
    const p = w.add(await typed())
    sure(await w.move(p))
    const into = w.pane(p.id)
    assert.notEqual(into, p)
    assert.equal(folderText(into), TYPED)
    assert.deepEqual(labels(into), [FOLDER])
    assert.deepEqual(w.questions, [])
    assert.deepEqual(house.changes, [])
    assert.equal(house.layout.get(p.id), BASE)
  })

  test('a move whose destination fails gives the folder back where the pane was', async () => {
    const w = new World()
    const p = w.add(await typed())
    const r = await w.move(p, 'fails')
    assert.equal(r.ok, false)
    const again = w.pane(p.id)
    assert.notEqual(again, p)
    assert.deepEqual(labels(again), [FOLDER])
    assert.equal(folderText(again), TYPED)
    assert.deepEqual(house.changes, [])
  })

  test('an opening in progress asks before closing and before moving, and is never carried', async () => {
    const w = new World()
    const p = w.add(await typed())
    open(p)
    const closed = await w.close(p)
    assert.equal(closed.stop?.reason, 'cancelled')
    assert.deepEqual(w.questions[0]!.guides.map(g => g.labels), [[FILL]])
    const moved = await w.move(p)
    assert.equal(moved.stop?.reason, 'cancelled')
    assert.equal(w.questions[1]!.kind, 'move')
    assert.equal(w.pane(p.id), p)
    await house.fills[0]!.reply()
    assert.deepEqual(labels(p), [FOLDER])
  })

  test('a field change that the page fires while the pane is removed is not written', async () => {
    const w = new World()
    const p = w.add(await typed())
    w.answers = [true]
    w.onRemove = q => { leaveFolder(q) }
    sure(await w.close(p))
    assert.deepEqual(house.changes, [])
  })

  test('when the removal fails, the change that was held back is written once', async () => {
    const w = new World()
    const p = w.add(await typed())
    w.answers = [true]
    w.onRemove = q => { leaveFolder(q); throw new Error('could not remove') }
    const r = await w.close(p)
    assert.equal(r.ok, false)
    assert.deepEqual(house.changes, [TYPED])
  })
})
