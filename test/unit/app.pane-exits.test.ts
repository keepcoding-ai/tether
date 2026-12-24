// What closing and moving a tab do when the PERSON asks (app/renderer/guide-exits.ts, the code main.ts runs for the tab ×,
// "Fechar", closeGuide, "Mover…", the drawer and a drag between frames), in order. The real Desk, PaneShell, situations and
// PaneLeave run over a made-up dock and daemon (support/desk-rig.ts). Adapted from old 592de2f4 and 9796cf2d (which
// targeted pane-exits.ts, never merged): the order of today's close and move is kept, and what a tab would lose now comes
// first. Bundled in memory by esbuild: desk.ts and situations.ts pull the icons (.svg).
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import type { WaitingSlot } from '../../app/shared/api.ts'
import type { DialogAnswer, DialogSpec } from '../../app/shared/dialog.ts'
import type { MoveOp } from '../../app/renderer/move-rules.ts'
import type { LeaveResult, MoveUnit } from '../../app/renderer/pane-leave.ts'
import type { PaneWork, PendingItem } from '../../app/renderer/pane-work.ts'
import type { Reply, SlotState } from '../../src/daemon/protocol.ts'
import { makeDesk, type Desk, type Panel, type Shell } from './support/desk-rig.ts'

interface Exits {
  close(id: string, opts?: { ask?: boolean }): Promise<LeaveResult>
  move(op: MoveOp): Promise<LeaveResult>
  carry(units: () => readonly MoveUnit[]): Promise<LeaveResult>
  closeDesk(ids: readonly string[]): Promise<boolean>
}
interface Bundle {
  createGuideExits(host: Record<string, unknown>): Exits
  paneUnit(source: Desk, id: string, options: object, put: (o: object) => void): MoveUnit
  deskUnits(source: Desk, target: Desk): MoveUnit[]
  Desk: { prototype: object }
  PaneShell: new (content: unknown) => Shell
  closePanelSituation(s: SlotState): DialogSpec
  closeWaitingSituation(w: WaitingSlot, title: string): DialogSpec
  WAITING_CLOSE: string
  leaveSituation(q: unknown): DialogSpec
  leaveNoticeSituation(n: unknown): DialogSpec
  LEAVE_CHOICE: string
  SAVE_CHOICE: string
}

let lib: Bundle
/** What happened, in order. */
let log: string[] = []
let errors: ReturnType<typeof mock.method>
const pageBefore = Object.getOwnPropertyDescriptor(globalThis, 'document')

before(async () => {
  const out = await build({
    stdin: {
      contents: `export * from './guide-exits.ts'
        export { Desk } from './desk.ts'
        export { PaneShell } from './pane-shell.ts'
        export { closeWaitingSituation, WAITING_CLOSE } from './waiting-pane.ts'
        export { closePanelSituation, leaveSituation, leaveNoticeSituation } from './situations.ts'`,
      resolveDir: fileURLToPath(new URL('../../app/renderer', import.meta.url)), loader: 'ts',
    },
    bundle: true, write: false, platform: 'browser', format: 'esm', loader: { '.svg': 'text' }, logLevel: 'silent',
  })
  lib = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.contents).toString('base64')}`)) as Bundle
})

beforeEach(() => {
  log = []
  built = new Map()
  errors = mock.method(console, 'error', () => {})
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ className: '', dataset: {}, append() {} }), body: { classList: { toggle() {} } }, querySelector: () => null } })
})
afterEach(() => {
  errors.mock.restore()
  if (pageBefore) Object.defineProperty(globalThis, 'document', pageBefore)
  else delete (globalThis as { document?: unknown }).document
})

/** Enough turns for every pending step of a request to run. */
const settle = async (): Promise<void> => { for (let i = 0; i < 40; i++) await new Promise(resolve => { setImmediate(resolve) }) }

/** A made-up content: it can hold a draft (`text`) that it gives back by the contract. */
class Content implements PaneWork {
  element = {}
  text = ''
  saves?: () => Promise<boolean>
  /** The text can be saved at the person's choice (`savePending`), and cannot travel; `saveAnswer` is what saving answers. */
  savable = false
  saveAnswer = true
  saved: string[] = []
  readonly id: string
  constructor(id: string) { this.id = id }
  init(): void { log.push(`init ${this.id}`) }
  dispose(): void { log.push(`dispose ${this.id}`) }
  pending(): PendingItem[] {
    const items: PendingItem[] = []
    if (this.text) items.push({ id: `t:${this.text}`, label: 'texto não salvo', movable: !this.savable, ...(this.savable ? { saves: true as const } : {}) })
    if (this.saves) items.push({ id: 'save', label: 'nota não salva', movable: true, mustSave: true })
    return items
  }
  settle(): Promise<boolean> { return this.saves ? this.saves() : Promise.resolve(true) }
  async savePending(): Promise<boolean> {
    if (!this.saveAnswer) return false
    this.saved.push(this.text)
    this.text = ''
    return true
  }
  capture(): unknown { return this.text ? { text: this.text } : undefined }
  restore(draft: unknown): boolean { this.text = (draft as { text: string }).text; return true }
}

/** Every content ever built for a pane id, newest last. */
let built = new Map<string, Content[]>()

/** A desk of made-up contents: `frames` names the panes of each of its frames. */
function deskOf(name: string, frames: Record<string, string[]>): Desk {
  const desk = makeDesk(lib.Desk.prototype, {
    log: line => { log.push(line) },
    build: ({ id }) => {
      const c = new Content(id)
      built.set(id, [...(built.get(id) ?? []), c])
      return new lib.PaneShell(c)
    },
  }, name, Object.fromEntries(Object.entries(frames).map(([id, panes]) => [id, panes.map(p => ({ id: p }))])))
  log = []
  return desk
}

const contentOf = (d: Desk, id: string): Content | undefined => d.getPanel(id)?.shell.content as Content | undefined

const slotOf = (slotId: string, status: SlotState['status'] = 'running'): SlotState => ({ slotId, kind: 'shell', cwd: 'C:\\w', status })

/** The host main.ts gives, over these places (`places` names them by move scope). */
function rig(places: Record<string, Desk>, opts: { slots?: SlotState[] } = {}) {
  const all = Object.values(places)
  const slots = new Map((opts.slots ?? []).map(s => [s.slotId, s]))
  const confirmations: Record<string, string> = {}
  const specs: DialogSpec[] = []
  const marked = new Set<string>()
  const registered: string[] = []
  const waiting = new Set<string>()
  const r = {
    waiting, slots, confirmations, specs, marked, registered,
    /** The answer to each question, by situation (cancel when none). */
    answers: {} as Record<string, DialogAnswer>,
    reply: async (_: { t: string; slotId: string }): Promise<Reply> => ({ t: 'ok', id: 1 }) as Reply,
    /** Runs while the dialog is up. */
    whileAsking: (): void => {},
    exits: undefined as unknown as Exits,
    find: (id: string): Panel | undefined => all.map(d => d.getPanel(id)).find(p => p),
  }
  r.exits = lib.createGuideExits({
    find: r.find,
    content: (id: string) => r.find(id)?.shell.content,
    work: () => 'content',
    ownerOf: () => undefined,
    slot: (id: string) => slots.get(id),
    closing: (id: string) => { log.push(`read closing ${id}`); return () => { log.push(`register ${id}`); registered.push(id) } },
    remove: (p: Panel) => { all.find(d => d.getPanel(p.id) === p)?.removePanel(p) },
    mark: (id: string, on: boolean) => { if (on) marked.add(id); else marked.delete(id) },
    closeSituation: (s: SlotState) => lib.closePanelSituation(s),
    waitingSituation: (id: string) => waiting.has(id) ? lib.closeWaitingSituation({ slotId: id, place: 'terreno', rel: '' }, 'Guia') : undefined,
    leaveSituation: (q: unknown) => lib.leaveSituation(q),
    noticeSituation: (n: unknown) => lib.leaveNoticeSituation(n),
    confirmation: (s: string) => confirmations[s],
    rememberConfirmation: (s: string, c: string) => { log.push(`remember ${s}=${c}`); confirmations[s] = c },
    ask: async (spec: DialogSpec) => {
      log.push(`ask ${spec.situation}`)
      specs.push(spec)
      r.whileAsking()
      return r.answers[spec.situation] ?? ({ choice: 'cancel', remember: false } as DialogAnswer)
    },
    request: (body: { t: string; slotId: string }) => { log.push(`request ${body.t} ${body.slotId} marked=${marked.has(body.slotId)}`); return r.reply(body) },
    scopeDesk: (s: string) => places[s],
    paneOptions: (p: Panel) => ({ id: p.id }),
    timer: (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) },
  })
  return r
}

const REMOVED = (id: string, at = 'd/f'): string[] => [`remove ${id} @${at}`, 'panels changed', `dispose ${id}`]

// ---------- closing ----------

describe('closing', () => {
  test('no pane: nothing is read, registered or asked', async () => {
    const r = rig({ d: deskOf('d', { f: ['a', 'b'] }) })
    const result = await r.exits.close('zzz')
    assert.deepEqual(log, [])
    assert.equal(result.stop?.reason, 'no-pane')
    assert.deepEqual(r.specs, [])
  })

  test('a pane whose slot waits here: asked by every way out (the card, the ×, its desk); cancelled it stays, confirmed it goes', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d })
    r.waiting.add('a')
    for (const go of [() => r.exits.close('a'), () => r.exits.close('a', { ask: false }), () => r.exits.closeDesk(['a', 'b'])]) {
      await go()
      assert.ok(d.getPanel('a'), 'cancelled: it stays')
    }
    assert.deepEqual(r.specs.map(s => s.situation), Array(3).fill('close-waiting-pane'))
    r.answers['close-waiting-pane'] = { choice: lib.WAITING_CLOSE, remember: false } as DialogAnswer
    assert.equal((await r.exits.close('a', { ask: false })).ok, true)
    assert.equal(d.getPanel('a'), undefined)
    assert.ok(d.getPanel('b'))
  })

  test('no slot and nothing typed: removed and marked, and only then registered; nothing asked', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d })
    const result = await r.exits.close('a')
    assert.equal(result.ok, true)
    assert.deepEqual(log, ['read closing a', ...REMOVED('a'), 'register a'])
    assert.ok(r.marked.has('a'))
    assert.deepEqual(r.specs, [])
  })

  test('a slot: the process question, as before; cancelling leaves it open, unmarked and not registered', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d }, { slots: [slotOf('a')] })
    const result = await r.exits.close('a')
    assert.equal(result.stop?.reason, 'cancelled')
    assert.deepEqual(log, ['read closing a', 'ask close-panel-live'])
    assert.ok(d.getPanel('a'))
    assert.equal(r.marked.has('a'), false)
    assert.deepEqual(r.registered, [])
    assert.equal(r.specs[0]?.title, lib.closePanelSituation(slotOf('a')).title)
  })

  test('detach: the daemon is asked nothing, the pane goes', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d }, { slots: [slotOf('a')] })
    r.answers['close-panel-live'] = { choice: 'detach', remember: false } as DialogAnswer
    assert.equal((await r.exits.close('a')).ok, true)
    assert.deepEqual(log, ['read closing a', 'ask close-panel-live', 'read closing a', ...REMOVED('a'), 'register a'])
    assert.ok(r.marked.has('a'))
  })

  for (const choice of ['stop', 'forget'] as const) {
    test(`${choice}: the daemon is asked with the mark already set; the pane goes after its answer`, async () => {
      const d = deskOf('d', { f: ['a', 'b'] })
      const r = rig({ d }, { slots: [slotOf('a', choice === 'stop' ? 'running' : 'exited')] })
      const situation = choice === 'stop' ? 'close-panel-live' : 'close-panel-idle'
      r.answers[situation] = { choice, remember: false } as DialogAnswer
      let answer!: (reply: Reply) => void
      r.reply = () => new Promise(resolve => { answer = resolve })
      const done = r.exits.close('a')
      await settle()
      assert.deepEqual(log.slice(-1), [`request ${choice} a marked=true`])
      assert.ok(d.getPanel('a'))
      answer({ t: 'ok', id: 1 } as Reply)
      assert.equal((await done).ok, true)
      assert.equal(d.getPanel('a'), undefined)
      assert.deepEqual(r.registered, ['a'])
    })
  }

  test("forget: the daemon's event takes the pane before the answer: it is not removed twice, and it is registered", async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d }, { slots: [slotOf('a', 'exited')] })
    r.answers['close-panel-idle'] = { choice: 'forget', remember: false } as DialogAnswer
    r.reply = async ({ slotId }) => { r.slots.delete(slotId); d.removePanel(d.getPanel(slotId)!); return { t: 'ok', id: 1 } as Reply }
    assert.equal((await r.exits.close('a')).ok, true)
    assert.equal(log.filter(l => l.startsWith('remove a')).length, 1)
    assert.deepEqual(r.registered, ['a'])
    assert.ok(r.marked.has('a'))
  })

  test('an answer to remember is kept before the daemon is asked, and answers the next close', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d }, { slots: [slotOf('a'), slotOf('b')] })
    r.answers['close-panel-live'] = { choice: 'stop', remember: true, rememberChoice: 'stop' } as DialogAnswer
    await r.exits.close('a')
    assert.deepEqual(log.slice(1, 4), ['ask close-panel-live', 'remember close-panel-live=stop', 'request stop a marked=true'])
    log = []
    await r.exits.close('b')
    assert.equal(log.some(l => l.startsWith('ask')), false)
    assert.ok(log.includes('request stop b marked=true'))
    assert.equal(d.getPanel('b'), undefined)
  })

  test('ask: false detaches, without reading what was remembered', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d }, { slots: [slotOf('a')] })
    r.confirmations['close-panel-live'] = 'stop'
    assert.equal((await r.exits.close('a', { ask: false })).ok, true)
    assert.equal(log.some(l => l.startsWith('ask') || l.startsWith('request')), false)
    assert.equal(d.getPanel('a'), undefined)
  })

  test('a request that rejects leaves the pane open, unmarked and not registered; the person is told', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d }, { slots: [slotOf('a')] })
    r.answers['close-panel-live'] = { choice: 'stop', remember: false } as DialogAnswer
    r.reply = async () => { throw new Error('gone') }
    const result = await r.exits.close('a')
    assert.equal(result.stop?.reason, 'failed')
    assert.ok(d.getPanel('a'))
    assert.equal(r.marked.has('a'), false)
    assert.deepEqual(r.registered, [])
    await settle()
    assert.equal(r.specs.at(-1)?.situation, lib.leaveNoticeSituation({ message: '', ids: [], retry: false }).situation)
  })

  test('something typed: the question names it first; cancelling keeps the same instance with the text', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d }, { slots: [slotOf('a')] })
    const c = contentOf(d, 'a')!
    c.text = 'rascunho'
    const result = await r.exits.close('a')
    assert.equal(result.stop?.reason, 'cancelled')
    assert.equal(r.specs.length, 1, 'only the question about the loss: the process is not asked about')
    const spec = r.specs[0]!
    assert.equal(spec.title, 'Fechar sem salvar?')
    assert.ok(JSON.stringify(spec).includes('texto não salvo'))
    assert.equal(JSON.stringify(spec).includes('rascunho'), false, 'what was typed never shows')
    assert.equal(contentOf(d, 'a'), c)
    assert.equal(c.text, 'rascunho')
  })

  test('something typed, discarded: then the process question, then it goes', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d }, { slots: [slotOf('a')] })
    contentOf(d, 'a')!.text = 'rascunho'
    r.answers[lib.leaveSituation({ kind: 'close', title: '', message: '', guides: [], cancel: '', confirm: '' }).situation] = { choice: lib.LEAVE_CHOICE, remember: false } as DialogAnswer
    r.answers['close-panel-live'] = { choice: 'detach', remember: false } as DialogAnswer
    assert.equal((await r.exits.close('a')).ok, true)
    assert.deepEqual(r.specs.map(s => s.situation).slice(1), ['close-panel-live'])
    assert.equal(d.getPanel('a'), undefined)
  })

  test('what saves by itself is saved, never offered for discard; not saved, the pane stays', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d })
    const c = contentOf(d, 'a')!
    let saved = false
    c.saves = async () => { saved = true; c.saves = undefined; return true }
    assert.equal((await r.exits.close('a')).ok, true)
    assert.ok(saved)
    assert.deepEqual(r.specs, [])
    const b = contentOf(d, 'b')!
    b.saves = async () => false
    const result = await r.exits.close('b')
    assert.equal(result.stop?.reason, 'unsaved')
    assert.ok(d.getPanel('b'))
    assert.equal((r.specs as DialogSpec[]).some(s => s.situation === lib.leaveSituation({ kind: 'close', title: '', message: '', guides: [], cancel: '', confirm: '' }).situation), false)
  })
})

// ---------- moving ----------

const beside = (o: Partial<Extract<MoveOp, { op: 'pane-beside' }>> = {}): MoveOp =>
  ({ op: 'pane-beside', slotId: 'a', from: 'd1', scope: 'd1', frameId: 'f2', reference: 'c', direction: 'right', ...o })

describe('moving a pane', () => {
  test('in its own frame dockview moves it: the same instance, nothing removed, nothing asked', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const r = rig({ d1 })
    const was = d1.getPanel('a')!
    contentOf(d1, 'a')!.text = 'rascunho'
    const ref = d1.getPanel('b')!
    assert.equal((await r.exits.move(beside({ frameId: 'f1', reference: 'b', direction: 'below' }))).ok, true)
    assert.deepEqual(log, [`moveTo a bottom ${ref.group.id}`])
    assert.equal(d1.getPanel('a'), was)
    assert.deepEqual(r.specs, [])
  })

  test('to another frame: removed and disposed, then built there; the emptied frame goes after', async () => {
    const d1 = deskOf('d1', { f1: ['a'], f2: ['c'] })
    const r = rig({ d1 })
    const was = contentOf(d1, 'a')
    assert.equal((await r.exits.move(beside())).ok, true)
    assert.deepEqual(log.slice(0, 5), [...REMOVED('a', 'd1/f1'), 'add a @d1/f2 right c', 'init a'])
    await settle()
    assert.ok(log.includes('frame gone d1/f1'))
    assert.notEqual(contentOf(d1, 'a'), was)
    assert.equal(d1.activeFrame?.id, 'f2')
  })

  test('what is typed goes with it, with no question', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const r = rig({ d1 })
    contentOf(d1, 'a')!.text = 'rascunho'
    assert.equal((await r.exits.move(beside())).ok, true)
    assert.deepEqual(r.specs, [])
    assert.equal(d1.frameOf('a')?.id, 'f2')
    assert.equal(contentOf(d1, 'a')!.text, 'rascunho')
  })

  test('to a new frame of another desk: removed first, then the frame is made', async () => {
    const d2 = deskOf('d2', { f1: ['c'] })
    const r = rig({ d1: deskOf('d1', { f1: ['a', 'b'] }), d2 })
    assert.equal((await r.exits.move({ op: 'pane-new-frame', slotId: 'a', from: 'd1', scope: 'd2', direction: 'right' })).ok, true)
    assert.deepEqual(log.slice(0, 6), [...REMOVED('a', 'd1/f1'), 'new frame d2/frame-1', 'add a @d2/frame-1', 'init a'])
    assert.equal(d2.activeFrame?.id, 'frame-1')
  })

  test('the destination refuses it: back into its group, with its draft; the person is told', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    d1.frames.get('f2')!.dock.refuses.add('a')
    const r = rig({ d1 })
    contentOf(d1, 'a')!.text = 'rascunho'
    const group = d1.getPanel('a')!.group
    const result = await r.exits.move(beside())
    assert.equal(result.ok, false)
    assert.equal(result.stop?.step, 'add')
    assert.equal(d1.getPanel('a')!.group, group)
    assert.equal(contentOf(d1, 'a')!.text, 'rascunho')
    await settle()
    assert.equal(r.specs.length, 1)
  })

  test('its group is gone with it: back into its frame', async () => {
    const d1 = deskOf('d1', { f1: ['a'], f2: ['c'] })
    d1.frames.get('f2')!.dock.refuses.add('a')
    const r = rig({ d1 })
    assert.equal((await r.exits.move(beside())).ok, false)
    await settle()
    assert.equal(d1.frameOf('a')?.id, 'f1')
  })

  const refusals: Array<[string, MoveOp, string]> = [
    ['the place is gone', beside({ scope: 'x' }), 'A mesa de destino não existe mais.'],
    ['the pane is gone', beside({ slotId: 'x' }), 'O painel não está mais lá.'],
    ['the reference is gone', beside({ reference: 'x' }), 'O quadro de destino mudou; abra o Mover… de novo.'],
    ['the target frame is gone', beside({ frameId: 'x' }), 'O quadro de destino mudou; abra o Mover… de novo.'],
    ['the moved frame is gone', { op: 'frame-new', frameId: 'x', from: 'd1', scope: 'd1', direction: 'right' }, 'O quadro não está mais lá.'],
    ['the reference frame is gone', { op: 'frame-beside', frameId: 'f1', from: 'd1', scope: 'd1', referenceFrame: 'x', direction: 'right' }, 'O quadro de destino mudou; abra o Mover… de novo.'],
  ]
  for (const [name, op, message] of refusals) {
    test(`${name}: nothing moves, and the refusal says why (the caller shows it)`, async () => {
      const r = rig({ d1: deskOf('d1', { f1: ['a', 'b'], f2: ['c'] }) })
      const result = await r.exits.move(op)
      assert.equal(result.stop?.reason, 'refused')
      assert.equal(result.stop?.refusal, message)
      assert.deepEqual(log, [])
    })
  }
})

describe('moving a whole frame', () => {
  test('at the edge of a desk: every pane is removed, then the frame is made and loaded, drafts carried', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const d2 = deskOf('d2', { f1: ['z'] })
    const r = rig({ d1, d2 })
    contentOf(d1, 'b')!.text = 'rascunho'
    const result = await r.exits.move({ op: 'frame-new', frameId: 'f1', from: 'd1', scope: 'd2', direction: 'right' })
    assert.equal(result.ok, true)
    assert.deepEqual(log.slice(0, 9), [...REMOVED('a', 'd1/f1'), ...REMOVED('b', 'd1/f1'), 'new frame d2/frame-1', 'load a,b @d2/frame-1', 'init a'])
    assert.equal(d2.activeFrame?.id, 'frame-1')
    assert.equal(contentOf(d2, 'b')!.text, 'rascunho')
  })

  test('beside another frame', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const r = rig({ d1 })
    assert.equal((await r.exits.move({ op: 'frame-beside', frameId: 'f1', from: 'd1', scope: 'd1', referenceFrame: 'f2', direction: 'right' })).ok, true)
    assert.equal(d1.frameOf('a')?.id, 'frame-1')
    assert.equal(d1.frameOf('b')?.id, 'frame-1')
  })

  test('the destination refuses the view and its panes: the emptied frame takes them back', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const d2 = deskOf('d2', { f1: [] })
    d2.frames.get('f1')!.dock.refuses.add('a')
    const r = rig({ d1, d2 })
    contentOf(d1, 'a')!.text = 'rascunho'
    assert.equal((await r.exits.move({ op: 'frame-new', frameId: 'f1', from: 'd1', scope: 'd2', direction: 'right' })).ok, false)
    assert.equal(d1.frameOf('a')?.id, 'f1')
    assert.equal(d1.frameOf('b')?.id, 'f1')
    assert.equal(contentOf(d1, 'a')!.text, 'rascunho')
  })
})

describe('carry (the drawer, a drag between frames)', () => {
  test('one unit per pane: the draft goes with it', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'] })
    const drawer = deskOf('drawer', { f1: ['z'] })
    const r = rig({ d1, drawer })
    contentOf(d1, 'a')!.text = 'rascunho'
    const result = await r.exits.carry(() => (d1.getPanel('a') ? [lib.paneUnit(d1, 'a', { id: 'a' }, o => { drawer.addPanel(o as { id: string }) })] : []))
    assert.equal(result.ok, true)
    assert.equal(d1.getPanel('a'), undefined)
    assert.equal(contentOf(drawer, 'a')!.text, 'rascunho')
  })
})

describe('closing a desk: its work goes to the neighbour', () => {
  test('frame by frame, each draft with its pane, with no question', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const d2 = deskOf('d2', { f1: ['z'] })
    const r = rig({ d1, d2 })
    contentOf(d1, 'a')!.text = 'um'
    contentOf(d1, 'c')!.text = 'dois'
    const result = await r.exits.carry(() => lib.deskUnits(d1, d2))
    assert.equal(result.ok, true)
    assert.deepEqual(r.specs, [])
    assert.deepEqual([d1.getPanel('a'), d1.getPanel('c')], [undefined, undefined])
    assert.deepEqual([contentOf(d2, 'a')!.text, contentOf(d2, 'c')!.text], ['um', 'dois'])
    assert.notEqual(d2.frameOf('a')?.id, d2.frameOf('c')?.id, 'the frames travel as frames')
  })

  test('what cannot travel is asked about first; cancelled, nothing leaves the desk', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const d2 = deskOf('d2', { f1: ['z'] })
    const r = rig({ d1, d2 })
    const c = contentOf(d1, 'c')!
    c.savable = true
    c.text = 'rascunho'
    const result = await r.exits.carry(() => lib.deskUnits(d1, d2))
    assert.equal(result.stop?.reason, 'cancelled')
    assert.equal(r.specs[0]!.title, 'Mover mesmo assim?')
    assert.deepEqual(r.specs[0]!.choices.map(ch => ch.id), ['save', 'leave'])
    assert.deepEqual([d1.frameOf('a')?.id, d1.frameOf('c')?.id, d2.getPanel('a')], ['f1', 'f2', undefined])
    assert.equal(contentOf(d1, 'c'), c)
  })
})

describe('closing a desk and stopping its panes', () => {
  const CLOSE = (): string => lib.leaveSituation({ kind: 'close', title: '', message: '', guides: [], cancel: '', confirm: '' }).situation

  test('nothing typed: nothing asked and nothing closed here (the desk takes its panes away)', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d }, { slots: [slotOf('a')] })
    assert.equal(await r.exits.closeDesk(['a', 'b']), true)
    assert.deepEqual(r.specs, [])
    assert.ok(d.getPanel('a') && d.getPanel('b'))
  })

  test('something typed: the same question as the ×; cancelled, the desk stays and so does the text', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d }, { slots: [slotOf('a')] })
    const c = contentOf(d, 'a')!
    c.text = 'rascunho'
    assert.equal(await r.exits.closeDesk(['a', 'b']), false)
    assert.deepEqual(r.specs.map(s => s.situation), [CLOSE()])
    assert.equal(r.specs[0]!.title, 'Fechar sem salvar?')
    assert.deepEqual([contentOf(d, 'a'), c.text, !!d.getPanel('b')], [c, 'rascunho', true])
  })

  test('discarded: the tab closes with no process question (the desk stops it), and the desk may go', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d }, { slots: [slotOf('a')] })
    contentOf(d, 'a')!.text = 'rascunho'
    r.answers[CLOSE()] = { choice: lib.LEAVE_CHOICE, remember: false } as DialogAnswer
    assert.equal(await r.exits.closeDesk(['a', 'b']), true)
    assert.deepEqual(r.specs.map(s => s.situation), [CLOSE()])
    assert.equal(d.getPanel('a'), undefined)
    assert.ok(!log.some(l => l.startsWith('request')), 'no process is touched here')
  })

  test('saved at the choice: written, then the desk may go; not saved, the desk stays', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d })
    const c = contentOf(d, 'a')!
    c.savable = true
    c.text = 'rascunho'
    c.saveAnswer = false
    r.answers[CLOSE()] = { choice: lib.SAVE_CHOICE, remember: false } as DialogAnswer
    assert.equal(await r.exits.closeDesk(['a', 'b']), false)
    assert.equal(contentOf(d, 'a'), c)
    c.saveAnswer = true
    assert.equal(await r.exits.closeDesk(['a', 'b']), true)
    assert.deepEqual(c.saved, ['rascunho'])
  })
})

describe('save, discard or cancel', () => {
  const LEAVE = (kind: 'close' | 'move'): string => lib.leaveSituation({ kind, title: '', message: '', guides: [], cancel: '', confirm: '' }).situation
  const choices = (spec: DialogSpec | undefined): string[] => (spec?.choices ?? []).map(c => `${c.id}:${c.label}`)

  test('closing what can be saved: "Salvar e fechar" saves, then the process question, then it goes', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d }, { slots: [slotOf('a')] })
    const c = contentOf(d, 'a')!
    c.savable = true
    c.text = 'rascunho'
    r.answers[LEAVE('close')] = { choice: lib.SAVE_CHOICE, remember: false } as DialogAnswer
    r.answers['close-panel-live'] = { choice: 'detach', remember: false } as DialogAnswer
    assert.equal((await r.exits.close('a')).ok, true)
    assert.deepEqual(choices(r.specs[0]), ['save:Salvar e fechar', 'leave:Descartar e fechar'])
    assert.equal(r.specs[0]!.cancelLabel, 'Cancelar')
    assert.equal(JSON.stringify(r.specs[0]).includes('rascunho'), false, 'what was typed never shows')
    assert.deepEqual(r.specs.map(s => s.situation).slice(1), ['close-panel-live'])
    assert.deepEqual(c.saved, ['rascunho'])
    assert.equal(d.getPanel('a'), undefined)
  })

  test('saving fails: the tab stays with its text, and the notice says why', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d })
    const c = contentOf(d, 'a')!
    c.savable = true
    c.saveAnswer = false
    c.text = 'rascunho'
    r.answers[LEAVE('close')] = { choice: lib.SAVE_CHOICE, remember: false } as DialogAnswer
    const result = await r.exits.close('a')
    assert.deepEqual([result.stop?.reason, result.stop?.step], ['unsaved', 'save'])
    assert.equal(contentOf(d, 'a'), c)
    assert.equal(c.text, 'rascunho')
    await settle()
    const notice = r.specs.at(-1)!
    assert.equal(notice.situation, lib.leaveNoticeSituation({ message: '', ids: [], retry: false }).situation)
    assert.equal(notice.message, 'Não deu para salvar: texto não salvo. A guia continua aberta.')
    assert.deepEqual(r.registered, [])
  })

  test('moving what can be saved and cannot travel: "Salvar e mover" saves, then it goes', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'] })
    const d2 = deskOf('d2', { f1: ['c'] })
    const r = rig({ d1, d2 })
    const c = contentOf(d1, 'a')!
    c.savable = true
    c.text = 'rascunho'
    r.answers[LEAVE('move')] = { choice: lib.SAVE_CHOICE, remember: false } as DialogAnswer
    assert.equal((await r.exits.move({ op: 'pane-new-frame', slotId: 'a', from: 'd1', scope: 'd2', direction: 'right' })).ok, true)
    assert.deepEqual(choices(r.specs[0]), ['save:Salvar e mover', 'leave:Mover mesmo assim'])
    assert.deepEqual(c.saved, ['rascunho'])
    assert.ok(d2.getPanel('a'))
  })

  test('something that cannot be saved: only cancel and discard', async () => {
    const d = deskOf('d', { f: ['a', 'b'] })
    const r = rig({ d })
    contentOf(d, 'a')!.text = 'um'
    assert.equal((await r.exits.close('a')).stop?.reason, 'cancelled')
    assert.deepEqual(choices(r.specs[0]), ['leave:Descartar e fechar'])
    assert.ok(d.getPanel('a'))
  })
})
