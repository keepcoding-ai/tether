// What the "Processos" pad keeps across a redraw (extensions/processes/pad-keep.ts): scroll per view, and the focus.
// Plain objects stand in for elements: they do not measure real scroll or real focus, and this test does not prove that
// the pad uses the module right. That is the job of test/e2e/app.processes-scroll.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { captureFocus, restoreFocus, ScrollKeep, type FocusHit, type Focusable, type PadTree, type PadViewId } from '../../extensions/processes/pad-keep.ts'

/** A scrolling area as the browser has it: the position is clamped to what the content allows. */
class Box {
  clientHeight = 300
  private top = 0
  content: number
  constructor(content: number) { this.content = content }
  get scrollTop(): number { return this.top }
  set scrollTop(v: number) { this.top = this.clientHeight === 0 ? 0 : Math.max(0, Math.min(v, Math.max(0, this.content - this.clientHeight))) }
}

class Btn implements Focusable {
  focused = 0
  lastOpts: unknown
  disabled: boolean
  constructor(disabled = false) { this.disabled = disabled }
  focus(opts: { preventScroll: true }): void { this.focused++; this.lastOpts = opts }
}

/** The pad's tree: rows of controls, the views' buttons and "Atualizar". */
function tree(rows: Record<string, Record<string, Btn>>, ports: Record<string, Record<string, Btn>> = {}, bar: Record<string, Btn> = {}): { tree: PadTree; head: Record<PadViewId, Btn> } {
  const head = { procs: new Btn(), ports: new Btn() }
  const list = (m: Record<string, Btn>): { ctl: string; el: Btn }[] => Object.entries(m).map(([ctl, el]) => ({ ctl, el }))
  return {
    head,
    tree: {
      controls: (scope, id) => list((scope === 'row' ? rows : ports)[id] ?? {}),
      fixed: scope => scope === 'head' ? list(head) : list(bar),
    },
  }
}

const row = (id: string, ctl?: string): FocusHit => ({ row: id, ...(ctl ? { ctl } : {}) })

// ---------- scroll ----------

test('a redraw gives the new list the position the old one had', () => {
  const keep = new ScrollKeep()
  const old = new Box(2000); old.scrollTop = 640
  keep.save('procs', old)
  const fresh = new Box(2000)
  assert.equal(fresh.scrollTop, 0, 'a new body starts at the top')
  keep.restore('procs', fresh)
  assert.equal(fresh.scrollTop, 640)
})

test('each view has its own position, and switching and coming back returns to it', () => {
  const keep = new ScrollKeep()
  const procs = new Box(2000); procs.scrollTop = 500
  keep.save('procs', procs)               // the position of the current view is saved before the view changes
  const ports = new Box(900)
  keep.restore('ports', ports)
  assert.equal(ports.scrollTop, 0)
  ports.scrollTop = 120
  keep.save('ports', ports)
  const back = new Box(2000)
  keep.restore('procs', back)
  assert.equal(back.scrollTop, 500)
  const again = new Box(900)
  keep.restore('ports', again)
  assert.equal(again.scrollTop, 120)
})

test('a list that got shorter stays at the nearest position, and that position is what is kept next', () => {
  const keep = new ScrollKeep()
  const old = new Box(2000); old.scrollTop = 1500
  keep.save('procs', old)
  const shorter = new Box(800)            // the most it can scroll is 500
  keep.restore('procs', shorter)
  assert.equal(shorter.scrollTop, 500)
  keep.save('procs', shorter)
  assert.equal(keep.saved('procs'), 500)
  const longer = new Box(2000)
  keep.restore('procs', longer)
  assert.equal(longer.scrollTop, 500, 'it does not jump back to the old position')
})

test('a pad that is gone (no height) reports 0 and that does not overwrite the position', () => {
  const keep = new ScrollKeep()
  const shown = new Box(2000); shown.scrollTop = 700
  keep.save('procs', shown)
  const gone = new Box(2000); gone.clientHeight = 0   // detached or display: none: scrollTop reads 0
  keep.save('procs', gone)                              // the read right before the redraw when the pad comes back
  keep.save('procs', null)
  keep.save('procs', undefined)
  const back = new Box(2000)
  keep.restore('procs', back)
  assert.equal(back.scrollTop, 700)
})

test('a restore on a box that cannot scroll yet does not lose the position', () => {
  const keep = new ScrollKeep()
  const shown = new Box(2000); shown.scrollTop = 700
  keep.save('procs', shown)
  const hidden = new Box(2000); hidden.clientHeight = 0   // no room: the browser clamps to 0
  keep.restore('procs', hidden)
  assert.equal(hidden.scrollTop, 0)
  keep.save('procs', hidden)                               // not measurable: ignored
  const visible = new Box(2000)
  keep.restore('procs', visible)
  assert.equal(visible.scrollTop, 700)
})

test('"Mostrar este processo": the row\'s scroll wins, and the redraw that follows keeps it', () => {
  const keep = new ScrollKeep()
  const procs = new Box(2000); procs.scrollTop = 100
  keep.save('procs', procs)
  const ports = new Box(900)
  keep.save('ports', ports)               // leaving for the ports view saves the procs position
  // reveal: back to the procs view, which restores its position, then the row is scrolled into view
  const revealed = new Box(2000)
  keep.restore('procs', revealed)
  assert.equal(revealed.scrollTop, 100)
  revealed.scrollTop = 1400                // scrollIntoView
  // 1200 ms later the flash is cleared: the redraw saves what the person sees now
  keep.save('procs', revealed)
  const after = new Box(2000)
  keep.restore('procs', after)
  assert.equal(after.scrollTop, 1400)
})

// ---------- focus ----------

test('the same control of the same row gets the focus back, without scrolling', () => {
  const stop = new Btn(), other = new Btn()
  const t = tree({ web: { output: new Btn(), stop, more: new Btn() }, api: { stop: other, more: new Btn() } })
  const key = captureFocus(true, row('web', 'stop'))
  assert.equal(restoreFocus(key, t.tree, 'procs'), 'same')
  assert.equal(stop.focused, 1)
  assert.equal(other.focused, 0)
  assert.deepEqual(stop.lastOpts, { preventScroll: true })
})

test('a control with no data-action is found by its data-keep', () => {
  const chip = new Btn()
  const t = tree({ web: { stop: new Btn(), 'chip-1': chip, more: new Btn() } })
  assert.equal(restoreFocus(captureFocus(true, row('web', 'chip-1')), t.tree, 'procs'), 'same')
  assert.equal(chip.focused, 1)
})

test('the control is disabled while the act runs: the focus goes to the "⋯" of the row', () => {
  const more = new Btn()
  const t = tree({ web: { output: new Btn(true), stop: new Btn(true), more } })
  assert.equal(restoreFocus(captureFocus(true, row('web', 'stop')), t.tree, 'procs'), 'row')
  assert.equal(more.focused, 1)
})

test('the row changed its buttons (it went to another group): the "⋯" if it is there', () => {
  const more = new Btn(), start = new Btn()
  const t = tree({ web: { output: new Btn(), start, more } })
  assert.equal(restoreFocus(captureFocus(true, row('web', 'stop')), t.tree, 'procs'), 'row')
  assert.equal(more.focused, 1)
  assert.equal(start.focused, 0)
})

test('with no "⋯" (or a disabled one) the first enabled button of the row gets it', () => {
  const first = new Btn(true), second = new Btn()
  const t = tree({ web: { a: first, b: second, more: new Btn(true) } })
  assert.equal(restoreFocus(captureFocus(true, row('web', 'stop')), t.tree, 'procs'), 'row')
  assert.equal(first.focused, 0)
  assert.equal(second.focused, 1)
})

test('the forget confirmation replaced the buttons: the row still gets the focus', () => {
  const forget = new Btn(), cancel = new Btn()
  const t = tree({ web: { 'forget-yes': forget, 'forget-no': cancel } })
  assert.equal(restoreFocus(captureFocus(true, row('web', 'more')), t.tree, 'procs'), 'row')
  assert.equal(forget.focused, 1)
})

test('the row is gone: the button of the current view, which sits outside the scrolling area', () => {
  const t = tree({ api: { more: new Btn() } })
  assert.equal(restoreFocus(captureFocus(true, row('web', 'stop')), t.tree, 'procs'), 'view')
  assert.equal(t.head.procs.focused, 1)
  assert.equal(t.head.ports.focused, 0)
  const ports = tree({})
  assert.equal(restoreFocus(captureFocus(true, row('web', 'stop')), ports.tree, 'ports'), 'view')
  assert.equal(ports.head.ports.focused, 1)
})

test('a view button, "Atualizar" and a port row\'s chip keep the focus', () => {
  const a = tree({}, { '3000': { who: new Btn() } }, { refresh: new Btn() })
  assert.equal(restoreFocus(captureFocus(true, { view: 'ports' }), a.tree, 'ports'), 'same')
  assert.equal(a.head.ports.focused, 1)
  const b = tree({}, {}, { refresh: new Btn() })
  assert.equal(restoreFocus(captureFocus(true, { ctl: 'refresh' }), b.tree, 'ports'), 'same')
  const chip = new Btn()
  const c = tree({}, { '3000': { who: chip } })
  assert.equal(restoreFocus(captureFocus(true, { port: '3000', ctl: 'who' }), c.tree, 'ports'), 'same')
  assert.equal(chip.focused, 1)
})

test('a port row that is gone: the button of the current view', () => {
  const t = tree({}, { '4000': { who: new Btn() } })
  assert.equal(restoreFocus(captureFocus(true, { port: '3000', ctl: 'who' }), t.tree, 'ports'), 'view')
  assert.equal(t.head.ports.focused, 1)
})

test('a control with no identity inside the pad falls to the current view\'s button', () => {
  const t = tree({ web: { more: new Btn() } })
  assert.equal(restoreFocus(captureFocus(true, undefined), t.tree, 'procs'), 'view')
  assert.equal(t.head.procs.focused, 1)
})

test('the focus was outside this pad: nothing is captured and nothing is taken', () => {
  const t = tree({ web: { stop: new Btn(), more: new Btn() } })
  const key = captureFocus(false, row('web', 'stop'))
  assert.equal(key, undefined)
  assert.equal(restoreFocus(key, t.tree, 'procs'), undefined)
  assert.equal(t.head.procs.focused, 0)
  assert.equal(t.head.ports.focused, 0)
})

test('nothing usable anywhere: nothing is focused and nothing throws', () => {
  const t = tree({ web: { stop: new Btn(true) } })
  t.head.procs.disabled = true
  assert.equal(restoreFocus(captureFocus(true, row('web', 'stop')), t.tree, 'procs'), undefined)
})
