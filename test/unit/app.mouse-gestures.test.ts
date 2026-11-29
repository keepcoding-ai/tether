// Mouse gestures: the pure rules (parse, format, the event's gesture), the table that resolves a click on a surface, the
// file's `mouse` entries (read, written, never a key binding) and the efforts' defaults.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { formatGesture, gestureLabel, gestureOfEvent, GestureTable, mergeGestures, parseGesture, sameGesture } from '../../app/renderer/mouse-gestures.ts'
import { formatKeybindingsFile, mergeKeybindings, overridesFor, parseKeybindingsFile } from '../../app/renderer/keybindings-rules.ts'
import { appCommands, type CommandHost } from '../../app/renderer/app-commands.ts'
import { cardHowOf, GESTURE, GESTURES } from '../../extensions/efforts/manifest.ts'

const known = new Set(appCommands(new Proxy({}, { get: () => () => {} }) as CommandHost).map(c => c.id))
const click = (m: { button?: number; ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean } = {}) =>
  ({ button: m.button ?? 0, ctrlKey: !!m.ctrl, altKey: !!m.alt, shiftKey: !!m.shift, metaKey: !!m.meta })

describe('gesture text', () => {
  test('parse and format round-trip; modifiers come in any order and case, and Meta/Cmd/Mod are the app modifier', () => {
    assert.equal(formatGesture(parseGesture('click')!), 'Click')
    assert.equal(formatGesture(parseGesture('shift+ALT+Click')!), 'Alt+Shift+Click')
    assert.equal(formatGesture(parseGesture('Mod+Click')!), 'Ctrl+Click')
    assert.equal(formatGesture(parseGesture('Meta+MiddleClick')!), 'Ctrl+MiddleClick')
    assert.equal(formatGesture(parseGesture('MiddleClick')!), 'MiddleClick')
    for (const bad of ['', 'Alt', 'RightClick', 'Alt+', '+Click', 'Alt+Alt+Click', 'Hyper+Click', 'Alt Click']) assert.equal(parseGesture(bad), undefined, bad)
  })
  test('labels are in Portuguese', () => {
    assert.equal(gestureLabel(parseGesture('Click')!), 'Clique')
    assert.equal(gestureLabel(parseGesture('Alt+Click')!), 'Alt + clique')
    assert.equal(gestureLabel(parseGesture('MiddleClick')!), 'Clique do meio')
  })
  test('an event is a gesture: left and middle only; Cmd counts as Ctrl', () => {
    assert.equal(formatGesture(gestureOfEvent(click())!), 'Click')
    assert.equal(formatGesture(gestureOfEvent(click({ alt: true }))!), 'Alt+Click')
    assert.equal(formatGesture(gestureOfEvent(click({ meta: true }))!), 'Ctrl+Click')
    assert.equal(formatGesture(gestureOfEvent(click({ button: 1, shift: true }))!), 'Shift+MiddleClick')
    assert.equal(gestureOfEvent(click({ button: 2 })), undefined)
    assert.ok(sameGesture(parseGesture('Ctrl+Click')!, gestureOfEvent(click({ ctrl: true }))!))
  })
})

describe('the gesture table', () => {
  const make = (): GestureTable => { const t = new GestureTable(); t.declare(GESTURES); return t }

  test('the efforts defaults resolve per surface', () => {
    const t = make()
    assert.equal(t.resolve(GESTURE.cardSurface, click()), GESTURE.cardOpen)
    assert.equal(t.resolve(GESTURE.cardSurface, click({ alt: true })), GESTURE.cardPeek)
    assert.equal(t.resolve(GESTURE.cardSurface, click({ ctrl: true })), GESTURE.cardPeekLarge)
    assert.equal(t.resolve(GESTURE.cardSurface, click({ shift: true })), undefined)
    assert.equal(t.resolve(GESTURE.chipSurface, click()), GESTURE.chipToggle)
    assert.equal(t.resolve(GESTURE.chipSurface, click({ alt: true })), GESTURE.chipSolo)
    assert.equal(t.resolve(GESTURE.chipSurface, click({ button: 1 })), GESTURE.chipSoloMiddle)
    assert.equal(t.resolve(GESTURE.cardSurface, click({ button: 1 })), undefined, 'the middle button means nothing on a card')
    assert.equal(t.resolve('nowhere', click()), undefined)
    assert.deepEqual(t.conflicts(), [])
  })
  test('the card gestures map to how the effort opens', () => {
    assert.deepEqual(cardHowOf(GESTURE.cardOpen), { alt: false, ctrl: false })
    assert.deepEqual(cardHowOf(GESTURE.cardPeek), { alt: true, ctrl: false })
    assert.deepEqual(cardHowOf(GESTURE.cardPeekLarge), { alt: false, ctrl: true })
    assert.equal(cardHowOf(GESTURE.chipSolo), undefined)
    assert.equal(cardHowOf(undefined), undefined)
  })
  test('a changed gesture moves the click; the old one stops meaning it; the default restores', () => {
    const t = make()
    t.set(GESTURE.cardPeek, parseGesture('Shift+Click'))
    assert.equal(t.resolve(GESTURE.cardSurface, click({ shift: true })), GESTURE.cardPeek)
    assert.equal(t.resolve(GESTURE.cardSurface, click({ alt: true })), undefined)
    assert.deepEqual(t.userEntries(), [{ command: GESTURE.cardPeek, mouse: 'Shift+Click' }])
    assert.ok(t.isUser(GESTURE.cardPeek))
    t.set(GESTURE.cardPeek, parseGesture('Alt+Click'))
    assert.deepEqual(t.userEntries(), [], 'setting the default is no change')
    t.set(GESTURE.cardPeek, parseGesture('Shift+Click'))
    t.set(GESTURE.cardPeek, undefined)
    assert.equal(t.resolve(GESTURE.cardSurface, click({ alt: true })), GESTURE.cardPeek)
  })
  test('two commands with one gesture on one surface: a warning, the first declared answers; another surface is no conflict', () => {
    const t = make()
    t.set(GESTURE.cardPeekLarge, parseGesture('Alt+Click'))
    assert.deepEqual(t.conflicts(), [{ surface: GESTURE.cardSurface, gesture: 'Alt+Click', commands: [GESTURE.cardPeek, GESTURE.cardPeekLarge] }])
    assert.equal(t.resolve(GESTURE.cardSurface, click({ alt: true })), GESTURE.cardPeek)
    const u = make()
    u.set(GESTURE.chipSolo, parseGesture('Click'))
    assert.equal(u.conflicts().length, 1, 'the chip surface: toggle and solo both on Click')
    assert.equal(u.resolve(GESTURE.cardSurface, click()), GESTURE.cardOpen)
  })
  test('entries of a command nobody declares are kept (they apply when its extension is on); unreadable ones are dropped', () => {
    const t = make()
    t.setUser([{ command: 'later.ext.gesture', mouse: 'Alt+Click' }, { command: GESTURE.cardOpen, mouse: 'banana' }])
    assert.deepEqual(t.userEntries(), [{ command: 'later.ext.gesture', mouse: 'Alt+Click' }])
    assert.equal(t.resolve(GESTURE.cardSurface, click()), GESTURE.cardOpen)
  })
  test('declare returns the way back (an extension turned off takes its gestures away)', () => {
    const t = new GestureTable()
    const undo = t.declare(GESTURES)
    assert.equal(t.all().length, GESTURES.length)
    undo()
    assert.equal(t.all().length, 0)
    assert.equal(t.resolve(GESTURE.cardSurface, click()), undefined)
  })
  test('every declared default is readable and no two defaults collide', () => {
    for (const g of GESTURES) assert.ok(parseGesture(g.gesture), g.command)
    assert.deepEqual(make().conflicts(), [])
    assert.equal(new Set(GESTURES.map(g => g.command)).size, GESTURES.length)
  })
})

describe('mergeGestures', () => {
  test('the defaults with the entries over them; the last entry of a command wins; unknown ones are listed', () => {
    const r = mergeGestures(GESTURES, [
      { command: GESTURE.cardPeek, mouse: 'Shift+Click' },
      { command: GESTURE.cardPeek, mouse: 'Ctrl+Alt+Click' },
      { command: 'ghost.cmd', mouse: 'Click' },
      { command: GESTURE.chipSolo, mouse: 'nonsense' },
      { command: 'key.entry' },
    ])
    assert.equal(r.gestures.get(GESTURE.cardPeek), 'Ctrl+Alt+Click')
    assert.equal(r.gestures.get(GESTURE.chipSolo), 'Alt+Click')
    assert.equal(r.gestures.get(GESTURE.cardOpen), 'Click')
    assert.deepEqual(r.unknown, ['ghost.cmd'])
  })
})

describe('keybindings.json with mouse entries', () => {
  test('a "mouse" entry is read as a gesture and never merged as a key', () => {
    const p = parseKeybindingsFile('[ { "mouse": "shift+click", "command": "efforts.card.peek" }, { "key": "ctrl+shift+t", "command": "-pane.reopen-closed" } ]')
    assert.ok(p.ok)
    if (!p.ok) return
    assert.deepEqual(p.warnings, [])
    assert.deepEqual(p.entries[0], { command: 'efforts.card.peek', mouse: 'Shift+Click' })
    const merged = mergeKeybindings(p.entries, known)
    assert.deepEqual(merged.warnings, [])
    assert.equal(merged.bindings.some(b => b.command === 'efforts.card.peek'), false)
    assert.equal(merged.bindings.some(b => b.command === 'pane.reopen-closed'), false, 'the key entries still apply')
  })
  test('unreadable gestures and mouse mixed with a key are skipped alone, with a warning', () => {
    const p = parseKeybindingsFile('[ { "mouse": "RightClick", "command": "a.b" }, { "mouse": "Click", "key": "ctrl+k", "command": "a.c" }, { "mouse": "Click", "command": "-a.d" }, { "mouse": 3, "command": "a.e" } ]')
    assert.ok(p.ok)
    if (!p.ok) return
    assert.equal(p.entries.length, 0)
    assert.equal(p.warnings.length, 4)
  })
  test('the file written back keeps the keys and the gestures, one per line, and reads back the same', () => {
    const keys = overridesFor(mergeKeybindings([], known).bindings.filter(b => b.command !== 'pane.reopen-closed'))
    const entries = [...keys, { command: 'efforts.card.peek', mouse: 'Shift+Click' }]
    const text = formatKeybindingsFile(entries)
    assert.match(text, /\{ "mouse": "Shift\+Click", "command": "efforts.card.peek" \}/)
    const back = parseKeybindingsFile(text)
    assert.ok(back.ok)
    if (back.ok) assert.deepEqual(back.entries, entries)
  })
})
