// `guardTyping` (app/shared/dialog.ts): a dialog that opens by itself while the person types must not take her keys as
// an answer. The real askDialog runs over a simulated DOM (support/dialog-rig.ts says what is simulated).
import { afterEach, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { askDialog, compose, doc, down, drain, editor, forceClose, leaked, mouse, press, requestClose, reset, theDialog, up, win, windowEvent, type El } from './support/dialog-rig.ts'

const SPEC = {
  situation: 'test', tone: 'warn', icon: 'x', title: 'Title', message: 'Message',
  choices: [
    { id: 'reload', icon: 'x', label: 'Reload', consequence: 'c', tone: 'destructive' },
    { id: 'keep', icon: 'x', label: 'Keep', consequence: 'c', tone: 'safe' },
  ],
  cancelLabel: 'Later',
}
const QUIET = 500

beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); reset() })
afterEach(() => { forceClose(); reset(); mock.timers.reset() })

/** Opens the dialog; `answer()` is its choice once it has one. */
function open(spec: object): { answer(): string | undefined; dlg: El; card(id: string): El } {
  let choice: string | undefined
  void askDialog(spec).then(a => { choice = a.choice })
  const dlg = theDialog()!
  return { answer: () => choice, dlg, card: id => dlg.querySelector(`button.choice[data-choice="${id}"]`)! }
}
const guarded = (): ReturnType<typeof open> => open({ ...SPEC, guardTyping: true })
const wait = (ms = QUIET): void => { mock.timers.tick(ms) }

async function noAnswer(d: ReturnType<typeof open>): Promise<void> {
  await drain()
  assert.equal(d.answer(), undefined, 'nothing was chosen')
  assert.equal(d.dlg.open, true, 'the question stays open')
}

describe('a dialog without the field works as it always did', () => {
  test('the safe choice has the focus and is the default; Enter takes it on the press', async () => {
    const d = open(SPEC)
    assert.equal(doc.activeElement, d.card('keep'))
    assert.deepEqual(d.dlg.querySelectorAll('button.choice.default').map(e => e.dataset.choice), ['keep'])
    down('Enter')
    await drain()
    assert.equal(d.answer(), 'keep')
  })

  test('arrows and Tab move the focus at once, held keys too; Space takes the focused one on the release', async () => {
    const d = open(SPEC)
    down('ArrowDown')
    assert.equal(doc.activeElement, d.card('reload'))
    down('ArrowDown', { repeat: true })
    assert.equal(doc.activeElement, d.card('keep'))
    press('Tab')
    assert.equal(doc.activeElement, d.card('reload'))
    down(' ')
    await noAnswer(d)
    up(' ')
    await drain()
    assert.equal(d.answer(), 'reload')
  })

  test('Esc cancels at once, and takes `escChoice` when there is one', async () => {
    const d = open(SPEC)
    down('Escape')
    await drain()
    assert.equal(d.answer(), 'cancel')
    const e = open({ ...SPEC, escChoice: 'keep' })
    down('Escape')
    await drain()
    assert.equal(e.answer(), 'keep')
  })

  test('its keys reach the app as before, and it listens to nothing outside itself', () => {
    const before = win.count()
    open(SPEC)
    assert.equal(win.count(), before)
    press('a')
    assert.deepEqual(leaked, ['app keydown a', 'app keyup a'])
  })
})

describe('with the field, what is typed as it opens', () => {
  test('the focus is on the dialog, named by its title and message; no choice looks like the default', async () => {
    const d = guarded()
    assert.equal(doc.activeElement, d.dlg)
    assert.equal(d.dlg.tabIndex, -1)
    const ids = d.dlg.all().map(e => e.id)
    for (const a of ['aria-labelledby', 'aria-describedby']) assert.ok(ids.includes(d.dlg.getAttribute(a)!), a)
    assert.deepEqual(d.dlg.querySelectorAll('button.choice.default'), [])
    wait()
    press('Enter')
    press(' ')
    await noAnswer(d)
  })

  for (const keys of [['Enter'], [' '], ['ArrowDown', 'Enter'], ['Tab', 'Enter'], ['Tab', ' '], ['Escape'], ['Escape', 'Escape']]) {
    test(`${keys.map(k => k === ' ' ? 'Space' : k).join(' then ')} during the wait does nothing, and goes nowhere`, async () => {
      const d = guarded()
      for (const k of keys) press(k)
      await noAnswer(d)
      assert.equal(doc.activeElement, d.dlg)
      assert.deepEqual(leaked, [])
    })
  }

  test('each key starts the wait again: press or release', async () => {
    const d = guarded()
    wait(QUIET - 1)
    down('a')
    wait(QUIET - 1)
    up('a')
    wait(QUIET - 1)
    press('Tab')
    assert.equal(doc.activeElement, d.dlg)
    press('Enter')
    await noAnswer(d)
    wait()
    press('Tab')
    assert.equal(doc.activeElement, d.card('keep'))
  })

  for (const key of ['Enter', ' ', 'Escape']) {
    const name = key === ' ' ? 'Space' : key
    test(`${name} held since before: its repeats and its late release do nothing`, async () => {
      down(key) // in the editor
      leaked.length = 0
      const d = guarded()
      for (let i = 0; i < 40; i++) { wait(30); down(key, { repeat: true }) }
      wait(QUIET * 2) // the system stopped repeating it, but it is still down
      d.card('keep').focus()
      down(key, { repeat: true })
      up(key)
      await noAnswer(d)
      assert.deepEqual(leaked, [])
    })

    test(`${name} pressed during the wait and released after it does nothing, and works when pressed again`, async () => {
      const d = guarded()
      down(key)
      wait(QUIET * 2)
      d.card('keep').focus()
      down(key) // a second press with no release between: still the same key down
      up(key)
      await noAnswer(d)
      press(key)
      await drain()
      assert.equal(d.answer(), key === 'Escape' ? 'cancel' : 'keep')
    })

    test(`${name} pressed before and released after the wait, with no repeat between, does nothing`, async () => {
      down(key)
      const d = guarded()
      wait()
      d.card('keep').focus()
      up(key)
      await noAnswer(d)
    })
  }

  test('a held key is never ready, however long', async () => {
    const d = guarded()
    for (let i = 0; i < 100; i++) { wait(QUIET - 100); down('a', { repeat: i > 0 }) }
    press('Tab')
    assert.equal(doc.activeElement, d.dlg)
    await noAnswer(d)
  })

  test('the window lost the focus with a key down: it waits again, and the key is not stuck', async () => {
    const d = guarded()
    down('Enter')
    windowEvent('blur') // its release goes to another window
    windowEvent('focus')
    press('Tab')
    assert.equal(doc.activeElement, d.dlg)
    wait()
    press('Tab')
    down('Enter')
    windowEvent('blur')
    windowEvent('focus')
    wait()
    up('Enter')
    await noAnswer(d)
    press('Enter')
    await drain()
    assert.equal(d.answer(), 'keep')
  })
})

describe('with the field, composed keys', () => {
  for (const [how, o, key] of [
    ['isComposing', { isComposing: true }, 'Enter'],
    ['keyCode 229', { keyCode: 229 }, 'Enter'],
    ['Process', { code: 'Enter' }, 'Process'],
    ['isComposing', { isComposing: true }, ' '],
    ['isComposing', { isComposing: true }, 'Escape'],
  ] as const) {
    test(`${key === ' ' ? 'Space' : key} (${how}) does nothing after the wait either, nor does its plain release`, async () => {
      const d = guarded()
      wait()
      d.card('keep').focus()
      down(key, o)
      up(key === 'Process' ? 'Enter' : key)
      await noAnswer(d)
      wait()
      press('Enter')
      await drain()
      assert.equal(d.answer(), 'keep', 'and the next plain one works after a new wait')
    })
  }

  test('the key after a dead one belongs to it, however late', async () => {
    const d = guarded()
    wait()
    d.card('keep').focus()
    press('Dead', { code: 'Quote' })
    wait(QUIET * 4)
    press('Shift')
    press('Enter')
    await noAnswer(d)
    wait()
    press('Enter')
    await drain()
    assert.equal(d.answer(), 'keep')
  })

  test('a composition that ends after the dialog opened: its Enter does nothing, and it waits again', async () => {
    const d = guarded()
    compose('compositionstart')
    wait(QUIET * 2)
    d.card('keep').focus()
    press('Enter')
    await noAnswer(d)
    compose('compositionend')
    press('Enter')
    await noAnswer(d)
    wait()
    press('Enter')
    await drain()
    assert.equal(d.answer(), 'keep')
  })

  test('a press undone by a composition does not count again before its release', async () => {
    const d = guarded()
    wait()
    d.card('keep').focus()
    down('Enter')
    press('a', { isComposing: true })
    wait()
    down('Enter')
    up('Enter')
    await noAnswer(d)
  })

  test('nor does a key pressed in a dialog over it', async () => {
    const d = guarded()
    const over = open(SPEC)
    down('Enter')
    await drain()
    assert.equal(over.answer(), 'keep')
    wait()
    d.card('keep').focus()
    down('Enter')
    up('Enter')
    await noAnswer(d)
  })

  test('a key pressed plain and released in a composition does nothing', async () => {
    const d = guarded()
    wait()
    d.card('keep').focus()
    down('Enter')
    up('Enter', { isComposing: true })
    await noAnswer(d)
  })
})

describe('with the field, after the wait', () => {
  for (const key of ['Enter', ' ', 'Escape']) {
    const name = key === ' ' ? 'Space' : key
    test(`${name} acts when released, so nothing of it is left for the editor`, async () => {
      const d = guarded()
      wait()
      press('Tab')
      press('ArrowDown')
      assert.equal(doc.activeElement, d.card('reload'))
      leaked.length = 0
      down(key)
      down(key, { repeat: true })
      await noAnswer(d)
      up(key)
      await drain()
      assert.equal(d.answer(), key === 'Escape' ? 'cancel' : 'reload')
      assert.equal(doc.activeElement, editor)
      assert.deepEqual(leaked, [])
    })
  }

  test('Enter pressed on a choice and released on another takes neither', async () => {
    const d = guarded()
    wait()
    d.card('keep').focus()
    down('Enter')
    press('Tab')
    up('Enter')
    await noAnswer(d)
  })

  test('with a modifier, Enter does nothing', async () => {
    const d = guarded()
    wait()
    d.card('keep').focus()
    press('Enter', { ctrlKey: true })
    await noAnswer(d)
  })

  test('Tab reaches the cancel button, which Enter takes', async () => {
    const d = guarded()
    wait()
    for (let i = 0; i < 3; i++) press('Tab')
    assert.ok(doc.activeElement.classes.has('cancel'))
    press('Enter')
    await drain()
    assert.equal(d.answer(), 'cancel')
  })

  test('a key with the focus out of the dialog brings the focus back and does nothing else', async () => {
    const d = guarded()
    wait()
    doc.body.focus()
    press('Enter')
    assert.equal(doc.activeElement, d.dlg)
    assert.deepEqual(leaked, [])
    await noAnswer(d)
    press('Tab')
    assert.equal(doc.activeElement, d.card('keep'))
  })
})

describe('with the field, what is not a key', () => {
  test('the mouse works from the start, and so does a click with no pointer and no key (assistive technology)', async () => {
    const d = guarded()
    mouse(d.card('reload'))
    await drain()
    assert.equal(d.answer(), 'reload')
    const e = guarded()
    e.card('keep').click()
    await drain()
    assert.equal(e.answer(), 'keep')
  })

  test('the browser asking to close is refused during the wait and cancels after it', async () => {
    const d = guarded()
    requestClose()
    await noAnswer(d)
    wait()
    requestClose()
    await drain()
    assert.equal(d.answer(), 'cancel')
  })

  test('closed by force, it answers as closed without a choice, even when Esc stands for one', async () => {
    const d = open({ ...SPEC, escChoice: 'keep', guardTyping: true })
    forceClose()
    await drain()
    assert.equal(d.answer(), 'cancel')
    assert.equal(theDialog(), undefined)
  })

  test('another dialog over it keeps its own keys, and the question waits again after it', async () => {
    const d = guarded()
    wait()
    const over = open(SPEC)
    assert.equal(doc.activeElement, over.card('keep'))
    down('Enter')
    await drain()
    assert.equal(over.answer(), 'keep')
    d.card('keep').focus()
    up('Enter')
    press('Enter')
    await noAnswer(d)
  })

  for (const [how, close] of [
    ['mouse', (d: ReturnType<typeof open>) => mouse(d.card('keep'))],
    ['key', (d: ReturnType<typeof open>) => { wait(); d.card('keep').focus(); press('Enter') }],
    ['Esc', () => { wait(); press('Escape') }],
    ['force', () => forceClose()],
    ['request', () => { wait(); requestClose() }],
  ] as const) {
    test(`no listener is left when it closes (${how}), and the next keys are the editor's`, async () => {
      const before = win.count()
      const d = guarded()
      assert.ok(win.count() > before)
      close(d)
      await drain()
      assert.equal(win.count(), before)
      leaked.length = 0
      assert.equal(down('a').defaultPrevented, false)
      assert.deepEqual(leaked, ['app keydown a', 'editor keydown a'])
    })
  }
})

test('only the note\'s conflict asks for it', () => {
  const root = resolve(import.meta.dirname, '..', '..')
  const users = ['app/renderer', 'app/shared', 'app/main', 'extensions', 'remote/web/src'].flatMap(dir =>
    readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
      .filter(f => f.endsWith('.ts') && !f.includes('node_modules'))
      .filter(f => readFileSync(join(root, dir, f), 'utf8').includes('guardTyping: true'))
      .map(f => `${dir}/${f.replaceAll('\\', '/')}`))
  assert.deepEqual(users, ['extensions/note/situations.ts'])
})
