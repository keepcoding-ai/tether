// What a browser tab's pane would lose if it went away, only of what is the tether's: the address being typed, the note to the
// agent that asked for help, the answer to the page's prompt(), and what is in progress. The page itself is never read. The
// real extension runs on a stand-in page (support/browser-dom.ts), read as the core reads it (app/renderer/pane-work.ts).
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { captureWork, readPending, restoreWork, suspendWork, workOf, type PendingItem } from '../../app/renderer/pane-work.ts'
import { PaneLeave, type LeaveQuestion } from '../../app/renderer/pane-leave.ts'
import type { ControlView } from '../../extensions/browser/control.ts'
import { PERSON_OWNER, type TabInfo } from '../../extensions/browser/tab-rules.ts'
import { BrowserHouse, loadBrowser, settle, type WebPane } from './support/browser-dom.ts'
import { FakeElement, page } from './support/channel-dom.ts'

const SECRET = 'segredo-do-texto'
const URL_TYPED = `https://exemplo.test/?token=${SECRET}`
const MINE = 'mine1'
const THEIRS = 'theirs1'

const ADDRESS = 'endereço não aberto'
const GOING = 'abertura do endereço em andamento'
const NOTE = 'recado não enviado'
const BACK = 'devolução em andamento'
const DECLINING = 'recusa em andamento'
const ANSWER = 'resposta não enviada'
const ANSWERING = 'resposta em andamento'

let house: BrowserHouse
const panes = new Set<WebPane>()
let rejections: unknown[] = []
const onRejection = (e: unknown): void => { rejections.push(e) }

const info = (tabId: string, over: Partial<TabInfo> = {}): TabInfo => ({
  tabId, ownerSlotId: tabId === MINE ? PERSON_OWNER : 'a1', surfaceId: `s-${tabId}`, url: 'https://pagina.test/', title: 'Página', createdAt: 1, loading: false, ...over,
} as TabInfo)
const asking = (id: string): ControlView => ({
  tabId: THEIRS, control: 'user', holder: 'user', paused: false, why: 'asked', ask: { id, kind: 'other', message: 'Ajuda?' },
} as ControlView)
const expired = { tabId: THEIRS, control: 'user', holder: 'user', paused: false, why: 'asked', askExpired: true } as ControlView
const withAgent = { tabId: THEIRS, control: 'agent', holder: 'agent', paused: false } as ControlView
const prompt = (id: string, defaultText = ''): object => ({ id, tabId: MINE, kind: 'prompt', message: 'Nome?', origin: 'https://pagina.test', defaultText })

before(loadBrowser)
beforeEach(() => {
  rejections = []
  process.on('unhandledRejection', onRejection)
  page.body.replaceChildren()
  page.activeElement = null
  house = new BrowserHouse()
  house.tabs.set(MINE, info(MINE))
  house.tabs.set(THEIRS, info(THEIRS))
  house.start()
})
afterEach(async () => {
  for (const p of panes) gone(p)
  await settle()
  house.stop()
  process.off('unhandledRejection', onRejection)
})

const open = async (tabId = MINE): Promise<WebPane> => {
  const p = house.pane(tabId)
  panes.add(p)
  await settle()
  return p
}
const gone = (p: WebPane): void => { panes.delete(p); house.take(p) }
const at = (p: WebPane, selector: string): FakeElement => {
  const e = p.element.querySelector(selector)
  if (!e) throw new Error(`nothing at ${selector}`)
  return e
}
const field = (p: WebPane): FakeElement => at(p, '.br-web-url-input')
/** What the bar shows: the page's address (undefined while the field covers it), the field's text, the mark of a text kept. */
const bar = (p: WebPane): { address: string | undefined; field: string | undefined; mark: boolean } => {
  const address = at(p, '.br-web-url')
  const mark = p.element.querySelector('.br-web-kept')
  return { address: address.hidden ? undefined : address.textContent, field: field(p).hidden ? undefined : field(p).value, mark: !!mark && !mark.hidden }
}
const PAGE = 'https://pagina.test/'
/** Nothing is being edited: the page's address, and the mark when a text is kept. */
const closed = (mark: boolean, address = PAGE): ReturnType<typeof bar> => ({ address, field: undefined, mark })
const editing = (text: string): ReturnType<typeof bar> => ({ address: undefined, field: text, mark: false })
const esc = (p: WebPane): void => { field(p).fire('keydown', { key: 'Escape' }) }
const answer = async (outcome: string): Promise<void> => { house.last('go').resolve(outcome); await settle() }
const note = (p: WebPane): FakeElement => at(p, '.br-web-turn-note')
/** The note whose request is over, as the person sees it ('' when none is shown). */
const left = (p: WebPane): string => {
  const e = p.element.querySelector('[data-role="left-note"]')
  return !e || e.hidden ? '' : e.querySelector('textarea')?.value ?? ''
}
const type = (e: FakeElement, text: string): void => { e.value = text; e.fire('input') }
const edit = (p: WebPane, text: string): void => { p.startEdit(); type(field(p), text) }
const enter = (p: WebPane): void => { field(p).fire('keydown', { key: 'Enter' }) }
const write = (p: WebPane, text: string): void => { at(p, '.br-web-turn-write').click(); type(note(p), text) }
const press = (p: WebPane, action: string): void => { at(p, `.br-web-turn [data-action="${action}"]`).click() }
const helped = async (id = 'ask1'): Promise<WebPane> => {
  house.emit('control', asking(id))
  return open(THEIRS)
}

const pending = (p: WebPane): readonly PendingItem[] => {
  const got = readPending(house.type.work, p)
  if (got === 'unknown') throw new Error('the pane did not answer')
  return got
}
const labels = (p: WebPane): string[] => pending(p).map(i => i.label)
const capture = (p: WebPane): unknown => captureWork(workOf(house.type.work, p), pending(p))?.value
const restore = (p: WebPane, draft: unknown): boolean => restoreWork(workOf(house.type.work, p), draft)
/** The move as pane-leave.ts does it: capture, leaving, remove, add, restore. */
const move = async (p: WebPane, tabId: string): Promise<{ after: WebPane; draft: unknown; restored: boolean }> => {
  const draft = capture(p)
  suspendWork(workOf(house.type.work, p))
  gone(p)
  const after = house.pane(tabId)
  panes.add(after)
  const restored = restore(after, draft)
  await settle()
  return { after, draft, restored }
}

describe('browser work: what the pane loses by itself', () => {
  test('what is typed while the page navigates stays', async () => {
    const p = await open()
    edit(p, URL_TYPED)
    house.emit('tab', info(MINE, { url: 'https://outra.test/' }))
    p.startEdit() // Ctrl+L again
    assert.deepEqual([field(p).hidden, field(p).value], [false, URL_TYPED])
  })

  test('a refused or failed address stays in the field', async () => {
    for (const end of [(): void => house.last('go').resolve('bad-url'), (): void => house.last('go').reject(new Error('x'))]) {
      const p = await open()
      edit(p, URL_TYPED)
      enter(p)
      end()
      await settle()
      assert.deepEqual([field(p).hidden, field(p).value], [false, URL_TYPED])
      gone(p)
    }
  })

  test('what is typed while an address opens stays', async () => {
    const p = await open()
    edit(p, 'a.test')
    enter(p)
    type(field(p), URL_TYPED)
    house.last('go').resolve('ok')
    await settle()
    assert.deepEqual([field(p).hidden, field(p).value], [false, URL_TYPED])
  })

  // A click on the tab's ×, a menu, another window and a drag of the tab are all this one event here: the field's blur comes
  // before anyone asks what is pending. What each does in a real browser is for the E2E.
  test('once she leaves the field the bar shows the page\'s address, never the text typed, which is kept', async () => {
    const p = await open()
    edit(p, URL_TYPED)
    const before = pending(p)
    field(p).blur()
    assert.deepEqual(bar(p), closed(true))
    assert.deepEqual(pending(p), before, 'the same item, with no gap')
    p.startEdit()
    assert.deepEqual([bar(p), pending(p)], [editing(URL_TYPED), before])
  })

  test('the real PaneLeave: blur, the question, "Cancelar" keeps it; a move gives it back; "Descartar" closes; nothing opens', async () => {
    const id = `web:${MINE}`
    let p = await open()
    const questions: LeaveQuestion[] = []
    const notices: unknown[] = []
    const leave = new PaneLeave({
      view: v => (v === id && panes.has(p) ? { id, title: 'Página', instance: p, work: house.type.work } : undefined),
      isPinned: () => false,
      ask: async q => { questions.push(q); return questions.length > 1 },
      notify: n => { notices.push(n) },
      remove: () => { gone(p) },
      hooks: [],
      timer: () => () => {},
    })
    edit(p, URL_TYPED)
    field(p).blur()
    const cancelled = await leave.close({ actor: 'person', panes: () => [id] })
    assert.equal(cancelled.stop?.reason, 'cancelled')
    assert.deepEqual(questions.map(q => q.guides.map(g => g.labels)), [[[ADDRESS]]])
    assert.deepEqual([bar(p), labels(p)], [closed(true), [ADDRESS]])

    p.startEdit()
    field(p).blur()
    const before = p
    const add = (): void => { p = house.pane(MINE); panes.add(p) }
    const moved = await leave.move({ actor: 'person', units: () => [{ ids: [id], remove: () => { gone(p) }, add, back: add }] })
    await settle()
    assert.deepEqual([moved.ok, moved.held, questions.length, notices.length], [true, [], 1, 0])
    assert.notEqual(p, before)
    assert.deepEqual([bar(p), labels(p)], [closed(true), [ADDRESS]])
    assert.notEqual(page.activeElement, field(p))
    assert.equal(house.asked.length, 0, 'no address opens and no page closes')

    const discarded = await leave.close({ actor: 'person', panes: () => [id] })
    assert.deepEqual([discarded.ok, questions.length, panes.has(p)], [true, 2, false])
    house.open.delete(id)
    await settle()
    assert.deepEqual(house.asked.map(a => a.name), ['close'])
  })

  test('the address comes back when the tab leaves her hands and returns', async () => {
    house.emit('control', { ...withAgent, control: 'user', holder: 'user', why: 'taken' } as ControlView)
    const p = await open(THEIRS)
    edit(p, URL_TYPED)
    house.emit('control', withAgent)
    assert.deepEqual([bar(p), labels(p)], [closed(true), [ADDRESS]])
    const mark = at(p, '.br-web-kept')
    assert.equal(mark.getAttribute('aria-disabled'), 'true')
    assert.match(mark.getAttribute('aria-label')!, /não está com você/)
    mark.click()
    assert.deepEqual(bar(p), closed(true))
    house.emit('control', { ...withAgent, control: 'user', holder: 'user', why: 'taken' } as ControlView)
    assert.deepEqual([bar(p), mark.getAttribute('aria-disabled')], [closed(true), 'false'])
    mark.click()
    assert.deepEqual([bar(p), page.activeElement], [editing(URL_TYPED), field(p)])
  })

  test('the note stays on screen when its request runs out, is dismissed or gives way to another', async () => {
    const dismissed = { ...expired, askExpired: undefined } as ControlView
    for (const next of [expired, dismissed, asking('ask2')]) {
      const p = await helped()
      write(p, SECRET)
      house.emit('control', next)
      assert.equal(left(p), SECRET)
      if (next.ask) assert.equal(note(p).value, '', 'the other request starts empty')
      gone(p)
    }
  })

  test('a hand-back that fails leaves the note in its card', async () => {
    const p = await helped()
    write(p, SECRET)
    press(p, 'give-back')
    house.last('giveBack').reject(new Error('x'))
    await settle()
    assert.equal(note(p).value, SECRET)
    assert.deepEqual(rejections, [])
  })
})

describe('browser work: the address', () => {
  test('pending only while edited and different from the page', async () => {
    const p = await open()
    assert.deepEqual(pending(p), [])
    p.startEdit()
    assert.deepEqual(pending(p), [])
    house.emit('tab', info(MINE, { url: 'https://outra.test/' }))
    assert.deepEqual(pending(p), [], 'untouched, though the page moved on')
    type(field(p), ' ')
    assert.deepEqual(pending(p), [])
    type(field(p), 'https://outra.test/')
    assert.deepEqual(pending(p), [])
    type(field(p), URL_TYPED)
    assert.deepEqual(pending(p).map(i => [i.label, i.movable]), [[ADDRESS, true]])
    field(p).fire('keydown', { key: 'Escape' })
    assert.deepEqual(pending(p), [])
  })

  test('with nothing typed (untouched, emptied, or back to what it was) the field closes when left', async () => {
    const p = await open()
    for (const text of [undefined, '', 'https://pagina.test/']) {
      p.startEdit()
      if (text !== undefined) { type(field(p), URL_TYPED); field(p).blur(); p.startEdit(); type(field(p), text) }
      field(p).blur()
      assert.deepEqual([bar(p), pending(p).length, house.asked.length], [closed(false), 0, 0])
      p.startEdit()
      assert.equal(field(p).value, PAGE, 'nothing was kept')
    }
  })

  test('a text kept: the page moving, the history buttons and the pane coming to the front neither change it nor focus it', async () => {
    const p = await open()
    house.emit('tab', info(MINE, { canGoBack: true, canGoForward: true }))
    edit(p, URL_TYPED)
    field(p).blur()
    for (const nav of ['back', 'forward', 'reload']) at(p, `.br-web-navs [data-id="browser.nav-${nav}"]`).click()
    house.emit('tab', info(MINE, { url: 'https://outra.test/', loading: true }))
    house.emit('active', { id: `web:${MINE}` })
    house.emit('control', { tabId: MINE, control: 'user', holder: 'user', paused: false, why: 'own' } as ControlView)
    await settle()
    assert.deepEqual([bar(p), labels(p)], [closed(true, 'https://outra.test/'), [ADDRESS]])
    assert.equal(page.activeElement, null)
    assert.equal(house.type.focus, undefined, 'the core has nothing to focus in it')
  })

  test('the mark, the address (click, Enter) and Ctrl+L (app, page) go back to it, selected; a refusal still shows; Esc drops it', async () => {
    const p = await open()
    edit(p, URL_TYPED)
    enter(p)
    await answer('bad-url')
    house.emit('active', { id: `web:${MINE}` })
    const back = [
      (): void => at(p, '.br-web-kept').click(), (): void => at(p, '.br-web-url').click(), (): void => at(p, '.br-web-url').fire('keydown', { key: 'Enter' }),
      (): void => house.emit('pageKey', MINE, 'address'), (): void => house.key('l'),
    ]
    for (const go of back) {
      field(p).blur()
      assert.deepEqual(bar(p), closed(true))
      go()
      const f = field(p)
      assert.deepEqual([bar(p), page.activeElement, f.selectionStart, f.selectionEnd], [editing(URL_TYPED), f, 0, URL_TYPED.length])
      assert.equal(f.dataset.invalid, 'true')
    }
    esc(p)
    assert.deepEqual([bar(p), pending(p)], [closed(false), []])
    p.startEdit()
    assert.deepEqual([field(p).value, field(p).dataset.invalid], [PAGE, undefined])
  })

  test('the field is never on screen without the focus', async () => {
    const p = await open()
    edit(p, URL_TYPED)
    house.windowFocus(false) // another window: the browser blurs the field and leaves it the active element; closing it does not
    assert.deepEqual([bar(p), page.activeElement], [closed(true), null])

    page.activeElement = page.body
    p.startEdit()
    assert.deepEqual(bar(p), closed(true), 'asked for while the keyboard is in the page: not yet')
    house.windowFocus(true)
    assert.deepEqual([bar(p), page.activeElement], [editing(URL_TYPED), field(p)], 'it opens as the keyboard arrives')

    field(p).blur()
    house.windowFocus(false)
    p.startEdit()
    page.activeElement = new FakeElement('input')
    house.windowFocus(true)
    assert.deepEqual([bar(p), house.windowFocused.size], [closed(true), 0], 'she went elsewhere: the request is over')

    const focus = field(p).focus
    field(p).focus = () => {}
    p.startEdit()
    assert.deepEqual([bar(p), labels(p)], [closed(true), [ADDRESS]], 'the focus was refused')
    field(p).focus = focus

    p.startEdit()
    page.activeElement = page.body // taken out of the page and put back, with no blur
    house.emit('tab', info(MINE))
    assert.deepEqual([bar(p), labels(p)], [closed(true), [ADDRESS]])
  })

  test('left while it opens: the page\'s address shows, the text sent is only the operation, and the answer takes no focus', async () => {
    const elsewhere = new FakeElement('input')
    page.body.append(elsewhere)
    for (const outcome of ['ok', 'bad-url']) {
      const p = await open()
      edit(p, URL_TYPED)
      enter(p)
      field(p).blur()
      elsewhere.focus()
      assert.deepEqual([bar(p), labels(p), capture(p)], [closed(false), [GOING], undefined])
      await answer(outcome)
      assert.deepEqual([bar(p), labels(p)], outcome === 'ok' ? [closed(false), []] : [closed(true), [ADDRESS]])
      assert.equal(page.activeElement, elsewhere)
      p.startEdit()
      assert.deepEqual([field(p).value, field(p).dataset.invalid], outcome === 'ok' ? [PAGE, undefined] : [URL_TYPED, 'true'])
      gone(p)
    }
  })

  // Each step in order after the Enter on URL_TYPED, then what is left once main opened it or refused it.
  const leave = (p: WebPane): void => { field(p).blur() }
  const reopen = (p: WebPane): void => { p.startEdit() }
  const write2 = (text: string) => (p: WebPane): void => { type(field(p), text) }
  const orders: Array<[string, Array<(p: WebPane) => void>, string, string]> = [
    ['stayed', [], '', URL_TYPED],
    ['left', [leave], '', URL_TYPED],
    ['left and back', [leave, reopen], '', URL_TYPED],
    ['left, back and left', [leave, reopen, leave], '', URL_TYPED],
    ['wrote another', [write2('b.test')], 'b.test', 'b.test'],
    ['wrote another and left', [write2('b.test'), leave], 'b.test', 'b.test'],
    ['left, back, wrote another, left and back', [leave, reopen, write2('b.test'), leave, reopen], 'b.test', 'b.test'],
    ['wrote another, left, back, wrote the one sent and left', [write2('b.test'), leave, reopen, write2(URL_TYPED), leave], '', URL_TYPED],
    ['emptied and left', [write2(''), leave], '', ''],
    ['left, back and Esc', [leave, reopen, esc], '', ''],
    ['Esc and back', [esc, reopen], '', ''],
  ]
  for (const [name, steps, opened, refused] of orders) {
    test(`while it opens: ${name}`, async () => {
      for (const [outcome, kept] of [['ok', opened], ['bad-url', refused]] as const) {
        const p = await open()
        edit(p, URL_TYPED)
        enter(p)
        for (const step of steps) step(p)
        const meanwhile = kept === 'b.test' ? [ADDRESS, GOING] : [GOING]
        assert.deepEqual(labels(p), meanwhile)
        await answer(outcome)
        assert.deepEqual(labels(p), kept === '' ? [] : [ADDRESS])
        if (!field(p).hidden) field(p).blur()
        assert.deepEqual([bar(p), labels(p)], [closed(kept !== ''), kept === '' ? [] : [ADDRESS]])
        p.startEdit()
        assert.equal(field(p).value, kept || PAGE)
        assert.equal(field(p).dataset.invalid, outcome === 'bad-url' && kept === URL_TYPED ? 'true' : undefined)
        assert.equal(house.asked.filter(a => a.name === 'go').length, 1, 'opened once')
        house.asked = []
        gone(p)
      }
    })
  }

  test('an empty field, or the page\'s own address, sent, left and refused keeps nothing', async () => {
    for (const text of ['', PAGE]) {
      const p = await open()
      edit(p, text)
      enter(p)
      field(p).blur()
      await answer('bad-url')
      assert.deepEqual([bar(p), pending(p)], [closed(false), []])
      p.startEdit()
      assert.equal(field(p).value, PAGE)
      gone(p)
    }
  })

  test('the tab leaves her hands while it opens: refused, the text is kept', async () => {
    house.emit('control', { ...withAgent, control: 'user', holder: 'user', why: 'taken' } as ControlView)
    const p = await open(THEIRS)
    edit(p, URL_TYPED)
    enter(p)
    house.emit('control', withAgent)
    assert.deepEqual([bar(p), labels(p)], [closed(false), [GOING]])
    await answer('not-held')
    assert.deepEqual([bar(p), labels(p)], [closed(true), [ADDRESS]])
  })

  test('the id changes with the text', async () => {
    const p = await open()
    edit(p, 'a')
    const one = pending(p)[0]!.id
    assert.equal(pending(p)[0]!.id, one)
    type(field(p), 'b')
    assert.notEqual(pending(p)[0]!.id, one)
  })

  test('it moves: capture before the blur of the removal, kept with the field closed, and never opened', async () => {
    const p = await open()
    edit(p, URL_TYPED)
    assert.equal(page.activeElement, field(p))
    const { after, restored } = await move(p, MINE)
    assert.equal(restored, true)
    assert.deepEqual([bar(after), labels(after)], [closed(true), [ADDRESS]])
    assert.notEqual(page.activeElement, field(after))
    assert.deepEqual(house.asked, [], 'nothing navigates, closes or is sent')
    after.startEdit()
    enter(after)
    assert.deepEqual(house.last('go').args, [MINE, URL_TYPED])
  })

  test('given back before main answers: pending and captured at once, the mark says why it waits, and moved again meanwhile', async () => {
    const p = await open()
    edit(p, URL_TYPED)
    house.loading = true
    const first = await move(p, MINE)
    assert.deepEqual([first.restored, field(first.after).hidden, labels(first.after)], [true, true, [ADDRESS]])
    const second = await move(first.after, MINE)
    assert.deepEqual([second.restored, labels(second.after)], [true, [ADDRESS]])
    assert.equal(restore(second.after, capture(second.after)), false, 'it has one already')
    const mark = at(second.after, '.br-web-kept')
    assert.deepEqual([mark.hidden, mark.getAttribute('aria-disabled')], [false, 'true'])
    assert.match(mark.getAttribute('aria-label')!, /não carregou/)
    house.answerTabs()
    await settle()
    assert.deepEqual([bar(second.after), mark.getAttribute('aria-disabled')], [closed(true), 'false'])
    mark.click()
    assert.deepEqual(bar(second.after), editing(URL_TYPED))
  })

  test('the same draft comes back once, an open field is never covered, and another tab refuses it', async () => {
    const p = await open()
    edit(p, URL_TYPED)
    const draft = capture(p)
    edit(p, 'b.test')
    assert.equal(restore(p, draft), false)
    assert.equal(field(p).value, 'b.test')
    field(p).fire('keydown', { key: 'Escape' })
    assert.equal(restore(p, draft), true)
    assert.deepEqual(bar(p), closed(true))
    p.startEdit()
    field(p).fire('keydown', { key: 'Escape' })
    restore(p, draft)
    assert.deepEqual([field(p).hidden, pending(p).length], [true, 0], 'not twice')

    edit(p, URL_TYPED)
    const again = capture(p)
    house.tabs.set('mine2', info('mine2', { ownerSlotId: PERSON_OWNER }))
    const other = await open('mine2')
    assert.equal(restore(other, again), false)
    assert.equal(restore(other, { address: URL_TYPED }), false, 'something that is no draft')
    assert.deepEqual([field(other).hidden, pending(other).length], [true, 0])
  })

  test('opening it is an operation; the text sent is no draft, what is typed after it is', async () => {
    const p = await open()
    edit(p, 'a.test')
    enter(p)
    assert.deepEqual(pending(p).map(i => [i.label, i.movable]), [[GOING, false]])
    assert.equal(capture(p), undefined)
    type(field(p), URL_TYPED)
    assert.deepEqual(labels(p), [ADDRESS, GOING])
    house.last('go').resolve('not-held')
    await settle()
    assert.deepEqual(labels(p), [ADDRESS])
  })
})

describe('browser work: the note to the agent', () => {
  test('the box opened and empty is nothing; a text is', async () => {
    const p = await helped()
    write(p, ' \n')
    assert.deepEqual(pending(p), [])
    type(note(p), SECRET)
    assert.deepEqual(pending(p).map(i => [i.label, i.movable]), [[NOTE, true]])
  })

  test('it moves to the card of the same request, open, without the focus and without being sent', async () => {
    const p = await helped()
    write(p, SECRET)
    house.loading = true
    const { after, draft, restored } = await move(p, THEIRS)
    assert.equal(restored, true)
    restore(after, draft) // the same one again changes nothing
    assert.deepEqual([note(after).value, at(after, '.br-web-turn-say').hidden, labels(after), left(after)], [SECRET, false, [NOTE], ''])
    assert.notEqual(page.activeElement, note(after))
    assert.equal(restore(after, capture(after)), false, 'the box has a text')
    house.answerTabs()
    await settle()
    assert.equal(note(after).value, SECRET)
    assert.deepEqual(house.asked, [])
    press(after, 'give-back')
    assert.deepEqual(house.last('giveBack').args, [THEIRS, SECRET])
  })

  test('another request, or none: it never enters the card, and stays apart, pending, until she discards it', async () => {
    for (const next of [asking('ask2'), withAgent]) {
      const p = await helped()
      write(p, SECRET)
      const draft = capture(p)
      gone(p)
      house.emit('control', next)
      const after = await open(THEIRS)
      assert.equal(restore(after, draft), true)
      assert.deepEqual([left(after), labels(after)], [SECRET, [NOTE]])
      if (next.ask) {
        assert.equal(note(after).value, '')
        press(after, 'give-back')
        assert.deepEqual(house.last('giveBack').args, [THEIRS, undefined])
        house.last('giveBack').resolve()
        await settle()
      }
      const moved = await move(after, THEIRS)
      assert.deepEqual([moved.restored, left(moved.after)], [true, SECRET])
      at(moved.after, '[data-role="left-note"] button').click()
      assert.deepEqual([left(moved.after), pending(moved.after)], ['', []])
      gone(moved.after)
    }
  })

  test('handing back and declining are operations, wherever they start; a note that was sent leaves nothing', async () => {
    for (const [action, name, label] of [['give-back', 'giveBack', BACK], ['decline', 'decline', DECLINING]] as const) {
      for (const controlFirst of [true, false]) {
        const p = await helped()
        write(p, SECRET)
        press(p, action)
        assert.deepEqual(pending(p).map(i => [i.label, i.movable]), [[label, false]])
        assert.equal(capture(p), undefined)
        if (controlFirst) house.emit('control', withAgent)
        house.last(name).resolve()
        await settle()
        if (!controlFirst) house.emit('control', withAgent)
        assert.deepEqual([left(p), pending(p)], ['', []])
        gone(p)
      }
    }
  })

  test('what is written during a hand-back stays; a note whose request ran out before it did too', async () => {
    const p = await helped()
    write(p, 'oi')
    press(p, 'give-back')
    type(note(p), `oi ${SECRET}`)
    assert.deepEqual(labels(p), [NOTE, BACK])
    house.emit('control', withAgent)
    assert.equal(left(p), ` ${SECRET}`)
    house.last('giveBack').resolve()
    await settle()
    gone(p)

    const failed = await helped()
    write(failed, SECRET)
    press(failed, 'give-back')
    house.emit('control', withAgent)
    assert.equal(left(failed), '')
    house.last('giveBack').reject(new Error('x'))
    await settle()
    assert.equal(left(failed), SECRET, 'it may not have arrived')
    gone(failed)

    const late = await helped()
    write(late, SECRET)
    press(late, 'give-back')
    house.emit('control', expired)
    house.last('giveBack').resolve()
    await settle()
    assert.deepEqual([left(late), labels(late)], [SECRET, [NOTE]])
  })
})

describe('browser work: the answer to the page', () => {
  test('pending when it differs from what it opened with, never movable; the band comes back as it opened', async () => {
    const p = await open()
    house.emit('pageDialog', prompt('d1', 'Ana') as never)
    const input = at(p, '.br-web-jsdlg-input')
    assert.deepEqual(pending(p), [])
    type(input, '')
    assert.deepEqual(labels(p), [ANSWER])
    type(input, SECRET)
    assert.deepEqual(pending(p).map(i => [i.label, i.movable]), [[ANSWER, false]])
    assert.equal(capture(p), undefined)
    gone(p)
    const after = await open()
    assert.equal(at(after, '.br-web-jsdlg-input').value, 'Ana')
    assert.deepEqual(house.asked, [])
  })

  test('sending it is an operation', async () => {
    const p = await open()
    house.emit('pageDialog', prompt('d1') as never)
    type(at(p, '.br-web-jsdlg-input'), SECRET)
    at(p, '.br-web-jsdlg-btn[data-action="ok"]').click()
    assert.deepEqual(pending(p).map(i => [i.label, i.movable]), [[ANSWERING, false]])
    house.last('pageDialogAnswer').resolve()
    await settle()
    assert.deepEqual(pending(p), [])
  })
})

describe('browser work: the pane goes', () => {
  test('an operation that ends after the pane is gone touches nothing', async () => {
    for (const end of ['resolve', 'reject'] as const) {
      const p = await helped()
      edit(p, URL_TYPED)
      enter(p)
      write(p, SECRET)
      press(p, 'give-back')
      gone(p)
      house.emit('control', withAgent)
      const after = await open(THEIRS)
      const before = [field(p).value, field(p).hidden, field(p).dataset.invalid, p.element.textContent]
      const focused = page.activeElement
      const kept = house.kept.length
      for (const name of ['go', 'giveBack']) house.last(name)[end](end === 'reject' ? new Error('x') : 'bad-url' as never)
      await settle()
      assert.deepEqual([field(p).value, field(p).hidden, field(p).dataset.invalid, p.element.textContent], before)
      assert.deepEqual([page.activeElement, house.kept.length, pending(after)], [focused, kept, []])
      gone(after)
    }
    assert.deepEqual(rejections, [])
  })

  test('closing the pane still closes the page once, and a move does not', async () => {
    const p = await open()
    edit(p, URL_TYPED)
    const { after } = await move(p, MINE)
    assert.equal(house.asked.length, 0)
    gone(after)
    house.open.delete(`web:${MINE}`)
    await settle()
    assert.deepEqual(house.asked.map(a => [a.name, a.args]), [['close', [MINE, 'user', { tabId: MINE, ownerSlotId: PERSON_OWNER, url: 'https://pagina.test/', title: 'Página' }]]])
  })

  test('what is typed is in no id, label, log, error, title or layout', async t => {
    const said: unknown[] = []
    for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const) t.mock.method(console, name, (...a: unknown[]) => { said.push(...a) })
    const theirs = await helped()
    edit(theirs, URL_TYPED)
    write(theirs, SECRET)
    const mine = await open()
    house.emit('pageDialog', prompt('d1') as never)
    type(at(mine, '.br-web-jsdlg-input'), SECRET)
    edit(mine, URL_TYPED)
    const seen: unknown[] = [...pending(theirs), ...pending(mine)]
    assert.equal(seen.length, 4)
    house.emit('tab', info(THEIRS, { title: 'Outra' }))
    const { after } = await move(theirs, THEIRS)
    house.emit('control', expired)
    field(mine).blur()
    seen.push(...pending(after))
    /** Everything the panes say outside their fields, and what the closed address field holds. */
    const shown = (): void => {
      for (const p of [after, mine]) {
        seen.push(p.element.textContent)
        if (field(p).hidden) seen.push(field(p).value)
        for (const e of [p.element, ...p.element.querySelectorAll('*')]) {
          const { title, attributes } = e as unknown as { title?: string; attributes: Map<string, string> }
          seen.push([e.id, e.className, title, ...attributes.values()])
        }
      }
    }
    assert.deepEqual([bar(after).mark, bar(mine).mark], [true, true])
    shown()
    for (const p of [after, mine]) {
      p.startEdit()
      enter(p)
      seen.push(...pending(p))
      shown()
      field(p).blur()
    }
    for (const a of house.asked.filter(x => x.name === 'go')) a.reject(new Error(SECRET))
    await settle()
    assert.deepEqual([bar(after).mark, bar(mine).mark], [true, true])
    shown()
    assert.ok(seen.some(s => Array.isArray(s) && s.some(v => String(v).includes('não aberto'))), 'the mark was read too')
    assert.equal(JSON.stringify([seen, said.map(String), rejections.map(String), house.kept]).includes(SECRET), false)
  })
})
