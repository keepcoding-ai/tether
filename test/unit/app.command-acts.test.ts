// The core's commands that open a box, run by an agent (app/renderer/command-acts.ts over app-commands.ts): with input the act
// and no box, without input the box and no act, and a target that does not exist changes nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appCommands, type CommandHost } from '../../app/renderer/app-commands.ts'
import { createCommandActs, type CommandActsPort, type DeskFacts, type PaneFacts } from '../../app/renderer/command-acts.ts'
import { CommandRegistry, type CommandContext } from '../../app/renderer/commands.ts'
import { commandFunction, runCommandFunction } from '../../app/renderer/window-functions.ts'
import { workspaceCommands } from '../../app/renderer/workspace.ts'
import { DIRECTIONS } from '../../app/renderer/create.ts'
import { neighbourIn } from '../../app/renderer/neighbour-rules.ts'
import { emptySideBars, openPad, placePad } from '../../app/renderer/sidebar-rules.ts'
import { beingFunctionCaller } from '../../src/daemon/beings/caller.ts'
import { Reach, teachCore } from '../../src/daemon/door/reach.ts'
import { SlotKeys } from '../../src/daemon/door/slot-key.ts'
import { VerbRegistry } from '../../src/daemon/door/verbs.ts'
import { FunctionRegistry } from '../../src/daemon/functions/registry.ts'
import { validateInput } from '../../src/daemon/functions/validate.ts'
import { runHouseAct } from '../../app/main/house-act.ts'
import type { FunctionResult } from '../../app/shared/functions.ts'

type Json = Record<string, unknown>

/** A window: desks d1 (in front, panes a, b in one group, and n, a note), d2 (panes c, e, f in one group, c active, and h to its right), d3 (hibernated), a system desk and two drawers. */
function house(opts: { unsaved?: string[]; cancel?: boolean; desks?: number; port?: Partial<CommandActsPort>; ctx?: Partial<CommandContext> } = {}) {
  const acts: unknown[][] = []
  const boxes: unknown[][] = []
  const pane = (desk: string | undefined, group: string[], more: Partial<PaneFacts> = {}): PaneFacts => ({ desk, kind: 'claude', asleep: false, suspended: false, waiting: false, group, ...more })
  const panes = new Map<string, PaneFacts>([
    ['a', pane('d1', ['a', 'b'])], ['b', pane('d1', ['a', 'b'])], ['n', pane('d1', ['n'], { kind: undefined })], ['c', pane('d2', ['c', 'e', 'f'])], ['e', pane('d2', ['c', 'e', 'f'])], ['f', pane('d2', ['c', 'e', 'f'])], ['h', pane('d2', ['h'])],
    ['z', pane('d1', ['z'], { asleep: true })], ['p', pane(undefined, ['p'])], ['w', pane('d1', ['w'], { waiting: true })], ['g', pane('drawer', ['g'])],
  ])
  const desk = (kind: DeskFacts['kind'], asleep = false): DeskFacts => ({ kind, asleep })
  const desks = new Map<string, DeskFacts>([['d1', desk('queue')], ['d2', desk('queue')], ['d3', desk('queue', true)], ['ag', desk('agent')], ['sys', desk('system')], ['drawer', desk('drawer')], ['drawer-2', desk('drawer')]])
  const active = new Map([['d1', 'a'], ['d2', 'c'], ['drawer', 'g']])
  const board = { collapsed: false, maximized: false }
  const projects = new Map([['C:/p', true], ['C:/q', false]])
  const did = <T>(name: string, value: T, ...args: unknown[]): T => { acts.push([name, ...args]); return value }
  const asked = (name: string, id: string, yes: () => void): Promise<void> => { boxes.push([name, id]); if (!opts.cancel) yes(); return Promise.resolve() }
  const port: CommandActsPort = {
    pane: id => panes.get(id), desk: id => desks.get(id), activeDesk: () => 'd1', inView: id => id === 'd1',
    activePane: id => active.get(id), activate: (id, p) => { did('activate', 0, id, p); active.set(id, p) }, neighbour: (_d, p, side) => (p === 'c' && side === 'right' ? 'h' : undefined),
    board: id => (id === 'p' ? undefined : { ...board }), setBoard: (id, what, on) => { did('setBoard', 0, id, what, on); board[what] = on }, setGroupView: (...a) => did('setGroupView', undefined, ...a),
    setNoSuspend: (...a) => did('setNoSuspend', undefined, ...a), detailsShown: () => false, showDetails: (...a) => did('showDetails', undefined, ...a),
    pads: () => [{ id: 'x.files', title: 'Arquivos', side: 'left', defaultSide: 'right' }], placePad: (...a) => did('placePad', undefined, ...a),
    project: f => (projects.has(f) ? { path: f, pinned: projects.get(f)! } : undefined), toggleProjectPin: p => did('togglePin', undefined, p),
    commonDesks: () => opts.desks ?? 3,
    open: async spec => did('open', { paneId: 'new', deskId: spec.deskId }, spec),
    duplicate: async (id, deskId, target, call) => did('duplicate', { paneId: 'new', deskId }, id, deskId, target, call),
    settled: async id => !opts.unsaved?.includes(id),
    close: async (id, how) => { did('close', 0, id, how); panes.delete(id) },
    closeAsking: id => asked('close', id, () => panes.delete(id)),
    suspend: async (id, ask) => { did('suspend', 0, id, ask); const p = panes.get(id)!; if (p.kind) p.suspended = true },
    hibernate: async (id, ask) => { did('hibernate', 0, id, ask); panes.get(id)!.asleep = true },
    wake: async id => did('wake', undefined, id),
    profiles: async () => [{ id: 'fast', name: 'Rápido', agent: 'claude' }, { id: 'sh', name: 'Shell', agent: 'shell' }],
    setProfile: async (...a) => did('setProfile', undefined, ...a),
    move: async (...a) => did('move', 'moved', ...a),
    renameDesk: (...a) => did('renameDesk', true, ...a), recolorDesk: (...a) => did('recolorDesk', undefined, ...a), placeDesk: (...a) => did('placeDesk', undefined, ...a),
    closeDesk: async (id, how, to) => { did('closeDesk', 0, id, how, to); desks.delete(id); return undefined },
    closeDeskAsking: id => asked('closeDesk', id, () => desks.delete(id)),
    drawerPanes: () => ['g'], drawerFull: id => id === 'drawer', convertDrawer: async (...a) => did('convertDrawer', 'd9', ...a),
    peek: id => did('peek', undefined, id),
    setTheme: async t => did('setTheme', { ok: true as const }, t),
    setTerminalLook: async c => did('look', { ...c } as never, c),
    pause: async (ids, ms, release) => did('pause', { paused: ids.filter(i => i !== 'n') }, ids, ms, release),
    associateLinks: async () => did('links', { isMine: true, current: 'tether' }),
    pathKind: async p => (p === 'C:/dir' ? 'folder' : 'missing'), openProject: p => did('project', undefined, p),
    search: t => did('search', [{ pane: 'a', title: 'A' }], t),
    ...opts.port,
  }
  const commandActs = createCommandActs(port)
  const host = new Proxy({}, { get: (_t, name) => {
    if (name === 'acts') return commandActs
    if (name === 'activePane') return () => 'a'
    return (...args: unknown[]) => { boxes.push([name, ...args.filter(a => a !== undefined)]) }
  } }) as CommandHost
  const registry = new CommandRegistry(() => ({ pane: true, desks: 3, drawerOpen: false, drawerFull: true, focus: 'none', pad: 'x.files', padMoved: true, ...opts.ctx }))
  registry.register(...appCommands(host), ...workspaceCommands({
    pickAndOpen: () => { boxes.push(['pickAndOpen']) }, open: folder => commandActs.openProject({ folder }), toggleTarget: () => ({ path: 'C:/p', name: 'p', pinned: true, agents: [] }) as never, togglePin: p => { boxes.push(['togglePin', p]) }, pin: ask => commandActs.pinProject(ask),
  }))
  const run = async (id: string, input: Json = {}): Promise<FunctionResult> => {
    // What tetherd checks before the call leaves it.
    assert.deepEqual(validateInput(commandFunction(registry.get(id)!).input, input), [], id)
    return runCommandFunction(registry, { call: 'c', id: `command.${id}`, input }, 50)
  }
  const result = async (id: string, input: Json): Promise<unknown> => {
    const r = await run(id, input)
    assert.ok(r.ok, `${id}: ${JSON.stringify(r)}`)
    return (r.output as { result?: unknown }).result
  }
  const refused = async (id: string, input: Json, what: RegExp): Promise<void> => {
    const r = await run(id, input)
    assert.ok(!r.ok, `${id} ran`)
    assert.match(r.message, what, id)
    assert.deepEqual([acts, boxes], [[], []], `${id} did something`)
  }
  return { acts, boxes, registry, run, result, refused }
}

interface Row { id: string; input: Json; act: unknown[]; acts?: unknown[][]; result: unknown; box: unknown[]; unknown?: Json[] }
const OPEN = { desk: 'd2', folder: 'C:/dir', profile: 'fast' }
const BORN = { deskId: 'd2', cwd: 'C:/dir', profileId: 'fast', call: 'c' }
const rows: Row[] = [
  { id: 'pane.new', input: { ...OPEN, name: 'x' }, act: ['open', { ...BORN, name: 'x' }], result: { pane: 'new', desk: 'd2' }, box: ['newPanel', {}], unknown: [{ ...OPEN, desk: 'no' }, { ...OPEN, beside: 'no' }] },
  { id: 'pane.new-at-frame-edge', input: { ...OPEN, beside: 'c', side: 'left' }, act: ['open', { ...BORN, reference: 'c', target: { level: 'frame', placement: 'left' } }], result: { pane: 'new', desk: 'd2' },
    box: ['newPanel', { target: { level: 'frame', placement: 'right' } }], unknown: [{ ...OPEN, beside: 'no' }] },
  { id: 'frame.new', input: OPEN, act: ['open', { ...BORN, target: { level: 'desk', placement: 'right' } }], result: { pane: 'new', desk: 'd2' }, box: ['newPanel', { target: { level: 'desk', placement: 'right' } }], unknown: [{ ...OPEN, desk: 'no' }] },
  { id: 'pane.switch-profile', input: { pane: 'c', profile: 'fast' }, act: ['setProfile', 'c', 'fast', false], result: { profile: 'fast', applies: 'next-start' }, box: ['switchProfile', 'a'], unknown: [{ pane: 'no', profile: 'fast' }, { pane: 'no' }] },
  { id: 'pane.asleep', input: { pane: 'z' }, act: ['wake', 'z'], result: { woken: true }, box: ['asleepMenu'], unknown: [{ pane: 'no' }] },
  { id: 'pane.move', input: { pane: 'a', desk: 'd2' }, act: ['move', 'a', 'd1', 'd2'], result: { moved: true }, box: ['movePane', 'a'], unknown: [{ pane: 'no', desk: 'd2' }, { pane: 'a', desk: 'no' }] },
  { id: 'pane.suspend', input: { pane: 'c', interrupt: true }, act: ['suspend', 'c', false], result: { suspended: true }, box: ['suspendPane', 'a'], unknown: [{ pane: 'no' }] },
  { id: 'pane.hibernate', input: { pane: 'c', interrupt: true }, act: ['hibernate', 'c', false], result: { hibernated: true }, box: ['hibernatePane', 'a'], unknown: [{ pane: 'no' }] },
  { id: 'pane.close', input: { pane: 'c', stop: true }, act: ['close', 'c', 'stop'], result: { closed: true }, box: ['closePane', 'a'], unknown: [{ pane: 'no', stop: true }, { pane: 'no' }] },
  { id: 'frame.close-tabs', input: { pane: 'c', desk: 'd2', stop: false }, act: ['close', 'c', 'keep'], acts: [['close', 'c', 'keep'], ['close', 'e', 'keep'], ['close', 'f', 'keep']], result: { closed: ['c', 'e', 'f'], open: [] }, box: ['closeFrameTabs'], unknown: [{ pane: 'no', desk: 'd1', stop: true }, { pane: 'a', desk: 'no', stop: true }] },
  { id: 'desk.actions', input: { desk: 'd2', color: 'red' }, act: ['recolorDesk', 'd2', 'red'], result: { desk: 'd2', changed: ['color'] }, box: ['deskActions'], unknown: [{ desk: 'no', name: 'x' }] },
  { id: 'desk.close', input: { desk: 'd2', stop: true }, act: ['closeDesk', 'd2', 'stop', undefined], result: { closed: true }, box: ['closeDesk'], unknown: [{ desk: 'no', stop: true }, { desk: 'd2', moveTo: 'no' }] },
  { id: 'drawer.convert-to-desk', input: { drawer: 'drawer', name: 'x' }, act: ['convertDrawer', 'drawer', 'x'], result: { desk: 'd9' }, box: ['convertDrawer'], unknown: [{ drawer: 'no' }] },
  { id: 'peek.pick', input: { pane: 'c' }, act: ['peek', 'c'], result: { shown: 'c' }, box: ['pickPeek'], unknown: [{ pane: 'no' }] },
  { id: 'pause.start', input: { panes: ['a', 'n'], minutes: 2, hibernate: true }, act: ['pause', ['a', 'n'], 120_000, true], result: { paused: ['a'], left: ['n'] }, box: ['sessionsMenu', true], unknown: [{ panes: ['a', 'no'] }] },
  { id: 'theme.pick', input: { theme: 'dark' }, act: ['setTheme', 'dark'], result: { theme: 'dark' }, box: ['editSetting', 'theme'] },
  { id: 'terminal.theme', input: { fontSize: 15 }, act: ['look', { fontSize: 15 }], result: { fontSize: 15 }, box: ['openTerminalTheme'] },
  { id: 'sessions.search', input: { text: 'a' }, act: ['search', 'a'], result: { panes: [{ pane: 'a', title: 'A' }] }, box: ['sessionSearch'] },
  { id: 'links.associate', input: { confirm: true }, act: ['links'], result: { associated: true }, box: ['associateLinks'] },
  { id: 'workspace.open-folder', input: { folder: 'C:/dir' }, act: ['project', 'C:/dir'], result: { folder: 'C:/dir' }, box: ['pickAndOpen'] },
  { id: 'pane.next-tab', input: { desk: 'd2' }, act: ['activate', 'd2', 'e'], result: { desk: 'd2', pane: 'e', was: 'c' }, box: ['cycleTab', 1], unknown: [{ desk: 'no' }] },
  { id: 'pane.previous-tab', input: { desk: 'd2' }, act: ['activate', 'd2', 'f'], result: { desk: 'd2', pane: 'f', was: 'c' }, box: ['cycleTab', -1], unknown: [{ desk: 'no' }] },
  { id: 'pane.go.2', input: { desk: 'd2' }, act: ['activate', 'd2', 'e'], result: { desk: 'd2', pane: 'e', was: 'c' }, box: ['goToTab', 2], unknown: [{ desk: 'no' }] },
  { id: 'pane.last', input: { desk: 'd2' }, act: ['activate', 'd2', 'f'], result: { desk: 'd2', pane: 'f', was: 'c' }, box: ['goToTab', 'last'], unknown: [{ desk: 'no' }] },
  { id: 'frame.focus.right', input: { desk: 'd2' }, act: ['activate', 'd2', 'h'], result: { desk: 'd2', pane: 'h', was: 'c' }, box: ['focusNeighbour', 'right'], unknown: [{ desk: 'no' }] },
  { id: 'pane.no-suspend', input: { pane: 'c' }, act: ['setNoSuspend', 'c', true], result: { pane: 'c', noSuspend: true }, box: ['toggleNoSuspend', 'a'], unknown: [{ pane: 'no' }] },
  { id: 'pane.allow-suspend', input: { pane: 'c' }, act: ['setNoSuspend', 'c', false], result: { pane: 'c', noSuspend: false }, box: ['toggleNoSuspend', 'a'], unknown: [{ pane: 'no' }] },
  { id: 'pane.details', input: { pane: 'c' }, act: ['showDetails', 'c', true], result: { pane: 'c', shown: true }, box: ['toggleDetails', 'a'], unknown: [{ pane: 'no' }] },
  { id: 'frame.toggle-collapse', input: { pane: 'c', desk: 'd2' }, act: ['setBoard', 'c', 'collapsed', true], result: { pane: 'c', collapsed: true, maximized: false }, box: ['toggleBoard', 'a', 'collapse'], unknown: [{ pane: 'no', desk: 'd2' }, { pane: 'c', desk: 'no' }] },
  { id: 'frame.toggle-maximize', input: { pane: 'c', desk: 'd2', maximized: true }, act: ['setBoard', 'c', 'maximized', true], result: { pane: 'c', collapsed: false, maximized: true }, box: ['toggleBoard', 'a', 'maximize'], unknown: [{ pane: 'no', desk: 'd2' }, { pane: 'c', desk: 'no' }] },
  ...(['tabs', 'vertical', 'horizontal'] as const).map((view): Row => ({
    id: `group.view-${view}`, input: { pane: 'c', desk: 'd2' }, act: ['setGroupView', 'c', view], result: { panes: ['c', 'e', 'f'], view }, box: ['setGroupView', 'a', view], unknown: [{ pane: 'no', desk: 'd2' }, { pane: 'c', desk: 'no' }],
  })),
  { id: 'pad.move-to-other-side', input: { pad: 'x.files' }, act: ['placePad', 'x.files', 'right'], result: { pad: 'x.files', side: 'right', was: 'left' }, box: ['moveCurrentPad'] },
  { id: 'pad.reset-location', input: { pad: 'x.files' }, act: ['placePad', 'x.files', 'right'], result: { pad: 'x.files', side: 'right', was: 'left' }, box: ['restoreCurrentPad'] },
  { id: 'workspace.toggle-pin', input: { folder: 'C:/p' }, act: ['togglePin', 'C:/p'], result: { folder: 'C:/p', pinned: false }, box: ['togglePin', 'C:/p'] },
  ...(['pane', 'frame', 'desk'] as const).flatMap(level => DIRECTIONS.map((placement): Row => ({
    id: `pane.duplicate.${level}.${placement}`, input: { pane: 'c', desk: 'd2' }, act: ['duplicate', 'c', 'd2', { level, placement }, 'c'], result: { pane: 'new', desk: 'd2' },
    box: ['duplicateActive', { level, placement }], unknown: [{ pane: 'no', desk: 'd2' }, { pane: 'c', desk: 'no' }],
  }))),
]

/** The box as an agent opens it: one that makes a pane is told the call, and the person's run is not. */
const boxOfAgent = ([name, ...args]: unknown[]): unknown[] =>
  name === 'newPanel' ? [name, { ...(args[0] as object | undefined), call: 'c' }] : name === 'duplicateActive' ? [name, ...args, 'c'] : [name, ...args]

for (const row of rows) {
  test(`${row.id}: the act with input, the box without, nothing for a target that does not exist`, async () => {
    const act = house()
    assert.deepEqual(await act.result(row.id, row.input), row.result)
    assert.deepEqual([act.acts, act.boxes], [row.acts ?? [row.act], []])
    // The two of the pair are never offered to the person together.
    const box = house({ ctx: { noSuspend: row.id === 'pane.allow-suspend' } })
    assert.ok((await box.run(row.id)).ok)
    assert.deepEqual([box.acts, box.boxes], [[], [boxOfAgent(row.box)]])
    for (const source of ['palette', 'key', 'menu'] as const) assert.equal(await box.registry.run(row.id, source), 'ran')
    assert.deepEqual([box.acts, box.boxes], [[], [boxOfAgent(row.box), row.box, row.box, row.box]])
    for (const input of row.unknown ?? []) await house().refused(row.id, input, /there is no (pane|desk) "no"/)
    const { targets } = commandFunction(act.registry.get(row.id)!)
    assert.equal(targets !== undefined, row.unknown !== undefined)
  })
}

test('every field that names a pane, a desk or a drawer is a target', () => {
  const { registry } = house()
  let named = 0
  for (const f of registry.all().map(commandFunction)) {
    for (const [field, schema] of Object.entries((f.input.properties ?? {}) as Record<string, Json>)) {
      const kind = /\bids? of (?:the |a |any )?(?:agents' )?(pane|desk|drawer)/.exec(String(schema.description))?.[1]
      if (kind) named++
      assert.equal(f.targets?.[field], field === 'onScreen' ? 'person' : kind === 'drawer' ? 'desk' : kind, `${f.id} ${field}`)
    }
  }
  assert.ok(named > 40)
})

test('a pane reached in a desk of somebody else opens and closes nothing around it: the desk is named, and is the one it is in', async () => {
  for (const id of ['pane.duplicate.pane.right', 'frame.close-tabs']) {
    await house().refused(id, { pane: 'c' }, /which desk, in `desk`/)
    await house().refused(id, { pane: 'c', desk: 'd1' }, /not in the desk "d1"/)
  }
  await house().refused('pane.new', { ...OPEN, beside: 'a' }, /not in the desk "d2"/)
})

test('a field missing, a desk that takes no pane and what does not apply are refused before anything is done', async () => {
  await house().refused('pane.new', { folder: 'C:/dir', profile: 'fast' }, /which desk/)
  await house().refused('pane.new', { desk: 'd2', profile: 'fast' }, /`folder`/)
  await house().refused('pane.new', { desk: 'd2', folder: 'C:/dir' }, /`profile` or in `engine`/)
  await house().refused('pane.new-at-frame-edge', OPEN, /`beside`/)
  for (const desk of ['d3', 'sys', 'drawer']) await house().refused('pane.move', { pane: 'a', desk }, desk === 'd3' ? /hibernated/ : /not a desk of the queue/)
  await house().refused('pane.close', { stop: true }, /which pane/)
  await house().refused('pane.duplicate.pane.right', { pane: 'n', desk: 'd1' }, /only an agent or a terminal/)
  await house().refused('pane.switch-profile', { pane: 'a', profile: 'sh' }, /no profile "sh" for claude; there are: fast/)
  await house().refused('desk.actions', { desk: 'd2' }, /what changes/)
  await house().refused('desk.actions', { desk: 'd2', name: ' ', color: 'red' }, /needs a name/)
  await house().refused('desk.actions', { desk: 'ag', name: 'x', place: 'first' }, /no place/)
  await house().refused('desk.close', { desk: 'd2', stop: true, moveTo: 'd1' }, /not both/)
  await house().refused('drawer.convert-to-desk', { drawer: 'drawer-2' }, /empty/)
  await house({ unsaved: ['g'] }).refused('drawer.convert-to-desk', { drawer: 'drawer' }, /could not be saved/)
  await house().refused('workspace.open-folder', { folder: 'C:/no' }, /there is no folder/)
})

test('without its confirmation the act asks the person, for the pane or desk named, and tells what she answered', async () => {
  const yes = house()
  assert.deepEqual(await yes.result('pane.close', { pane: 'c' }), { closed: true })
  assert.deepEqual(await yes.result('desk.close', { desk: 'd2' }), { closed: true })
  assert.deepEqual([yes.acts, yes.boxes], [[], [['close', 'c'], ['closeDesk', 'd2']]])
  const no = house({ cancel: true })
  assert.deepEqual(await no.result('pane.close', { pane: 'c' }), { closed: false, why: 'cancelled' })
  assert.deepEqual(await no.result('desk.close', { desk: 'd2' }), { closed: false, why: 'cancelled' })
  const busy = house()
  await busy.result('pane.suspend', { pane: 'a' }); await busy.result('pane.hibernate', { pane: 'a' })
  assert.deepEqual(busy.acts, [['suspend', 'a', true], ['hibernate', 'a', true]])
  const links = house()
  await links.result('links.associate', { confirm: false })
  await links.result('pane.switch-profile', { pane: 'c' })
  assert.deepEqual([links.acts, links.boxes], [[], [['associateLinks'], ['switchProfile', 'c']]])
})

test('what is not saved stays, a slot of another machine is asked about, and the desk in view and the last one stay', async () => {
  const h = house({ unsaved: ['b'] })
  assert.deepEqual(await h.result('frame.close-tabs', { pane: 'a', desk: 'd1', stop: true }), { closed: ['a'], open: [{ pane: 'b', why: 'unsaved' }] })
  await h.result('pane.close', { pane: 'n', stop: true })
  await h.result('pane.close', { pane: 'w', stop: true })
  assert.deepEqual([h.acts, h.boxes], [[['close', 'a', 'stop'], ['close', 'n', 'keep']], [['close', 'w']]])
  assert.deepEqual(await house().result('desk.close', { desk: 'd1', stop: true }), { closed: false, why: 'in-view' })
  assert.deepEqual(await house({ desks: 1 }).result('desk.close', { desk: 'd2', stop: true }), { closed: false, why: 'last-desk' })
  const moved = house()
  await moved.result('desk.close', { desk: 'd2', moveTo: 'd1' })
  assert.deepEqual(moved.acts, [['closeDesk', 'd2', 'move', 'd1']])
  assert.deepEqual(await house().result('pane.move', { pane: 'p', desk: 'd2' }), { moved: false, why: 'in-pad' })
  assert.deepEqual(await house().result('pane.asleep', { pane: 'a' }), { woken: false, why: 'it is not hibernated' })
})

const SHOW_IDS = ['pane.next-tab', 'pane.previous-tab', 'pane.last', ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `pane.go.${n}`), ...DIRECTIONS.map(d => `frame.focus.${d}`)]

test('what a desk in front of the person shows changes only when that is asked for', async () => {
  for (const id of SHOW_IDS) await house().refused(id, { desk: 'd1' }, /looking at the desk "d1"/)
  for (const id of ['frame.toggle-collapse', 'frame.toggle-maximize']) {
    await house().refused(id, { pane: 'a', desk: 'd1' }, /looking at the desk "d1"/)
    await house().refused(id, { pane: 'c', desk: 'd1' }, /not in the desk "d1"/)
  }
  const h = house()
  assert.deepEqual(await h.result('pane.next-tab', { desk: 'd1', onScreen: 'person' }), { desk: 'd1', pane: 'b', was: 'a' })
  await h.result('frame.toggle-collapse', { pane: 'a', desk: 'd1', collapsed: true, onScreen: 'person' })
  assert.deepEqual([h.acts, h.boxes], [[['activate', 'd1', 'b'], ['setBoard', 'a', 'collapsed', true]], []])
})

test('the desk in front is asked for by a target only total reach has: tetherd refuses it to a being with its own desks', async () => {
  const reach = new Reach()
  const total = new Set(['all'])
  teachCore(reach, {
    recordOf: id => (total.has(id) ? { desks: 'all', house: 'yes' } : { desks: 'own', house: 'no' }) as never, deskExists: () => true, paneExists: () => true,
    ownerOf: d => (d === 'mine' ? 'own' : undefined), paneOwnerOf: () => undefined, deskOf: () => undefined, openerOf: () => undefined,
  })
  const functions = new FunctionRegistry({ verbs: new VerbRegistry({ keys: new SlotKeys(), stateOf: () => undefined, reach }), reach, log: () => {} })
  const sent: string[] = []
  const send = (m: { call?: string; id?: unknown }): void => { sent.push(String(m.id)); functions.handleResult({ t: 'function-result', id: 1, call: m.call, ok: true, output: null } as never, ctx) }
  const ctx = { client: 'app', conn: 1, send } as never
  functions.handleOffer({ t: 'functions-offer', id: 1, host: 'window', functions: house().registry.all().map(commandFunction) } as never, ctx)
  const run = async (being: string, id: string, input: Json): Promise<string> => {
    const r = await functions.run(beingFunctionCaller({ id: being, name: being }), `command.${id}`, input)
    return r.ok ? 'ok' : r.code
  }
  for (const id of SHOW_IDS) {
    assert.equal(await run('own', id, { desk: 'mine' }), 'ok')
    assert.equal(await run('own', id, { desk: 'mine', onScreen: 'person' }), 'unknown-target')
    assert.equal(await run('own', id, { desk: 'hers' }), 'unknown-target')
    assert.equal(await run('all', id, { desk: 'hers', onScreen: 'person' }), 'ok')
  }
  assert.equal(await run('own', 'frame.toggle-maximize', { pane: 'x', desk: 'mine' }), 'unknown-target')
  assert.equal(await run('own', 'pane.allow-suspend', { pane: 'x' }), 'unknown-function')
  for (const id of ['pad.move-to-other-side', 'workspace.toggle-pin']) assert.equal(await run('own', id, {}), 'unknown-function')
  assert.equal(sent.length, SHOW_IDS.length * 2)
})

test('a tab, a neighbour, a pad or a project that is not there is said; what is already so changes nothing', async () => {
  await house().refused('pane.go.4', { desk: 'd2' }, /has 3 tab\(s\), and no number 4/)
  await house().refused('frame.focus.left', { desk: 'd2' }, /no pane on that side/)
  await house().refused('pane.next-tab', { desk: 'd3' }, /has no pane/)
  await house().refused('pane.next-tab', { onScreen: 'person' }, /which desk/)
  await house().refused('pane.no-suspend', { pane: 'n' }, /not an agent's/)
  await house().refused('pane.details', { pane: 'n' }, /no status bar/)
  await house().refused('pad.move-to-other-side', { pad: 'no' }, /there are: x\.files \(Arquivos\)/)
  await house().refused('workspace.toggle-pin', { folder: 'C:/no' }, /no project C:\/no/)
  const h = house()
  assert.deepEqual(await h.result('pane.go.1', { desk: 'd2' }), { desk: 'd2', pane: 'c', was: 'c' })
  await h.result('frame.toggle-collapse', { pane: 'c', desk: 'd2', collapsed: false })
  await h.result('pane.details', { pane: 'c', shown: false })
  await h.result('pad.move-to-other-side', { pad: 'x.files', side: 'left' })
  await h.result('workspace.toggle-pin', { folder: 'C:/p', pinned: true })
  assert.deepEqual([h.acts, h.boxes], [[], []])
})

test('the neighbour is the nearest on that side, and what has no size is not one', () => {
  const at = (left: number, top: number, size = 100) => ({ left, top, width: size, height: size })
  const pool = [{ item: 'near', box: at(100, 0) }, { item: 'far', box: at(200, 0) }, { item: 'below', box: at(0, 100) }, { item: 'hidden', box: at(50, 0, 0) }]
  assert.equal(neighbourIn(at(0, 0), pool, 'right'), 'near')
  assert.equal(neighbourIn(at(0, 0), pool, 'below'), 'below')
  assert.equal(neighbourIn(at(0, 0), pool, 'left'), undefined)
})

test('a closed pad changes side closed, and an open one stays open', () => {
  const pads = [{ id: 'x.files', title: 'x', icon: 'x', defaultSide: 'left', scope: 'global' }, { id: 'x.other', title: 'y', icon: 'x', defaultSide: 'right', scope: 'global' }] as const
  const shown = openPad(emptySideBars(), pads, 'x.other')
  const closed = placePad(shown, pads, 'x.files', 'right')
  assert.deepEqual([closed.placement['x.files'], closed.left.open, closed.right.open], ['right', undefined, 'x.other'])
  const open = placePad(openPad(shown, pads, 'x.files'), pads, 'x.files', 'right')
  assert.deepEqual([open.left.open, open.right.open], [undefined, 'x.files'])
  assert.equal(placePad(shown, pads, 'x.files', 'left'), shown)
})

test('desk.actions changes the name, the color and the place at once, and says what changed', async () => {
  const h = house()
  assert.deepEqual(await h.result('desk.actions', { desk: 'd2', name: 'x', color: 'red', place: 'last' }), { desk: 'd2', changed: ['name', 'color', 'place'] })
  assert.deepEqual(h.acts, [['renameDesk', 'd2', 'x'], ['recolorDesk', 'd2', 'red'], ['placeDesk', 'd2', 'last']])
})

test('an act the port refuses is the error of the call', async () => {
  const r = await house({ port: { open: async () => ({ error: 'pasta não existe' }) } }).run('pane.new', OPEN)
  assert.ok(!r.ok && r.message === 'pasta não existe')
})

const HOUSE_ACTS = [['daemon.restart', 'restartDaemon'], ['app.reload-all', 'reloadAll'], ['app.quit-all', 'quitAll']] as const
for (const [id, method] of HOUSE_ACTS) {
  test(`${id}: waiting while the question is open, then the truth; confirmed, nobody is asked`, async () => {
    for (const answer of ['open', 'yes', 'no', 'confirmed'] as const) {
      const asks: unknown[] = []
      let questions = 0, acted = 0
      const host = { [method]: (how: { agent?: boolean; confirmed?: boolean } = {}) => {
        asks.push(how)
        return runHouseAct(how, { ask: () => { questions++; return answer === 'open' ? new Promise(() => {}) : Promise.resolve(answer === 'yes') }, act: async () => { acted++ } }, 5)
      } } as unknown as CommandHost
      const registry = new CommandRegistry(() => ({ pane: false, desks: 1, drawerOpen: false, focus: 'none' }))
      registry.register(...appCommands(host))
      const r = await runCommandFunction(registry, { call: 'c', id: `command.${id}`, input: answer === 'confirmed' ? { confirm: true } : {} }, 20)
      assert.ok(r.ok)
      assert.equal(acted, 0, 'the answer leaves before the act')
      const output = r.output as { outcome: string; result?: unknown }
      if (answer === 'open') assert.equal(output.outcome, 'waiting')
      else assert.deepEqual(output, { outcome: 'ran', result: answer === 'no' ? { started: false, why: 'cancelled' } : { started: true } })
      await new Promise(done => setTimeout(done, 30))
      assert.deepEqual([questions, acted], [answer === 'confirmed' ? 0 : 1, answer === 'yes' || answer === 'confirmed' ? 1 : 0])
      assert.deepEqual(asks, [{ agent: true, confirmed: answer === 'confirmed' }])
      // The person's own run carries nothing: always the question.
      await registry.run(id, 'palette', { confirm: true })
      assert.deepEqual([asks[1], questions], [{}, answer === 'confirmed' ? 1 : 2])
    }
  })
}

test('an act of the person starts at once', async () => {
  let acted = 0
  assert.deepEqual(await runHouseAct({}, { ask: async () => true, act: async () => { acted++ } }), { started: true })
  assert.equal(acted, 1)
})
