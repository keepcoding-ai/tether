// "Converter gaveta em mesa" (app/renderer/drawer-convert-rules.ts, guide-exits.ts wholeDeskUnit, main.ts convertDrawer):
// everything in the drawer becomes a new desk with the same arrangement, through the person's carry (PaneLeave), and only the
// views move: the daemon is asked nothing, so every slot keeps its process. The real Desk, PaneShell and PaneLeave run over the
// made-up dock of support/desk-rig.ts, bundled in memory as app.pane-exits.test.ts does (desk.ts pulls the icons).
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import type { DialogAnswer, DialogSpec } from '../../app/shared/dialog.ts'
import type { LeaveResult, MoveUnit } from '../../app/renderer/pane-leave.ts'
import type { PaneWork, PendingItem } from '../../app/renderer/pane-work.ts'
import { appCommands, type CommandHost } from '../../app/renderer/app-commands.ts'
import { CommandRegistry, type CommandContext } from '../../app/renderer/commands.ts'
import { canConvertDrawer, convertedDeskName, CONVERT_DRAWER_COMMAND, CONVERT_DRAWER_TITLE, CONVERTED_DESK_DEFAULT, ISSUES_LEFT_BEHIND, nameFieldKey, rehomeDrawerIssues } from '../../app/renderer/drawer-convert-rules.ts'
import { makeDesk, type Desk, type Shell } from './support/desk-rig.ts'

interface Exits { carry(units: () => readonly MoveUnit[]): Promise<LeaveResult> }
interface Layoutish { id: string; name: string; color: string; frames: { grid: { root: unknown }; views: Record<string, { panels: Record<string, unknown> }> }; activeFrame?: string }
interface FullDesk extends Desk {
  meta: { id: string; name: string; color: string }
  frameIds: string[]
  toJSON(): Layoutish
  fromJSON(d: Layoutish): void
}
interface Bundle {
  createGuideExits(host: Record<string, unknown>): Exits
  wholeDeskUnit(source: Desk, place: (content: unknown) => void): MoveUnit
  Desk: { prototype: object }
  PaneShell: new (content: unknown) => Shell
  closePanelSituation(s: unknown): DialogSpec
  leaveSituation(q: unknown): DialogSpec
  leaveNoticeSituation(n: unknown): DialogSpec
}

let lib: Bundle
let log: string[] = []
let errors: ReturnType<typeof mock.method>
const pageBefore = Object.getOwnPropertyDescriptor(globalThis, 'document')

before(async () => {
  const out = await build({
    stdin: {
      contents: `export * from './guide-exits.ts'
        export { Desk } from './desk.ts'
        export { PaneShell } from './pane-shell.ts'
        export { closePanelSituation, leaveSituation, leaveNoticeSituation } from './situations.ts'`,
      resolveDir: fileURLToPath(new URL('../../app/renderer', import.meta.url)), loader: 'ts',
    },
    bundle: true, write: false, platform: 'browser', format: 'esm', loader: { '.svg': 'text' }, logLevel: 'silent',
  })
  lib = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.contents).toString('base64')}`)) as Bundle
})

beforeEach(() => {
  log = []
  errors = mock.method(console, 'error', () => {})
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ className: '', dataset: {}, append() {} }), body: { classList: { toggle() {} } }, querySelector: () => null } })
})
afterEach(() => {
  errors.mock.restore()
  if (pageBefore) Object.defineProperty(globalThis, 'document', pageBefore)
  else delete (globalThis as { document?: unknown }).document
})

/** A made-up content that can hold a draft (`text`); `savable`: it can only be saved, never carried. */
class Content implements PaneWork {
  element = {}
  text = ''
  savable = false
  readonly id: string
  constructor(id: string) { this.id = id }
  init(): void {}
  dispose(): void {}
  pending(): PendingItem[] {
    return this.text ? [{ id: `t:${this.text}`, label: 'texto não salvo', movable: !this.savable, ...(this.savable ? { saves: true as const } : {}) }] : []
  }
  settle(): Promise<boolean> { return Promise.resolve(true) }
  async savePending(): Promise<boolean> { return true }
  capture(): unknown { return this.text ? { text: this.text } : undefined }
  restore(draft: unknown): boolean { this.text = (draft as { text: string }).text; return true }
}

function deskOf(name: string, frames: Record<string, string[]>): FullDesk {
  const desk = makeDesk(lib.Desk.prototype, {
    log: line => { log.push(line) },
    build: ({ id }) => new lib.PaneShell(new Content(id)),
  }, name, Object.fromEntries(Object.entries(frames).map(([id, panes]) => [id, panes.map(p => ({ id: p, params: { slot: p } }))]))) as FullDesk
  log = []
  return desk
}

const contentOf = (d: Desk, id: string): Content | undefined => d.getPanel(id)?.shell.content as Content | undefined

/** The person's carry over these desks; `requests` is everything the daemon was asked. */
function rig(all: Desk[], answers: Record<string, DialogAnswer> = {}) {
  const requests: string[] = []
  const specs: DialogSpec[] = []
  const find = (id: string) => all.map(d => d.getPanel(id)).find(p => p)
  const exits = lib.createGuideExits({
    find,
    content: (id: string) => find(id)?.shell.content,
    work: () => 'content',
    ownerOf: () => undefined,
    slot: (id: string) => ({ slotId: id, kind: 'shell', cwd: 'C:\\w', status: 'running' }),
    closing: () => () => {},
    remove: (p: { id: string }) => { const d = all.find(x => x.getPanel(p.id)); d?.removePanel(d.getPanel(p.id)!) },
    mark: () => {},
    closeSituation: (s: unknown) => lib.closePanelSituation(s),
    leaveSituation: (q: unknown) => lib.leaveSituation(q),
    noticeSituation: (n: unknown) => lib.leaveNoticeSituation(n),
    confirmation: () => undefined,
    rememberConfirmation: () => {},
    ask: async (spec: DialogSpec) => { specs.push(spec); return answers[spec.situation] ?? ({ choice: 'cancel', remember: false } as DialogAnswer) },
    request: async (body: { t: string; slotId: string }) => { requests.push(`${body.t} ${body.slotId}`); return { t: 'ok', id: 1 } },
    scopeDesk: () => undefined,
    paneOptions: (p: { id: string }) => ({ id: p.id }),
    timer: (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) },
  })
  return { exits, requests, specs }
}

/** What a desk shows, without its identity: frames in order, each with its panes (and their params), and the grid. */
function shape(d: FullDesk): unknown {
  const j = d.toJSON()
  return { grid: j.frames.grid, activeFrame: j.activeFrame, views: Object.fromEntries(Object.entries(j.frames.views).map(([id, v]) => [id, v.panels])) }
}

/** The conversion as main.ts runs it: the drawer's whole desk loaded by the new desk, keeping the new desk's identity. */
const convert = (r: ReturnType<typeof rig>, drawer: FullDesk, target: FullDesk) =>
  r.exits.carry(() => [lib.wholeDeskUnit(drawer, content => { target.fromJSON({ ...(content as Layoutish), ...target.meta }) })])

const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise(resolve => { setImmediate(resolve) }) }

describe('converting the drawer into a desk', () => {
  test('the new desk holds the very same frames, tabs and grid; the drawer is left empty', async () => {
    const drawer = deskOf('drawer', { 'frame-1': ['sh'], 'frame-2': ['agent', 'pwsh'] })
    const target = deskOf('desk-7', {})
    target.fromJSON({ id: 'desk-7', name: 'Da gaveta', color: 'teal', frames: { grid: { root: { type: 'branch', data: [{ type: 'leaf', data: { id: 'frame-1' } }] } }, views: {} } } as unknown as Layoutish)
    const before = shape(drawer)
    const r = rig([drawer, target])
    const result = await convert(r, drawer, target)
    await settle()
    assert.equal(result.ok, true)
    assert.deepEqual(shape(target), before, 'identical arrangement')
    assert.deepEqual(target.meta, { id: 'desk-7', name: 'Da gaveta', color: 'teal' }, 'the new desk keeps its own identity')
    assert.deepEqual(drawer.panels.map(p => p.id), [], 'the drawer ends empty')
    assert.equal(canConvertDrawer(drawer.panels.map(p => p.id)), false, 'and cannot be converted again')
  })

  test('only the views move: the daemon is asked nothing, so every slot keeps its process', async () => {
    const drawer = deskOf('drawer', { 'frame-1': ['a', 'b'], 'frame-2': ['c'] })
    const target = deskOf('desk-2', { 'frame-1': [] })
    const r = rig([drawer, target])
    await convert(r, drawer, target)
    assert.deepEqual(r.requests, [])
    assert.deepEqual(target.panels.map(p => p.id).sort(), ['a', 'b', 'c'])
    assert.deepEqual(target.panels.map(p => p.params.slot).sort(), ['a', 'b', 'c'], 'each pane still names its slot')
  })

  test('what a tab holds goes with it, with no question', async () => {
    const drawer = deskOf('drawer', { 'frame-1': ['a'], 'frame-2': ['c'] })
    const target = deskOf('desk-2', { 'frame-1': [] })
    contentOf(drawer, 'c')!.text = 'rascunho'
    const r = rig([drawer, target])
    const result = await convert(r, drawer, target)
    assert.equal(result.ok, true)
    assert.deepEqual(r.specs, [])
    assert.equal(contentOf(target, 'c')!.text, 'rascunho')
  })

  test('what cannot travel is asked first; cancelled, nothing leaves the drawer', async () => {
    const drawer = deskOf('drawer', { 'frame-1': ['a'], 'frame-2': ['c'] })
    const target = deskOf('desk-2', { 'frame-1': [] })
    const c = contentOf(drawer, 'c')!
    c.savable = true
    c.text = 'rascunho'
    const before = shape(drawer)
    const r = rig([drawer, target])
    const result = await convert(r, drawer, target)
    assert.equal(result.stop?.reason, 'cancelled')
    assert.deepEqual(shape(drawer), before, 'the drawer as it was')
    assert.equal(contentOf(drawer, 'c'), c, 'the same instance, with its text')
    assert.deepEqual(target.panels, [], 'the new desk got nothing (main.ts removes it)')
    assert.deepEqual(r.requests, [])
  })

  test('the destination refuses the arrangement: the drawer loads what it held again', async () => {
    const drawer = deskOf('drawer', { 'frame-1': ['a'], 'frame-2': ['c'] })
    const target = deskOf('desk-2', { 'frame-1': [] })
    const before = shape(drawer)
    const r = rig([drawer, target])
    const result = await r.exits.carry(() => [lib.wholeDeskUnit(drawer, () => { throw new Error('refused') })])
    await settle()
    assert.notEqual(result.ok, true)
    assert.deepEqual(shape(drawer), before)
    assert.deepEqual(r.requests, [])
  })
})

describe("the drawer's issues follow it", () => {
  const run = (over: { tellDesks?: () => Promise<void>; rehome?: () => Promise<unknown> } = {}) => {
    const did: string[] = []
    const logged: string[] = []
    const told: string[] = []
    const done = rehomeDrawerIssues({
      tellDesks: () => { did.push('desks'); return over.tellDesks?.() ?? Promise.resolve() },
      rehome: () => { did.push('rehome'); return over.rehome?.() ?? Promise.resolve({ moved: 1 }) },
      log: m => { logged.push(m) },
      tell: t => { told.push(t) },
    })
    return { did, logged, told, done }
  }

  test('they are asked to move only once tetherd answered that it knows the new desk', async () => {
    let known = (): void => {}
    const r = run({ tellDesks: () => new Promise(resolve => { known = resolve }) })
    await settle()
    assert.deepEqual(r.did, ['desks'], 'nothing is asked while the answer is out')
    known()
    await r.done
    assert.deepEqual(r.did, ['desks', 'rehome'])
    assert.deepEqual([r.logged, r.told], [[], []])
  })

  test('tetherd did not take the desks: nothing is asked, and the failure is logged and told', async () => {
    const r = run({ tellDesks: () => Promise.reject(new Error('sem conexão')) })
    await r.done
    assert.deepEqual(r.did, ['desks'])
    assert.match(r.logged.join(), /sem conexão/)
    assert.deepEqual(r.told, [ISSUES_LEFT_BEHIND])
  })

  test('a refused move is logged and told; with no issues extension it is only logged', async () => {
    const refused = (code: string) => run({ rehome: () => Promise.reject(Object.assign(new Error(`recusa ${code}`), { code })) })
    const noDesk = refused('no-desk')
    await noDesk.done
    assert.match(noDesk.logged.join(), /recusa no-desk/)
    assert.deepEqual(noDesk.told, [ISSUES_LEFT_BEHIND])
    const off = refused('unknown-request')
    await off.done
    assert.equal(off.logged.length, 1)
    assert.deepEqual(off.told, [])
  })
})

describe('the name and the command', () => {
  test('the name: what is typed, cleaned; nothing typed is "Da gaveta"', () => {
    assert.equal(CONVERTED_DESK_DEFAULT, 'Da gaveta')
    assert.equal(convertedDeskName('  Pesquisa   nova '), 'Pesquisa nova')
    assert.equal(convertedDeskName(''), 'Da gaveta')
    assert.equal(convertedDeskName('   '), 'Da gaveta')
    assert.equal(convertedDeskName('x'.repeat(80)).length, 40)
  })

  test('Enter confirms and Esc cancels; any other key is typing', () => {
    assert.equal(nameFieldKey('Enter'), 'confirm')
    assert.equal(nameFieldKey('Escape'), 'cancel')
    assert.equal(nameFieldKey('a'), undefined)
  })

  test('an empty drawer (nothing, or only the "Vazio" pane) cannot be converted', () => {
    assert.equal(canConvertDrawer([]), false)
    assert.equal(canConvertDrawer(['empty:1']), false)
    assert.equal(canConvertDrawer(['empty:1', 'slot-1']), true)
  })

  test('the palette lists "Converter gaveta em mesa" only while the drawer holds something', async () => {
    const calls: string[] = []
    const host = new Proxy({}, { get: (_t, key) => key === 'activePane' ? () => undefined : (..._a: unknown[]) => { calls.push(String(key)) } }) as CommandHost
    let ctx: CommandContext = { pane: false, desks: 1, drawerOpen: false, focus: 'none', drawerFull: false }
    const r = new CommandRegistry(() => ctx)
    r.register(...appCommands(host))
    assert.equal(r.get(CONVERT_DRAWER_COMMAND)?.title, CONVERT_DRAWER_TITLE)
    assert.equal(r.available().some(c => c.id === CONVERT_DRAWER_COMMAND), false)
    assert.equal(await r.run(CONVERT_DRAWER_COMMAND), 'unavailable')
    assert.deepEqual(calls, [])
    ctx = { ...ctx, drawerFull: true }
    assert.equal(r.available().some(c => c.id === CONVERT_DRAWER_COMMAND), true)
    await r.run(CONVERT_DRAWER_COMMAND)
    assert.deepEqual(calls, ['convertDrawer'])
  })
})
