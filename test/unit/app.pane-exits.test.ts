// What closing and moving a pane do today, in order (app/renderer/pane-exits.ts, the code main.ts runs). The real Desk,
// PaneShell and situations run over a made-up dock, page and daemon. "today: …" names a known defect that stays as it is
// here, not a rule. Bundled in memory by esbuild: desk.ts and situations.ts pull the icons (.svg), and the bundle's types
// need the DOM, so the few that are used are spelled here.
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import type { DialogAnswer, DialogSpec } from '../../app/shared/dialog.ts'
import type { MoveOp } from '../../app/renderer/move-rules.ts'
import type { Reply, SlotState } from '../../src/daemon/protocol.ts'

interface Options { id: string; title?: string; position?: { referencePanel?: string; direction?: string; referenceGroup?: Group } }
interface Group { id: string; panels: Panel[] }
interface Panel { id: string; group: Group; shell: Shell; api: { setActive(): void; moveTo(to: { group: Group; position: string }): void } }
interface Shell { readonly content: object; init(p: unknown): void; dispose(): void }
interface View { panels: Record<string, { id: string; title?: string }>; group: string }
interface Frame { id: string; dock: Dock; element: { classList: { toggle(): void } } }
interface Desk {
  frames: Map<string, Frame>
  readonly panels: Panel[]
  readonly activeFrame: Frame | undefined
  getPanel(id: string): Panel | undefined
  frameOf(id: string): Frame | undefined
  addPanel(o: Options): Panel
  removePanel(p: Panel): void
  wireFrame(f: Frame): void
}
interface Entry { key: string; reopen(): boolean }
interface Close {
  closePanel(id: string, opts?: { ask?: boolean }): Promise<void>
  closeGuideQuiet(id: string, process: 'keep' | 'stop'): Promise<void>
  closeGuide(id: string): void
  closeSlotless(id: string): void
  removeAnyPanel(p: Panel): void
  closedByPerson: Set<string>
  closedFrom: Map<string, string>
  closedPanes: Array<Entry & { paneId: string }>
}
interface Bundle {
  createPaneClose(deps: Record<string, unknown>): Close
  createPaneMover(deps: Record<string, unknown>): { runMove(op: MoveOp, id: string): Promise<boolean> }
  Desk: { prototype: object }
  PaneShell: new (content: unknown) => Shell
  closePanelSituation(s: SlotState): DialogSpec
  moveFailedSituation(m: string): DialogSpec
}

let lib: Bundle
/** What happened, in order. */
let log: string[] = []
let errors: ReturnType<typeof mock.method>
const errorTexts = (): string[] => errors.mock.calls.map(c => String(c.arguments[0]))
const pageBefore = Object.getOwnPropertyDescriptor(globalThis, 'document')

before(async () => {
  const out = await build({
    stdin: {
      contents: `export * from './pane-exits.ts'
        export { Desk } from './desk.ts'
        export { PaneShell } from './pane-shell.ts'
        export { closePanelSituation, moveFailedSituation } from './situations.ts'`,
      resolveDir: fileURLToPath(new URL('../../app/renderer', import.meta.url)), loader: 'ts',
    },
    bundle: true, write: false, platform: 'browser', format: 'esm', loader: { '.svg': 'text' }, logLevel: 'silent',
  })
  lib = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.contents).toString('base64')}`)) as Bundle
})

beforeEach(() => {
  log = []
  errors = mock.method(console, 'error', () => {})
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ className: '', dataset: {}, append() {} }) } })
})
afterEach(() => {
  errors.mock.restore()
  if (pageBefore) Object.defineProperty(globalThis, 'document', pageBefore)
  else delete (globalThis as { document?: unknown }).document
})

/** Enough turns for every pending step of a request to run. */
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve() }

let groups = 0

/** A frame's dockview: real shells, and dockview's order on removal (off the list, the event, then the content goes). */
class Dock {
  groups: Group[] = []
  /** Panes it refuses to build. */
  refuses = new Set<string>()
  /** How often it refuses (fewer than one attempt each when it should recover). */
  refusals = Infinity
  private readonly removed: Array<() => void> = []
  private readonly name: string
  constructor(name: string) { this.name = name }

  get panels(): Panel[] { return this.groups.flatMap(g => g.panels) }
  getPanel(id: string): Panel | undefined { return this.panels.find(p => p.id === id) }

  addPanel(o: Options): Panel {
    const { referencePanel, referenceGroup, direction } = o.position ?? {}
    const where = referenceGroup ? ` in ${referenceGroup.id}` : referencePanel ? ` ${direction} ${referencePanel}` : ''
    if (this.refuses.has(o.id) && this.refusals-- > 0) { log.push(`refuse ${o.id} @${this.name}${where}`); throw new Error(`no room for ${o.id}`) }
    log.push(`add ${o.id} @${this.name}${where}`)
    const near = referenceGroup ?? (referencePanel ? (direction === 'within' ? this.getPanel(referencePanel)?.group : undefined) : this.groups[0])
    return this.put(o.id, near ?? this.newGroup(`g${++groups}`))
  }

  private newGroup(id: string): Group { const g: Group = { id, panels: [] }; this.groups.push(g); return g }

  private put(id: string, group: Group): Panel {
    const shell = new lib.PaneShell({ element: {}, init: () => { log.push(`init ${id}`) }, dispose: () => { log.push(`dispose ${id}`) } })
    const panel: Panel = {
      id, group, shell,
      api: {
        setActive: () => { log.push(`active ${id}`) },
        moveTo: to => { log.push(`moveTo ${id} ${to.position} ${to.group.id}`) },
      },
    }
    shell.init({ api: { id } })
    group.panels.push(panel)
    return panel
  }

  removePanel(p: Panel): void {
    p.group.panels = p.group.panels.filter(x => x !== p)
    log.push(`remove ${p.id} @${this.name}`)
    for (const l of this.removed) l()
    p.shell.dispose()
    this.groups = this.groups.filter(g => g.panels.length > 0)
  }

  toJSON(): View { return { panels: Object.fromEntries(this.panels.map(p => [p.id, { id: p.id }])), group: this.groups[0]?.id ?? '' } }
  fromJSON(view: View): void {
    log.push(`load ${Object.keys(view.panels).join(',')} @${this.name}`)
    if (Object.keys(view.panels).some(id => this.refuses.has(id))) throw new Error('view refused')
    const g = this.newGroup(view.group)
    for (const id of Object.keys(view.panels)) this.put(id, g)
  }
  clear(): void { for (const p of this.panels) this.removePanel(p) }

  onDidRemovePanel(l: () => void): void { this.removed.push(l) }
  onDidAddPanel(): void {}
  onDidLayoutChange(): void {}
  onDidActivePanelChange(): void {}
  onUnhandledDragOver(): void {}
  onDidDrop(): void {}
  onDidMovePanel(): void {}
}

/** The real Desk without its constructor: `frames` names the panes of each of its frames. */
function deskOf(name: string, frames: Record<string, string[]>): Desk {
  const map = new Map<string, Frame>()
  const desk = Object.create(lib.Desk.prototype) as Desk
  const newFrame = (id: string): Frame => {
    log.push(`new frame ${name}/${id}`)
    const f: Frame = { id, dock: new Dock(`${name}/${id}`), element: { classList: { toggle() {} } } }
    desk.wireFrame(f)
    return f
  }
  Object.assign(desk, {
    frames: map,
    pendingViews: {},
    host: { onPanelsChange: () => { log.push('panels changed') }, onLayoutChange() {} },
    grid: {
      get panels() { return [...map.values()] },
      toJSON: () => ({ grid: { orientation: 'HORIZONTAL', root: { type: 'branch', data: [...map.keys()].map(id => ({ type: 'leaf', data: { id } })) } } }),
      addPanel: (o: { id: string }) => newFrame(o.id),
      removePanel: (f: Frame) => { log.push(`frame gone ${name}/${f.id}`); map.delete(f.id) },
    },
  })
  for (const [id, panes] of Object.entries(frames)) {
    const f = newFrame(id)
    for (const p of panes) f.dock.addPanel({ id: p })
  }
  log = []
  return desk
}

// ---------- closing ----------

const slotOf = (slotId: string, status: SlotState['status'] = 'running'): SlotState => ({ slotId, kind: 'shell', cwd: 'C:\\w', status })

function closing(opts: { slots?: SlotState[]; pad?: Desk; drawer?: Desk; type?: (id: string) => { closedEntry?(id: string): Entry | undefined } | undefined } = {}) {
  const desk = deskOf('d', { f: ['a', 'b'] })
  const slots = new Map((opts.slots ?? []).map(s => [s.slotId, s]))
  const confirmations: Record<string, string> = {}
  const specs: DialogSpec[] = []
  const rig = {
    desk, slots, confirmations, specs,
    answer: { choice: 'cancel', remember: false } as DialogAnswer,
    reply: async (_: { t: string; slotId: string }): Promise<Reply> => ({ t: 'ok', id: 1 }) as Reply,
    /** Runs while the dialog is up. */
    whileAsking: (): void => {},
    deskNow: 'desk-1' as string | undefined,
    close: undefined as unknown as Close,
  }
  const find = (id: string): Panel | undefined => desk.getPanel(id) ?? opts.drawer?.getPanel(id) ?? opts.pad?.getPanel(id)
  rig.close = lib.createPaneClose({
    find,
    slot: (id: string) => slots.get(id),
    type: (id: string) => {
      log.push(`type ${id}`)
      return opts.type ? opts.type(id) : { closedEntry: () => ({ key: `k:${id}`, reopen: () => true }) }
    },
    deskOf: () => { log.push('desk of'); return rig.deskNow },
    desks: () => [{ id: 'desk-1', kind: 'queue' }, { id: 'regency', kind: 'system' }],
    padDesk: (id: string) => (opts.pad?.getPanel(id) ? opts.pad : undefined),
    drawerDesk: () => opts.drawer,
    removeFromDesks: (p: Panel) => desk.removePanel(p),
    closeSituation: (s: SlotState) => { log.push('situation'); return lib.closePanelSituation(s) },
    confirmation: (s: string) => { log.push(`confirmation ${s}`); return confirmations[s] },
    rememberConfirmation: (s: string, c: string) => { log.push(`remember ${s}=${c}`); confirmations[s] = c },
    ask: async (spec: DialogSpec) => { log.push(`ask ${spec.situation}`); specs.push(spec); rig.whileAsking(); return rig.answer },
    request: (body: { t: string; slotId: string }) => {
      log.push(`request ${body.t} ${body.slotId} marked=${rig.close.closedByPerson.has(body.slotId)}`)
      return rig.reply(body)
    },
  })
  return rig
}

const REGISTERED = ['desk of', 'type a']
const REMOVED = ['remove a @d/f', 'panels changed', 'dispose a']

describe('closePanel', () => {
  test('no pane: nothing is read, registered or asked', async () => {
    const r = closing()
    await r.close.closePanel('zzz')
    assert.deepEqual(log, [])
    assert.equal(r.close.closedPanes.length, 0)
  })

  test('no slot: registered, marked and removed before it returns', async () => {
    const r = closing()
    const done = r.close.closePanel('a')
    assert.deepEqual(log, [...REGISTERED, ...REMOVED])
    assert.ok(r.close.closedByPerson.has('a'))
    assert.equal(r.close.closedFrom.get('a'), 'desk-1')
    assert.equal(await done, undefined)
  })

  test('a slot: registered and marked, then the question, all before it returns; cancelling removes only the mark', async () => {
    const r = closing({ slots: [slotOf('a')] })
    const done = r.close.closePanel('a')
    const asked = [...REGISTERED, 'situation', 'confirmation close-panel-live', 'ask close-panel-live']
    assert.deepEqual(log, asked)
    assert.ok(r.close.closedByPerson.has('a'))
    await done
    assert.deepEqual(log, asked)
    assert.ok(r.desk.getPanel('a'))
    assert.equal(r.close.closedByPerson.has('a'), false)
    assert.equal(r.specs[0]?.title, lib.closePanelSituation(slotOf('a')).title)
  })

  test('today: what a cancelled close registered stays registered', async () => {
    const r = closing({ slots: [slotOf('a')] })
    await r.close.closePanel('a')
    assert.deepEqual(r.close.closedPanes.map(c => c.paneId), ['a'])
    assert.equal(r.close.closedFrom.get('a'), 'desk-1')
  })

  test('detach: the daemon is asked nothing', async () => {
    const r = closing({ slots: [slotOf('a')] })
    r.answer = { choice: 'detach', remember: false } as DialogAnswer
    await r.close.closePanel('a')
    assert.deepEqual(log.slice(5), REMOVED)
    assert.ok(r.close.closedByPerson.has('a'))
  })

  for (const choice of ['stop', 'forget'] as const) {
    test(`${choice}: the daemon is asked, with the mark already set; the pane goes after its answer`, async () => {
      const r = closing({ slots: [slotOf('a', choice === 'stop' ? 'running' : 'exited')] })
      r.answer = { choice, remember: false } as DialogAnswer
      let answer!: (reply: Reply) => void
      r.reply = () => new Promise(resolve => { answer = resolve })
      const done = r.close.closePanel('a')
      await settle()
      assert.deepEqual(log.slice(5), [`request ${choice} a marked=true`])
      assert.ok(r.desk.getPanel('a'))
      answer({ t: 'ok', id: 1 } as Reply)
      await done
      assert.deepEqual(log.slice(6), REMOVED)
    })

    test(`today: ${choice} answered with an error closes the pane all the same`, async () => {
      const r = closing({ slots: [slotOf('a', choice === 'stop' ? 'running' : 'exited')] })
      r.answer = { choice, remember: false } as DialogAnswer
      r.reply = async () => ({ t: 'error', id: 1, code: 'unknown-slot', message: 'x' }) as Reply
      await r.close.closePanel('a')
      assert.equal(r.desk.getPanel('a'), undefined)
      assert.ok(r.close.closedByPerson.has('a'))
      assert.equal(errors.mock.callCount(), 0)
    })
  }

  test('today: a request that rejects leaves the pane open, marked and registered; the caller gets the error', async () => {
    const r = closing({ slots: [slotOf('a')] })
    r.answer = { choice: 'stop', remember: false } as DialogAnswer
    r.reply = async () => { throw new Error('gone') }
    await assert.rejects(r.close.closePanel('a'), /gone/)
    assert.ok(r.desk.getPanel('a'))
    assert.ok(r.close.closedByPerson.has('a'))
    assert.equal(r.close.closedPanes.length, 1)
  })

  test('an answer to remember is kept before the daemon is asked, and answers the next close', async () => {
    const r = closing({ slots: [slotOf('a'), slotOf('b')] })
    r.answer = { choice: 'stop', remember: true, rememberChoice: 'stop' } as DialogAnswer
    await r.close.closePanel('a')
    assert.deepEqual(log.slice(4), ['ask close-panel-live', 'remember close-panel-live=stop', 'request stop a marked=true', ...REMOVED])
    log = []
    await r.close.closePanel('b')
    assert.deepEqual(log, ['desk of', 'type b', 'situation', 'confirmation close-panel-live', 'request stop b marked=true', 'remove b @d/f', 'panels changed', 'dispose b'])
  })

  test('a remembered answer the dialog does not offer is asked again', async () => {
    const r = closing({ slots: [slotOf('a')] })
    r.confirmations['close-panel-live'] = 'forget'
    await r.close.closePanel('a')
    assert.equal(r.specs.length, 1)
    assert.ok(r.desk.getPanel('a'))
  })

  test('ask: false detaches, without reading what was remembered', async () => {
    const r = closing({ slots: [slotOf('a')] })
    r.confirmations['close-panel-live'] = 'stop'
    const done = r.close.closePanel('a', { ask: false })
    assert.deepEqual(log, [...REGISTERED, 'situation'])
    await done
    assert.deepEqual(log, [...REGISTERED, 'situation', ...REMOVED])
  })

  test("forget: the daemon's event takes the pane before the answer: it is not removed twice, and the mark stays", async () => {
    const r = closing({ slots: [slotOf('a', 'exited')] })
    r.answer = { choice: 'forget', remember: false } as DialogAnswer
    r.reply = async ({ slotId }) => {
      r.slots.delete(slotId)
      r.close.removeAnyPanel(r.desk.getPanel(slotId)!)
      return { t: 'ok', id: 1 } as Reply
    }
    await r.close.closePanel('a')
    assert.deepEqual(log.slice(5), ['request forget a marked=true', ...REMOVED])
    assert.ok(r.close.closedByPerson.has('a'))
  })

  test('the pane goes away while the question is up: the answer is still carried out, and nothing is removed twice', async () => {
    const r = closing({ slots: [slotOf('a')] })
    r.answer = { choice: 'stop', remember: false } as DialogAnswer
    r.whileAsking = () => { r.desk.removePanel(r.desk.getPanel('a')!) }
    await r.close.closePanel('a')
    assert.deepEqual(log.slice(4), ['ask close-panel-live', ...REMOVED, 'request stop a marked=true'])
  })
})

describe('closeGuideQuiet, closeGuide, closeSlotless', () => {
  test('keep: the slot is left alone; removed before it returns', async () => {
    const r = closing({ slots: [slotOf('a')] })
    const done = r.close.closeGuideQuiet('a', 'keep')
    assert.deepEqual(log, [...REGISTERED, ...REMOVED])
    await done
    assert.ok(r.close.closedByPerson.has('a'))
  })

  test('today: stop waits for the daemon and ignores an error reply', async () => {
    const r = closing({ slots: [slotOf('a')] })
    r.reply = async () => ({ t: 'error', id: 1, code: 'unknown-slot', message: 'x' }) as Reply
    const done = r.close.closeGuideQuiet('a', 'stop')
    assert.deepEqual(log, [...REGISTERED, 'request stop a marked=true'])
    assert.ok(r.desk.getPanel('a'))
    await done
    assert.deepEqual(log.slice(3), REMOVED)
  })

  test('stop with no slot just removes; with no pane, nothing happens; gone during the stop, nothing is removed twice', async () => {
    const r = closing({ slots: [slotOf('b')] })
    await r.close.closeGuideQuiet('a', 'stop')
    assert.deepEqual(log, [...REGISTERED, ...REMOVED])
    log = []
    await r.close.closeGuideQuiet('a', 'stop')
    assert.equal(log.length, 0)
    r.reply = async () => { r.desk.removePanel(r.desk.getPanel('b')!); return { t: 'ok', id: 1 } as Reply }
    await r.close.closeGuideQuiet('b', 'stop')
    assert.equal(log.filter(l => l.startsWith('remove b')).length, 1)
  })

  test('closeGuide: a slot is asked about, a pane with none just goes', async () => {
    const r = closing({ slots: [slotOf('a')] })
    r.close.closeGuide('a')
    assert.equal(r.specs.length, 1)
    await settle()
    assert.ok(r.desk.getPanel('a'))
    r.close.closeGuide('b')
    assert.equal(r.desk.getPanel('b'), undefined)
  })

  test('closeSlotless: registered, marked, removed, at once', () => {
    const r = closing()
    assert.equal(r.close.closeSlotless('a'), undefined)
    assert.deepEqual(log, [...REGISTERED, ...REMOVED])
    assert.ok(r.close.closedByPerson.has('a'))
  })

  test('today: closeSlotless with no pane still registers the close, without the mark', () => {
    const r = closing()
    r.close.closeSlotless('zzz')
    assert.deepEqual(log, ['desk of', 'type zzz'])
    assert.equal(r.close.closedByPerson.size, 0)
    assert.deepEqual(r.close.closedPanes.map(c => c.paneId), ['zzz'])
    assert.equal(r.close.closedFrom.get('zzz'), 'desk-1')
  })

  test('removeAnyPanel: the pad, then the drawer, then the desks', () => {
    // Every place has an `a`, so only the order decides which one goes.
    const pad = deskOf('pad', { f: ['a'] })
    const drawer = deskOf('drawer', { f: ['a'] })
    const r = closing({ pad, drawer })
    const any = r.desk.getPanel('a')!
    r.close.removeAnyPanel(pad.getPanel('a')!)
    r.close.removeAnyPanel(drawer.getPanel('a')!)
    r.close.removeAnyPanel(any)
    assert.deepEqual(log.filter(l => l.startsWith('remove')), ['remove a @pad/f', 'remove a @drawer/f', 'remove a @d/f'])
  })
})

describe('what closing leaves to reopen', () => {
  test('the same key moves to the end, with the pane that closed last', () => {
    const r = closing({ type: id => ({ closedEntry: () => ({ key: id === 'x2' ? 'x1' : id, reopen: () => true }) }) })
    for (const id of ['x1', 'y', 'x2']) r.close.closeSlotless(id)
    assert.deepEqual(r.close.closedPanes.map(c => [c.key, c.paneId]), [['y', 'y'], ['x1', 'x2']])
  })

  test('the last 50 entries; the last 200 desks, a pane closed again counting as new', () => {
    const r = closing()
    for (let i = 0; i < 200; i++) r.close.closeSlotless(`p${i}`)
    assert.equal(r.close.closedPanes.length, 50)
    assert.equal(r.close.closedPanes[0]?.paneId, 'p150')
    assert.equal(r.close.closedFrom.size, 200)
    r.close.closeSlotless('p0')
    r.close.closeSlotless('p200')
    assert.equal(r.close.closedFrom.size, 200)
    assert.ok(r.close.closedFrom.has('p0'))
    assert.equal(r.close.closedFrom.has('p1'), false)
  })

  test('only an ordinary desk is remembered, and only a type that leaves something', () => {
    const r = closing({ type: id => (id === 'none' ? undefined : { closedEntry: () => undefined }) })
    for (const desk of ['regency', undefined]) { r.deskNow = desk; r.close.closeSlotless('p') }
    r.close.closeSlotless('none')
    assert.equal(r.close.closedFrom.size, 0)
    assert.equal(r.close.closedPanes.length, 0)
  })
})

// ---------- moving ----------

function moving(places: Record<string, Desk>) {
  const all = Object.values(places)
  const specs: DialogSpec[] = []
  const rig = { specs, drawerOpen: false, activeDeskId: 'd1', closes: true }
  const find = (id: string): Panel | undefined => all.map(d => d.getPanel(id)).find(p => p)
  const { runMove } = lib.createPaneMover({
    panels: () => all.flatMap(d => d.panels),
    find,
    paneOptions: (p: Panel) => ({ id: p.id }),
    scopeOf: (id: string) => Object.keys(places).find(s => places[s]!.getPanel(id)),
    scopeDesk: (s: string) => places[s],
    scopePad: (s: string) => { log.push(`scope pad ${s}`); return s.startsWith('pad:') ? { padId: s.slice(4) } : undefined },
    activeDesk: () => places[rig.activeDeskId],
    activeDeskId: () => rig.activeDeskId,
    drawerOpen: () => rig.drawerOpen,
    closeDrawerTo: (id: string) => { log.push(`close drawer to ${id}`) },
    openPad: (id: string) => { log.push(`open pad ${id}`) },
    focusPane: (id: string) => { log.push(`focus ${id}`) },
    refreshSessions: () => { log.push('refresh') },
    renderStrip: () => { log.push('strip') },
    scheduleSave: () => { log.push('save') },
    failedSituation: (m: string) => lib.moveFailedSituation(m),
    ask: async (spec: DialogSpec) => { log.push(`ask ${spec.situation}`); specs.push(spec); return { choice: 'ok', remember: false } as DialogAnswer },
  })
  return Object.assign(rig, { runMove, find })
}

const PAINTED = ['refresh', 'strip', 'save']
const out = (id: string, at: string): string[] => [`remove ${id} @${at}`, 'panels changed', `dispose ${id}`]
const beside = (o: Partial<Extract<MoveOp, { op: 'pane-beside' }>> = {}): MoveOp =>
  ({ op: 'pane-beside', slotId: 'a', from: 'd1', scope: 'd1', frameId: 'f2', reference: 'c', direction: 'right', ...o })

describe('runMove: a pane', () => {
  test('in its own frame dockview moves it: the same instance, nothing removed', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const r = moving({ d1 })
    const was = d1.getPanel('a')!
    const ref = d1.getPanel('b')!
    assert.equal(await r.runMove(beside({ frameId: 'f1', reference: 'b', direction: 'below' }), 'a'), true)
    assert.deepEqual(log, [`moveTo a bottom ${ref.group.id}`, ...PAINTED, 'scope pad d1', 'active a', 'focus a'])
    assert.equal(d1.getPanel('a'), was)
    assert.equal(d1.activeFrame?.id, 'f1')
  })

  test('every direction inside a frame', async () => {
    for (const [direction, position] of [['left', 'left'], ['right', 'right'], ['above', 'top'], ['below', 'bottom'], ['within', 'center']] as const) {
      const r = moving({ d1: deskOf('d1', { f1: ['a', 'b'] }) })
      await r.runMove(beside({ frameId: 'f1', reference: 'b', direction }), 'a')
      assert.match(log[0]!, new RegExp(`^moveTo a ${position} `))
    }
  })

  test('to another frame: removed and disposed, then built there, all before it returns; the emptied frame goes after', async () => {
    const d1 = deskOf('d1', { f1: ['a'], f2: ['c'] })
    const r = moving({ d1 })
    const was = d1.getPanel('a')!.shell.content
    const done = r.runMove(beside(), 'a')
    const now = [...out('a', 'd1/f1'), 'add a @d1/f2 right c', 'init a', ...PAINTED, 'scope pad d1', 'active a', 'focus a']
    assert.deepEqual(log, now)
    assert.equal(await done, true)
    await settle()
    assert.deepEqual(log, [...now, 'frame gone d1/f1'])
    assert.notEqual(d1.getPanel('a')!.shell.content, was)
    assert.equal(d1.activeFrame?.id, 'f2')
  })

  test('to a desk that is not showing: no focus', async () => {
    const d2 = deskOf('d2', { f2: ['c'] })
    const r = moving({ d1: deskOf('d1', { f1: ['a', 'b'] }), d2 })
    assert.equal(await r.runMove(beside({ scope: 'd2' }), 'a'), true)
    assert.deepEqual(log.slice(5), [...PAINTED, 'scope pad d2'])
    assert.equal(d2.frameOf('a')?.id, 'f2')
  })

  test('to a new frame: removed first, then the frame is made; an empty only frame is used as it is', async () => {
    const d2 = deskOf('d2', { f1: ['c'] })
    const r = moving({ d1: deskOf('d1', { f1: ['a', 'b'] }), d2 })
    await r.runMove({ op: 'pane-new-frame', slotId: 'a', from: 'd1', scope: 'd2', direction: 'right' }, 'a')
    assert.deepEqual(log.slice(0, 6), [...out('a', 'd1/f1'), 'new frame d2/frame-1', 'add a @d2/frame-1', 'init a'])
    assert.equal(d2.activeFrame?.id, 'frame-1')

    const empty = deskOf('d2', { f1: [] })
    const r2 = moving({ d1: deskOf('d1', { f1: ['a', 'b'] }), d2: empty })
    await r2.runMove({ op: 'pane-new-frame', slotId: 'a', from: 'd1', scope: 'd2', direction: 'left' }, 'a')
    assert.equal(empty.frameOf('a')?.id, 'f1')
    assert.equal(empty.frames.size, 1)
  })

  test('the destination refuses it: back into its group, saved all the same, then the notice and false', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    d1.frames.get('f2')!.dock.refuses.add('a')
    const r = moving({ d1 })
    const group = d1.getPanel('a')!.group
    const done = r.runMove(beside(), 'a')
    assert.deepEqual(log, [...out('a', 'd1/f1'), 'refuse a @d1/f2 right c', `add a @d1/f1 in ${group.id}`, 'init a', ...PAINTED, 'ask move-failed'])
    assert.equal(await done, false)
    assert.equal(d1.getPanel('a')!.group, group)
    assert.equal(r.specs[0]?.message, 'no room for a Tudo continua onde estava.')
    assert.deepEqual(errorTexts(), ['mover painel a: falhou, voltando ao lugar de origem'])
  })

  test('its group is gone with it: back into its frame', async () => {
    const d1 = deskOf('d1', { f1: ['a'], f2: ['c'] })
    d1.frames.get('f2')!.dock.refuses.add('a')
    const r = moving({ d1 })
    assert.equal(await r.runMove(beside(), 'a'), false)
    assert.deepEqual(log.slice(3, 6), ['refuse a @d1/f2 right c', 'add a @d1/f1', 'init a'])
    await settle()
    assert.equal(d1.frameOf('a')?.id, 'f1') // holding a pane again, the frame stays
  })

  test('its frame is gone too: back into its desk', async () => {
    const d1 = deskOf('d1', { f1: ['a'], f2: ['c'] })
    const f2 = d1.frames.get('f2')!
    const add = f2.dock.addPanel.bind(f2.dock)
    let first = true
    f2.dock.addPanel = o => {
      if (!first) return add(o)
      first = false
      d1.frames.delete('f1')
      throw new Error('no room')
    }
    const r = moving({ d1 })
    assert.equal(await r.runMove(beside(), 'a'), false)
    assert.deepEqual(log.slice(3), ['add a @d1/f2', 'init a', ...PAINTED, 'ask move-failed'])
    assert.equal(d1.frameOf('a')?.id, 'f2')
  })

  test('the way back fails too: the last check builds it where it was; the notice has the second error', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    d1.frames.get('f2')!.dock.refuses.add('a')
    const f1 = d1.frames.get('f1')!.dock
    f1.refuses.add('a')
    f1.refusals = 1
    const r = moving({ d1 })
    const group = d1.getPanel('a')!.group.id
    assert.equal(await r.runMove(beside(), 'a'), false)
    assert.deepEqual(log.slice(3), ['refuse a @d1/f2 right c', `refuse a @d1/f1 in ${group}`, 'add a @d1/f1', 'init a', ...PAINTED, 'ask move-failed'])
    assert.deepEqual(errorTexts(), ['mover painel a: falhou, voltando ao lugar de origem', 'mover: o painel a sumiu; reaberto onde estava'])
    assert.ok(d1.getPanel('a'))
  })

  test('today: when nothing takes the pane back, it is lost and the notice still says all is where it was', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    for (const f of d1.frames.values()) f.dock.refuses.add('a')
    const r = moving({ d1 })
    assert.equal(await r.runMove(beside(), 'a'), false)
    assert.equal(r.find('a'), undefined)
    assert.deepEqual(errorTexts().slice(1), ['mover: o painel a sumiu; reaberto onde estava', 'mover: não foi possível reabrir a'])
    assert.match(r.specs[0]?.message ?? '', /Tudo continua onde estava\.$/)
  })

  test('today: a pane outside the move that vanished with it is built again; the move stays, yet it answers false and the notice says all is where it was', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const d2 = deskOf('d2', { f1: ['z', 'y'] })
    const f1 = d1.frames.get('f1')!.dock
    let first = true
    f1.onDidRemovePanel(() => { if (first) { first = false; d2.removePanel(d2.getPanel('z')!) } })
    const r = moving({ d1, d2 })
    assert.equal(await r.runMove(beside(), 'a'), false)
    assert.equal(d1.frameOf('a')?.id, 'f2')
    assert.ok(d2.getPanel('z'))
    assert.deepEqual(log.slice(-6), ['add z @d2/f1', 'init z', ...PAINTED, 'ask move-failed'])
    assert.equal(r.specs[0]?.message, 'Um painel não chegou ao destino. Tudo continua onde estava.')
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
    test(`${name}: nothing moves; still painted and saved, then the notice`, async () => {
      const r = moving({ d1: deskOf('d1', { f1: ['a', 'b'], f2: ['c'] }) })
      assert.equal(await r.runMove(op, 'a'), false)
      assert.deepEqual(log, [...PAINTED, 'ask move-failed'])
      assert.equal(r.specs[0]?.message, `${message} Tudo continua onde estava.`)
    })
  }
})

describe('runMove: a whole frame', () => {
  const gone = [...out('a', 'd1/f1'), ...out('b', 'd1/f1')]

  test('at the edge of a desk: every pane is removed, then the frame is made and loaded; no pane takes the focus', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const d2 = deskOf('d2', { f1: ['z'] })
    const r = moving({ d1, d2 })
    r.activeDeskId = 'd2'
    const done = r.runMove({ op: 'frame-new', frameId: 'f1', from: 'd1', scope: 'd2', direction: 'right' }, 'a')
    assert.deepEqual(log, [...gone, 'new frame d2/frame-1', 'load a,b @d2/frame-1', 'init a', 'init b', ...PAINTED, 'scope pad d2'])
    assert.equal(await done, true)
    assert.equal(d2.activeFrame?.id, 'frame-1')
  })

  test('beside another frame', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const r = moving({ d1 })
    assert.equal(await r.runMove({ op: 'frame-beside', frameId: 'f1', from: 'd1', scope: 'd1', referenceFrame: 'f2', direction: 'right' }, 'a'), true)
    assert.equal(d1.frameOf('a')?.id, 'frame-1')
    assert.equal(d1.frameOf('b')?.id, 'frame-1')
    await settle()
    assert.deepEqual([...d1.frames.keys()], ['f2', 'frame-1'])
  })

  test('the destination refuses the view and its panes: the emptied frame takes them back', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const d2 = deskOf('d2', { f1: [] })
    d2.frames.get('f1')!.dock.refuses.add('a')
    const r = moving({ d1, d2 })
    assert.equal(await r.runMove({ op: 'frame-new', frameId: 'f1', from: 'd1', scope: 'd2', direction: 'right' }, 'a'), false)
    assert.deepEqual(log, [...gone, 'load a,b @d2/f1', 'refuse a @d2/f1', 'load a,b @d1/f1', 'init a', 'init b', ...PAINTED, 'ask move-failed'])
    assert.deepEqual(errorTexts(), ['quadro f1: layout inválido, reabrindo os painéis um a um', 'mover quadro f1: falhou, voltando ao lugar de origem'])
    await settle()
    assert.equal(d1.frames.size, 2)
  })

  test('the emptied frame is gone meanwhile: a new one at the edge of its desk takes them', async () => {
    const d1 = deskOf('d1', { f1: ['a', 'b'], f2: ['c'] })
    const d2 = deskOf('d2', { f1: [] })
    const dock = d2.frames.get('f1')!.dock
    dock.refuses.add('a')
    const clear = dock.clear.bind(dock)
    dock.clear = () => { clear(); d1.frames.delete('f1') }
    const r = moving({ d1, d2 })
    assert.equal(await r.runMove({ op: 'frame-new', frameId: 'f1', from: 'd1', scope: 'd2', direction: 'right' }, 'a'), false)
    assert.equal(d1.frameOf('a')?.id, 'frame-1')
    assert.equal(d1.frameOf('b')?.id, 'frame-1')
  })
})

describe('runMove: what comes after', () => {
  const desks = (): Record<string, Desk> => ({
    d1: deskOf('d1', { f2: ['c', 'e'] }), drawer: deskOf('drawer', { f1: ['a', 'b'] }), 'pad:p': deskOf('pad', { f3: ['g'] }),
  })

  test('out of the open drawer onto the desk behind it: the drawer closes with the pane, with no focus of its own', async () => {
    const r = moving(desks())
    r.drawerOpen = true
    assert.equal(await r.runMove(beside({ from: 'drawer' }), 'a'), true)
    assert.deepEqual(log.slice(5), [...PAINTED, 'close drawer to a'])
  })

  test('from the closed drawer to the desk on screen: focused, the drawer is left alone', async () => {
    const r = moving(desks())
    assert.equal(await r.runMove(beside({ from: 'drawer' }), 'a'), true)
    assert.deepEqual(log.slice(5), [...PAINTED, 'scope pad d1', 'active a', 'focus a'])
  })

  test('into the open drawer: focused', async () => {
    const r = moving(desks())
    r.drawerOpen = true
    assert.equal(await r.runMove(beside({ slotId: 'c', scope: 'drawer', frameId: 'f1', reference: 'b' }), 'c'), true)
    assert.deepEqual(log.slice(5), [...PAINTED, 'scope pad drawer', 'active c', 'focus c'])
  })

  test('into a pad: the pad opens, then the focus; under an open drawer, neither', async () => {
    const op = beside({ slotId: 'c', scope: 'pad:p', frameId: 'f3', reference: 'g' })
    const r = moving(desks())
    assert.equal(await r.runMove(op, 'c'), true)
    assert.deepEqual(log.slice(5), [...PAINTED, 'scope pad pad:p', 'open pad p', 'active c', 'focus c'])
    const under = moving(desks())
    under.drawerOpen = true
    assert.equal(await under.runMove(op, 'c'), true)
    assert.deepEqual(log.slice(5), [...PAINTED, 'scope pad pad:p'])
  })
})
