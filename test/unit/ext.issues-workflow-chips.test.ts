// `tether://workflow/<id>` in a channel's speech (renderer/workflow-chips.ts) over the one small name map (renderer/workflow-names.ts).
// Fakes only: the fake DOM of the issue tab's tests, a list that counts its readings, a clock the test moves, an environment where the
// test says what is in view. What is proven: nothing is read until a chip is in view, many chips share ONE reading, a write of the window
// or an issue event makes the next ask read again, an id the map does not know reads once more only after the window, a removed workflow
// reads "Esse workflow não existe mais", and the chips let go of everything when they leave. The real IntersectionObserver is the app's.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { doc as fakeDoc, FNode } from './issues-pane-rig.ts'
import { WorkflowNames } from '../../extensions/issues/renderer/workflow-names.ts'
import { WorkflowChips } from '../../extensions/issues/renderer/workflow-chips.ts'
import type { QuoteEnv } from '../../extensions/issues/renderer/speech-quote.ts'
import type { SharedInfo } from '../../extensions/issues/renderer/wf-rules.ts'

const info = (id: string, name: string, rules: number): SharedInfo => ({ id, name, line: '', rules })

class Rig {
  list: SharedInfo[] = [info('w_aaaaaaa', 'Entrega', 3)]
  reads = 0
  failing = false
  opened: string[] = []
  view = new Map<FNode, (v: boolean) => void>()
  gone = new Set<FNode>()
  names = new WorkflowNames(async () => { this.reads++; if (this.failing) throw new Error('sem conexão'); return this.list })
  env: QuoteEnv = {
    make: (tag) => fakeDoc.createElement(tag) as unknown as HTMLElement,
    watch: (el, cb) => { this.view.set(el as unknown as FNode, cb); return { dispose: () => { this.view.delete(el as unknown as FNode) } } },
    live: (el) => !this.gone.has(el as unknown as FNode),
    icon: (name) => { const i = fakeDoc.createElement('i'); i.dataset.icon = name; return i as unknown as Node },
  }
  chips = new WorkflowChips(this.names, this.env, { open: (id) => { this.opened.push(id) } })
  slot(token: string): FNode {
    const s = fakeDoc.createElement('span')
    assert.equal(this.chips.draw(token, s as unknown as HTMLElement), true, `${token} é de workflow`)
    return s
  }
  see(s: FNode, visible = true): void { this.view.get(s)!(visible) }
}
const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
const text = (n: FNode): string => n.textContent

describe('which links are the chips\'', () => {
  test('only a workflow link; an issue link, a plain address and a wrong id are left to the others', () => {
    const r = new Rig()
    const s = fakeDoc.createElement('span') as unknown as HTMLElement
    assert.equal(r.chips.draw('tether://issue/i_abc1234', s), false)
    assert.equal(r.chips.draw('https://example.com/w_aaaaaaa', s), false)
    assert.equal(r.chips.draw('tether://workflow/oops', s), false)
    assert.equal(r.chips.draw('tether://workflow/w_aaaaaaa?slot=1a2b3c4d', s), true, 'the link with a slot is the same workflow')
    assert.deepEqual(r.chips.find(), [], 'no token of plain text')
  })
})

describe('what is read, and when', () => {
  test('nothing is read until a chip is in view; the plain link first', async () => {
    const r = new Rig()
    const a = r.slot('tether://workflow/w_aaaaaaa')
    await tick()
    assert.equal(r.reads, 0)
    assert.equal(text(a), 'tether://workflow/w_aaaaaaa')
    assert.equal(r.chips.listening, true)
  })

  test('in view: "workflow compartilhado · name · N regras"; many chips, ONE reading', async () => {
    const r = new Rig()
    const a = r.slot('tether://workflow/w_aaaaaaa'), b = r.slot('tether://workflow/w_aaaaaaa'), c = r.slot('tether://workflow/w_aaaaaaa')
    r.see(a); r.see(b); r.see(c)
    await tick()
    assert.equal(r.reads, 1, 'one list for every chip')
    for (const s of [a, b, c]) assert.match(text(s), /workflow compartilhado.*Entrega.*3 regras/)
  })

  test('a chip out of view does not read; it pays when it comes back', async () => {
    const r = new Rig()
    const a = r.slot('tether://workflow/w_aaaaaaa')
    r.see(a, false)
    await tick()
    assert.equal(r.reads, 0)
    r.see(a, true)
    await tick()
    assert.equal(r.reads, 1)
  })

  test('the click opens the workflow; the plain link opens it too', async () => {
    const r = new Rig()
    const a = r.slot('tether://workflow/w_aaaaaaa')
    const click = (s: FNode): void => { s.children[0]!.fire('click', { stopPropagation: () => {} }) }
    click(a)
    r.see(a)
    await tick()
    click(a)
    assert.deepEqual(r.opened, ['w_aaaaaaa', 'w_aaaaaaa'])
  })
})

describe('a workflow that is gone', () => {
  test('the card: "workflow compartilhado" on top with its icon, the name in bold, "N regras" (plural right); the click opens the workflow', async () => {
    const r = new Rig()
    r.list = [...r.list, info('w_ccccccc', 'Um só', 1)]
    const a = r.slot('tether://workflow/w_aaaaaaa'), b = r.slot('tether://workflow/w_ccccccc')
    r.see(a); r.see(b)
    await tick()
    const words = (s: FNode): string[] => ['.is-cit-ti', '.is-cit-q', '.is-cit-st'].map((c) => text(s.querySelector(c)!))
    assert.deepEqual(words(a), ['workflow compartilhado', 'Entrega', '3 regras'])
    assert.deepEqual(words(b), ['workflow compartilhado', 'Um só', '1 regra'])
    assert.equal(a.querySelector('.is-cit-src')!.querySelector('[data-icon]')?.dataset.icon, 'list-checks')
    assert.equal(a.querySelectorAll('button').length, 1, 'the whole card is one button')
    a.querySelector('.is-cit')!.fire('click', { stopPropagation: () => {} })
    assert.deepEqual(r.opened, ['w_aaaaaaa'])
  })

  test('gone: a quiet card that opens nothing', async () => {
    const r = new Rig()
    const a = r.slot('tether://workflow/w_zzzzzzz')
    r.see(a)
    await tick()
    assert.equal(text(a.querySelector('.is-cit-gone')!), 'Esse workflow não existe mais')
    assert.equal(a.querySelectorAll('button').length, 0)
  })

  test('says so, quietly, and does not read again for the next chip of the same moment', async () => {
    const r = new Rig()
    const a = r.slot('tether://workflow/w_zzzzzzz'), b = r.slot('tether://workflow/w_zzzzzzz')
    r.see(a); r.see(b)
    await tick()
    assert.equal(text(a), 'Esse workflow não existe mais')
    assert.equal(text(b), 'Esse workflow não existe mais')
    assert.ok(r.reads <= 2, `the list was read ${r.reads} times for two chips`)
    const before = r.reads
    const c = r.slot('tether://workflow/w_zzzzzzz')
    r.see(c)
    await tick()
    assert.equal(r.reads, before, 'inside the window an unknown id costs nothing')
    assert.equal(text(c), 'Esse workflow não existe mais')
  })

  test('the event `workflow` drops the cache: the next ask reads again and finds a workflow an agent made meanwhile', async () => {
    const r = new Rig()
    const a = r.slot('tether://workflow/w_bbbbbbb')
    r.see(a)
    await tick()
    assert.equal(text(a), 'Esse workflow não existe mais')
    r.list = [...r.list, info('w_bbbbbbb', 'Novo', 1)]
    const before = r.reads
    const same = r.slot('tether://workflow/w_bbbbbbb')
    r.see(same)
    await tick()
    assert.equal(r.reads, before, 'no event, no second reading: no timer')
    r.names.invalidate()
    const b = r.slot('tether://workflow/w_bbbbbbb')
    r.see(b)
    await tick()
    assert.match(text(b), /Novo.*1 regra$/)
  })

  test('a list that could not be read is not "gone": the link stays as written, and is tried again later', async () => {
    const r = new Rig()
    r.failing = true
    const a = r.slot('tether://workflow/w_aaaaaaa')
    r.see(a)
    await tick()
    assert.equal(text(a), 'tether://workflow/w_aaaaaaa')
    r.failing = false
    const b = r.slot('tether://workflow/w_aaaaaaa')
    r.see(b)
    await tick()
    assert.match(text(b), /Entrega/)
  })
})

describe('the map is old-marked, not polled', () => {
  test('a write of the window or an issue event marks it old; only the next ask reads', async () => {
    const r = new Rig()
    const a = r.slot('tether://workflow/w_aaaaaaa')
    r.see(a)
    await tick()
    assert.equal(r.reads, 1)
    r.list = [info('w_aaaaaaa', 'Entrega v2', 4)]
    r.names.invalidate()
    await tick()
    assert.equal(r.reads, 1, 'marking is a flag, not a reading')
    const b = r.slot('tether://workflow/w_aaaaaaa')
    r.see(b)
    await tick()
    assert.equal(r.reads, 2)
    assert.match(text(b), /Entrega v2.*4 regras/)
  })

  test('a reading that replaces the map repaints the chips in view, and only those', async () => {
    const r = new Rig()
    const a = r.slot('tether://workflow/w_aaaaaaa'), b = r.slot('tether://workflow/w_aaaaaaa')
    r.see(a); r.see(b)
    await tick()
    r.see(b, false)
    r.list = [info('w_aaaaaaa', 'Entrega v2', 3)]
    await r.names.refresh()
    await tick()
    assert.match(text(a), /Entrega v2/)
    assert.match(text(b), /Entrega(?! v2)/, 'out of view: it waits')
    r.see(b, true)
    await tick()
    assert.match(text(b), /Entrega v2/)
  })

  test('the tabs read the name from the map without asking', async () => {
    const r = new Rig()
    assert.equal(r.names.nameOf('w_aaaaaaa'), undefined)
    await r.names.get('w_aaaaaaa')
    assert.equal(r.names.nameOf('w_aaaaaaa'), 'Entrega')
    assert.equal(r.reads, 1)
  })
})

describe('letting go', () => {
  test('a slot that left the page is dropped; the last chip gives back the hearing; dispose clears all', async () => {
    const r = new Rig()
    const a = r.slot('tether://workflow/w_aaaaaaa'), b = r.slot('tether://workflow/w_aaaaaaa')
    assert.equal(r.chips.alive, 2)
    r.gone.add(a)
    r.see(a)
    assert.equal(r.chips.alive, 1)
    assert.equal(r.chips.listening, true)
    r.gone.add(b)
    r.see(b)
    assert.equal(r.chips.alive, 0)
    assert.equal(r.chips.listening, false)
    const c = r.slot('tether://workflow/w_aaaaaaa')
    assert.equal(r.view.size, 1)
    r.chips.dispose()
    assert.equal(r.view.size, 0)
    assert.equal(r.chips.alive, 0)
    assert.equal(r.chips.draw('tether://workflow/w_aaaaaaa', c as unknown as HTMLElement), false)
  })
})
