// Tether for agents: the agent desk, slice 1 (extensions/for-agents/renderer/agent-desk.ts). One agent desk per agent (the rule
// the gesture, the command and the daemon share), the row of an agent tab's ⋯ that turns from "Dar uma mesa a X…" into "Abrir
// a mesa de X", the button that exists only with an agent desk and whose emblem opens and closes the one used last, and the
// dialog: nothing happens before "Dar a mesa"; then the desk is born closed and the owner is written as any desk's.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { DeskView, TetherUi } from '../../app/renderer/ext-api.ts'
import { agentDesk, agentDeskButton, agentDeskList, agentDeskMenu, agentDeskTabRow, type AgentDeskEntry, type AgentDeskInput, type AgentDeskItem } from '../../extensions/for-agents/renderer/agent-desk.ts'
import type { MenuFacts } from '../../extensions/for-agents/renderer/menus.ts'
import { giveAgentDeskDialog, removeAgentDeskDialog } from '../../extensions/for-agents/renderer/texts.ts'
import { agentDeskOf, refusesAgentDesk, type Ownership } from '../../extensions/for-agents/rules.ts'

const own = (owner: string, extra: Partial<Ownership> = {}): Ownership => ({ owner, since: '2026-12-15T10:00:00', givenBy: 'user', ...extra })
const NAMES: Record<string, string> = { K: 'Kai', A: 'Atrium' }

describe('one agent desk per agent', () => {
  const desks = [{ id: 'd1' }, { id: 'm1', agent: true }, { id: 'm2', agent: true }]
  const owners: Record<string, Ownership> = { d1: own('K'), m1: own('K') }
  const ownerOf = (id: string): Ownership | undefined => owners[id]

  test('the agent desk an agent owns: only a live owner, only an agent desk', () => {
    assert.equal(agentDeskOf(desks, ownerOf, 'K'), 'm1')
    assert.equal(agentDeskOf(desks, ownerOf, 'A'), undefined, 'Atrium has none')
    assert.equal(agentDeskOf([{ id: 'd1' }], ownerOf, 'K'), undefined, 'a common desk it owns is not an agent desk')
    assert.equal(agentDeskOf(desks, id => (id === 'm1' ? own('K', { ended: { at: '', name: 'Kai' } }) : undefined), 'K'), undefined, 'a forgotten owner owns nothing')
  })

  test('a second agent desk is refused; the same one again, a common desk or another agent are not', () => {
    assert.ok(refusesAgentDesk(desks, ownerOf, 'm2', 'K'))
    assert.ok(!refusesAgentDesk(desks, ownerOf, 'm1', 'K'), 'the one it has')
    assert.ok(!refusesAgentDesk(desks, ownerOf, 'd1', 'K'), 'a common desk: no limit')
    assert.ok(!refusesAgentDesk(desks, ownerOf, 'm2', 'A'))
  })
})

const facts = (deskOwner: Record<string, Ownership>, desks: MenuFacts['desks'] = [{ id: 'd1', name: 'Tether' }, { id: 'm1', name: 'Mesa de Kai', agent: true }]): MenuFacts => ({
  panes: [
    { id: 'K', type: 'terminal', deskId: 'd1', title: 'Kai', agent: true },
    { id: 'sh', type: 'terminal', deskId: 'd1', title: 'shell', agent: false },
    { id: 'n', type: 'note', deskId: 'd1', title: 'notas', agent: false },
  ],
  desks,
  paneOwner: new Map(), paneHand: new Map(), deskHand: new Map(), frozen: new Map(),
  deskOwner: new Map(Object.entries(deskOwner)),
  nameOf: id => NAMES[id] ?? id,
})

describe('the row of an agent tab\'s ⋯', () => {
  test('without an agent desk: "Dar uma mesa a X…"; with one: "Abrir a mesa de X"', () => {
    assert.deepEqual(agentDeskTabRow(facts({}), 'K'), { do: 'give', agent: 'K', label: 'Dar uma mesa a Kai…' })
    assert.deepEqual(agentDeskTabRow(facts({ m1: own('K') }), 'K'), { do: 'open', agent: 'K', deskId: 'm1', label: 'Abrir a mesa de Kai' })
    assert.deepEqual(agentDeskTabRow(facts({ d1: own('K') }), 'K')?.do, 'give', 'a common desk it owns does not count')
  })

  test('only an agent\'s tab: not a shell, not a note', () => {
    assert.equal(agentDeskTabRow(facts({}), 'sh'), undefined)
    assert.equal(agentDeskTabRow(facts({}), 'n'), undefined)
  })
})

describe('the button in the capsule', () => {
  const view = (id: string, name: string, agent: boolean, panes: string[] = [], asleep = false): DeskView => ({ id, name, color: 'blue', asleep, panes, ...(agent ? { agent: true } : {}) })
  const input = (desks: DeskView[], last?: string, open?: string): AgentDeskInput => ({ desks, ownerOf: id => ({ m1: own('K'), m2: own('A') } as Record<string, Ownership>)[id], openId: open, lastId: last })

  test('no agent desk: no button', () => {
    assert.equal(agentDeskButton(input([view('d1', 'Tether', false)])), undefined)
  })

  test('one button for any number: the emblem of the one used last (else the first), pressed while it is open', () => {
    const desks = [view('d1', 'Tether', false), view('m1', 'Mesa de Kai', true), view('m2', 'Mesa de Atrium', true, ['p1', 'p2'], true)]
    assert.deepEqual(agentDeskButton(input(desks)), { deskId: 'm1', owner: 'K', open: false, title: 'Mesa de Kai: vazia' })
    assert.deepEqual(agentDeskButton(input(desks, 'm2', 'm2')), { deskId: 'm2', owner: 'A', open: true, title: 'Mesa de Atrium: 2 guias, hibernada' })
    assert.deepEqual(agentDeskList(input(desks, 'm2', 'm2')).map(r => `${r.label}${r.open ? ' (aberta)' : ''}`), ['Kai · vazia', 'Atrium · 2 guias (aberta)'])
  })
})

// ---- the thin part, on a fake app ------------------------------------------------------------------------------------------------

/** The few DOM calls the button makes, as plain objects. */
class El {
  className = ''; type = ''; title = ''; children: unknown[] = []
  attrs = new Map<string, string>()
  listeners = new Map<string, Array<() => void>>()
  append(...n: unknown[]): void { this.children.push(...n) }
  replaceChildren(...n: unknown[]): void { this.children = n }
  setAttribute(k: string, v: string): void { this.attrs.set(k, v) }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null }
  addEventListener(type: string, fn: () => void): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]) }
  getBoundingClientRect(): { left: number; bottom: number } { return { left: 10, bottom: 20 } }
  click(): void { for (const fn of this.listeners.get('click') ?? []) fn() }
}
;(globalThis as { document?: unknown }).document ??= { createElement: () => new El() }

function fakeApp(answer: 'give' | 'cancel' = 'give') {
  const desks: DeskView[] = [{ id: 'd1', name: 'Tether', color: 'blue', asleep: false, panes: ['K'] }]
  const objects = new Map<string, unknown>()
  const listeners: Array<() => void> = []
  const calls = { empties: [] as string[], created: [] as string[], toggled: [] as string[], asked: [] as string[], icons: [] as string[], mounted: [] as El[], menu: [] as unknown[] }
  let open: string | undefined
  let tabMenu: ((p: { id: string }) => Array<{ label?: string; run?: () => void }>) | undefined
  const changed = (): void => { for (const l of listeners) l() }
  const on = (l: () => void) => { listeners.push(l); return { dispose() {} } }
  const ui = {
    objects: {
      get: (kind: string, id: string, key: string) => objects.get(`${kind}:${id}:${key}`),
      set: async (kind: string, id: string, key: string, value: unknown) => { objects.set(`${kind}:${id}:${key}`, value); changed() },
      entries: (kind: string, key: string) => [...objects].filter(([k]) => k.startsWith(`${kind}:`) && k.endsWith(`:${key}`)).map(([k, v]) => [k.split(':')[1], v]),
      onDidChange: on,
    },
    desks: {
      list: () => desks,
      tree: () => ({ desks: [] }),
      onDidChange: on,
      agent: {
        create: ({ agentName }: { agentName: string }) => { const id = `m${desks.length}`; desks.push({ id, name: `Mesa de ${agentName}`, color: 'blue', asleep: false, panes: [], agent: true }); calls.created.push(id); changed(); return id },
        toggle: (id: string) => { calls.toggled.push(id); open = open === id ? undefined : id; changed(); return true },
        openId: () => open,
        lastId: () => desks.find(d => d.agent)?.id,
        setIcon: (id: string) => { calls.icons.push(id) },
        setEmptyState: (id: string) => { calls.empties.push(id); return { dispose() {} } },
        mount: (el: El) => { calls.mounted.push(el); return { dispose() {} } },
      },
    },
    agents: { nameOf: (id: string) => NAMES[id] ?? id, get: (id: string) => (id === 'K' ? { kind: 'claude', name: 'Kai' } : undefined), onDidChange: on },
    panes: {
      all: () => [{ id: 'K', type: 'terminal', agent: { kind: 'claude' } }],
      personEmblem: () => undefined,
      tabMenu: (p: typeof tabMenu) => { tabMenu = p; return { dispose() {} } },
    },
    dialogs: { ask: async (spec: { title: string }) => { calls.asked.push(spec.title); return { choice: answer, remember: false } } },
    menus: { context: (_x: number, _y: number, rows: unknown[]) => { calls.menu = rows } },
  }
  const art = { emblem: (o: { name: string } | undefined) => [o ? `emblema de ${o.name}` : 'cards'], caret: () => 'seta', leaf: () => 'folha' }
  const disposables = agentDesk(ui as unknown as TetherUi, art as never)
  const settle = (): Promise<void> => new Promise(r => setTimeout(r, 0))
  const row = () => tabMenu!({ id: 'K' })
  return { calls, objects, row, settle, disposables }
}

describe('giving a desk, on the app', () => {
  test('nothing before "Dar a mesa": cancelling creates nothing and writes nothing', async () => {
    const app = fakeApp('cancel')
    await app.settle()
    assert.equal(app.calls.mounted.length, 0, 'no agent desk: the capsule stays as it is')
    app.row()[0]!.run!()
    await app.settle()
    assert.deepEqual(app.calls.asked, ['Dar uma mesa a Kai'])
    assert.deepEqual(app.calls.created, [])
    assert.equal(app.objects.size, 0)
  })

  test('"Dar a mesa": the desk is born closed, the owner is written, the button comes, the row opens it, a second gift is refused', async () => {
    const app = fakeApp()
    await app.settle()
    assert.equal(app.row()[0]!.label, 'Dar uma mesa a Kai…')
    app.row()[0]!.run!()
    await app.settle()
    assert.deepEqual(app.calls.created, ['m1'])
    assert.deepEqual(app.calls.toggled, [], 'born closed: the person stays where she was')
    const owner = app.objects.get('desk:m1:owner') as Ownership
    assert.deepEqual({ owner: owner.owner, givenBy: owner.givenBy }, { owner: 'K', givenBy: 'user' })
    await app.settle()
    assert.equal(app.calls.mounted.length, 1, 'with an agent desk, the button is in the capsule')

    assert.equal(app.row()[0]!.label, 'Abrir a mesa de Kai')
    app.row()[0]!.run!()
    assert.deepEqual(app.calls.toggled, ['m1'], 'the row opens the desk it has')
    app.row()[0]!.run!()
    assert.deepEqual(app.calls.toggled, ['m1'], 'already open: it stays')
    assert.deepEqual(app.calls.created, ['m1'], 'never a second desk')
    await app.settle()
    assert.deepEqual(app.calls.icons, ['m1'], 'the open popup\'s header wears the emblem')
    assert.deepEqual(app.calls.empties, ['m1'], 'the desk draws its own empty state, once')
  })

  test('the emblem opens and the same click closes; the arrow lists the desks, the open one marked', async () => {
    const rec = fakeApp()
    rec.row()[0]!.run!()
    await rec.settle(); await rec.settle()
    assert.equal(rec.calls.mounted.length, 1)
    const [bolt, arrow] = rec.calls.mounted[0]!.children as El[]
    assert.deepEqual(bolt!.children, ['emblema de Kai'])
    assert.equal(bolt!.title, 'Mesa de Kai: vazia')
    bolt!.click()
    assert.deepEqual(rec.calls.toggled, ['m1'])
    await rec.settle()
    assert.equal(bolt!.getAttribute('aria-pressed'), 'true')
    arrow!.click()
    const [head, row] = rec.calls.menu as [unknown, { id: string; label: string; agent: string; trail?: El; children: Array<{ label?: string }> }]
    assert.deepEqual(head, { heading: 'Mesas de agente' })
    assert.deepEqual([row.id, row.label, row.agent], ['for-agents.agent-desk:m1', 'Kai', 'K'])
    assert.equal((row.trail!.children[0] as El & { textContent: string }).textContent, ' · vazia', 'the count rides dimmed beside the name')
    assert.equal(((row.trail!.children[1] as El).children[0] as El & { textContent: string }).textContent, 'aberta', 'the open desk wears the pill')
    assert.equal(row.children[0]!.label, 'Fechar a mesa', 'the open one: "Fechar a mesa" in place of "Ver a mesa"')
    bolt!.click()
    assert.deepEqual(rec.calls.toggled, ['m1', 'm1'], 'the same click closes it')
  })
})

describe('the dialog', () => {
  test('says what the agent comes to have, in the design\'s words', () => {
    const d = giveAgentDeskDialog({ to: 'knot-mesa' })
    assert.equal(d.title, 'Dar uma mesa a knot-mesa')
    const lines = [{ icon: 'cards', text: 'uma mesa própria, no máximo uma por agente' }, { icon: 'terminal-window', text: 'o comando das guias dela, como você comanda' }, { icon: 'book-open', text: 'as instruções de como conduzi-la' }]
    assert.deepEqual(d.context, { icon: 'robot', name: 'knot-mesa passa a ter', lines }, 'no emblem known: the robot stands for it')
    const mark = { type: 'letter', letter: 'K', hue: 3 } as const
    assert.deepEqual(giveAgentDeskDialog({ to: 'knot-mesa', engine: { icon: 'ghost', mark } }).context, { mark, name: 'knot-mesa passa a ter', lines }, "the emblem alone by the name, no engine icon")
    assert.deepEqual(d.choices.map(c => [c.label, c.consequence]), [['Dar a mesa', 'A guia de knot-mesa continua onde está. Você pode tirar a mesa quando quiser.']])
    assert.equal(d.defaultChoice, 'give')
    assert.equal(d.cancelLabel, 'Cancelar')
  })
})

// ---- slice 2: the arrow's menu manages each desk without opening it ---------------------------------------------------------

describe('the arrow\'s menu (slice 2)', () => {
  const view = (id: string, name: string, panes: string[], asleep = false): DeskView => ({ id, name, color: 'blue', asleep, panes, agent: true })
  const owners: Record<string, Ownership> = { m1: own('K'), m2: own('A'), m3: own('R') }
  const NAME: Record<string, string> = { K: 'knot-mesa', A: 'knot-cliente', R: 'revisor' }
  const SUSPENDED = new Set(['c1', 'c2'])
  const input = (open?: string, extra: Partial<AgentDeskInput> = {}): AgentDeskInput => ({
    desks: [view('d1', 'Tether', []) as DeskView, view('m1', 'Mesa de knot-mesa', ['w1', 'w2', 'n1']), view('m2', 'Mesa de knot-cliente', ['c1', 'c2', 'n2']), view('m3', 'Mesa de revisor', ['r1'], true)]
      .map(d => (d.id === 'd1' ? { id: d.id, name: d.name, color: d.color, asleep: false, panes: [] } : d)),
    ownerOf: id => owners[id], openId: open, lastId: undefined, nameOf: id => NAME[id] ?? id,
    paneOf: id => ({ agent: !id.startsWith('n'), suspended: SUSPENDED.has(id) }),
    ...extra,
  })
  const labels = (rows: readonly AgentDeskEntry[]): string[] => rows.map(r => (r === 'sep' ? '|' : r.label))

  test('a row per awake desk ("X · N guias"); the hibernated ones only under "Hibernadas"', () => {
    const m = agentDeskMenu(input())
    assert.deepEqual(m.awake.map(r => r.label), ['knot-mesa · 3 guias', 'knot-cliente · 3 guias'])
    assert.deepEqual(m.asleep.map(r => r.label), ['revisor · 1 guia'])
  })

  test('the management in the design\'s order; "Ver a mesa" first, "Tirar a mesa de X…" last', () => {
    const [mesa] = agentDeskMenu(input()).awake
    assert.deepEqual(labels(mesa!.manage), ['Ver a mesa', 'Ir para knot-mesa', '|', 'Suspender', 'Hibernar', '|', 'Pausar knot-mesa nesta mesa', 'Assumir o comando da mesa', 'O que knot-mesa pode aqui…', '|', 'Tirar a mesa de knot-mesa…'])
    assert.equal((mesa!.manage.at(-1) as AgentDeskItem).danger, true)
  })

  test('the open one: "Fechar a mesa" and the mark; the suspended one (every agent pane suspended): "Retomar"', () => {
    const [mesa, cliente] = agentDeskMenu(input('m1')).awake
    assert.equal(mesa!.open, true)
    assert.equal(labels(mesa!.manage)[0], 'Fechar a mesa')
    assert.equal(mesa!.suspended, false)
    assert.equal(cliente!.suspended, true, 'the note does not count: both agent panes are suspended')
    assert.equal(labels(cliente!.manage)[3], 'Retomar')
    assert.deepEqual((cliente!.manage[3] as AgentDeskItem).act, { do: 'resume', deskId: 'm2' })
    const half = agentDeskMenu(input(undefined, { paneOf: id => ({ agent: !id.startsWith('n'), suspended: id === 'c1' }) })).awake[1]!
    assert.equal(half.suspended, false, 'one agent pane still up: not suspended')
    const notes = agentDeskList({ ...input(), desks: [view('m1', 'Mesa de knot-mesa', ['n1'])] })[0]!
    assert.equal(notes.suspended, false, 'no agent pane: never suspended')
  })

  test('the hibernated one: Ver a mesa (wakes and opens), Despertar sem abrir, Ir para X, Tirar a mesa de X…', () => {
    const [rev] = agentDeskMenu(input()).asleep
    assert.deepEqual(labels(rev!.manage), ['Ver a mesa', 'Despertar sem abrir', '|', 'Ir para revisor', '|', 'Tirar a mesa de revisor…'])
    assert.deepEqual((rev!.manage[0] as AgentDeskItem).act, { do: 'wake-open', deskId: 'm3' })
  })

  test('a paused or taken desk turns its rows back; a desk whose owner ended has no owner\'s rows', () => {
    const paused = agentDeskMenu(input(undefined, { handOf: id => (id === 'm1' ? { with: 'user', why: 'paused', by: 'gesture', since: '' } : undefined) })).awake[0]!
    assert.equal(labels(paused.manage)[6], 'Retomar knot-mesa nesta mesa')
    const ended = agentDeskList({ ...input(), ownerOf: id => (id === 'm1' ? own('K', { ended: { at: '', name: 'knot-mesa' } }) : owners[id]) })[0]!
    assert.deepEqual(labels(ended.manage), ['Ver a mesa', '|', 'Suspender', 'Hibernar', '|', 'Tirar a mesa de knot-mesa…'])
  })

  test('the dialog of "Tirar": the design\'s words for 0, 1 and N panes', () => {
    assert.equal(removeAgentDeskDialog({ agent: 'revisor', panes: 0 }).message, 'Ela vira uma mesa comum, sua.')
    assert.equal(removeAgentDeskDialog({ agent: 'revisor', panes: 1 }).message, 'Ela vira uma mesa comum, sua, com a guia dentro. Nada é fechado.')
    const d = removeAgentDeskDialog({ agent: 'knot-mesa', panes: 4 })
    assert.equal(d.title, 'Tirar a mesa de knot-mesa')
    assert.equal(d.message, 'Ela vira uma mesa comum, sua, com as 4 guias dentro. Nada é fechado.')
    assert.deepEqual(d.choices.map(c => [c.id, c.label, c.consequence]), [['remove', 'Tirar a mesa', 'knot-mesa deixa de comandar esta mesa; você pode dar outra quando quiser.']])
  })
})

/** A fake app with agent desks already given, for the gestures of the arrow's menu. */
function deskApp(answer: 'remove' | 'cancel' = 'remove') {
  const desks: DeskView[] = [
    { id: 'd1', name: 'Tether', color: 'blue', asleep: false, panes: ['K'] },
    { id: 'm1', name: 'Mesa de Kai', color: 'blue', asleep: false, panes: ['w1', 'w2', 'n1'], agent: true },
    { id: 'm2', name: 'Mesa de Atrium', color: 'blue', asleep: true, panes: ['a1'], agent: true },
  ]
  const objects = new Map<string, unknown>([['desk:m1:owner', own('K')], ['desk:m2:owner', own('A')]])
  const suspended = new Set<string>()
  const calls = { suspended: [] as string[], requests: [] as Array<[string, unknown]>, marked: [] as Array<[string, boolean]>, asked: [] as Array<{ title: string; message?: string }>, focused: [] as string[], woke: [] as string[], slept: [] as string[], toggled: [] as string[], menu: [] as unknown[] }
  let open: string | undefined
  const on = () => ({ dispose() {} })
  const ui = {
    objects: {
      get: (kind: string, id: string, key: string) => objects.get(`${kind}:${id}:${key}`),
      set: async (kind: string, id: string, key: string, value: unknown) => { if (value === undefined) objects.delete(`${kind}:${id}:${key}`); else objects.set(`${kind}:${id}:${key}`, value) },
      entries: (kind: string, key: string) => [...objects].filter(([k]) => k.startsWith(`${kind}:`) && k.endsWith(`:${key}`)).map(([k, v]) => [k.split(':')[1], v]),
      onDidChange: on,
    },
    desks: {
      list: () => desks,
      tree: () => ({ desks: desks.map(d => ({ id: d.id, panes: d.panes.map(id => ({ id, ...(suspended.has(id) ? { suspended: true } : {}) })) })) }),
      wake: async (id: string) => { calls.woke.push(id); desks.find(d => d.id === id)!.asleep = false; return { state: 'woke', panes: [] } },
      hibernate: async (id: string) => { calls.slept.push(id); return { state: 'asleep', panes: [] } },
      onDidChange: on,
      agent: {
        toggle: (id: string) => { calls.toggled.push(id); open = open === id ? undefined : id; return true },
        setMarked: (id: string, marked: boolean) => { calls.marked.push([id, marked]); const d = desks.find(x => x.id === id)!; if (!marked) delete d.agent; return true },
        openId: () => open, lastId: () => 'm1',
        setIcon: () => {}, setEmptyState: () => ({ dispose() {} }), mount: () => ({ dispose() {} }),
      },
    },
    agents: { nameOf: (id: string) => NAMES[id] ?? id, get: () => undefined, focus: (id: string) => { calls.focused.push(id) }, onDidChange: on },
    panes: {
      all: () => ['K', 'w1', 'w2', 'a1'].map(id => ({ id, type: 'terminal', agent: 'claude' })).concat([{ id: 'n1', type: 'note' } as never]),
      suspend: async (id: string) => { calls.suspended.push(id); suspended.add(id); return 'suspended' },
      personEmblem: () => undefined,
      tabMenu: () => ({ dispose() {} }),
    },
    daemon: { request: async (name: string, args: unknown) => { calls.requests.push([name, args]); return { ok: true } } },
    commands: { run: async () => undefined },
    dialogs: { ask: async (spec: { title: string; message?: string }) => { calls.asked.push(spec); return { choice: answer, remember: false } } },
    menus: { context: (_x: number, _y: number, rows: unknown[]) => { calls.menu = rows } },
  }
  const settle = (): Promise<void> => new Promise(r => setTimeout(r, 0))
  return { ui, calls, objects, desks, suspended, settle }
}

describe('the arrow\'s gestures, on the app', () => {
  // The split the button is drawn in: built once in agentDesk; reached through mount.
  async function arrowOf(app: ReturnType<typeof deskApp>): Promise<El> {
    let split: El | undefined
    app.ui.desks.agent.mount = ((el: El) => { split = el; return { dispose() {} } }) as never
    agentDesk(app.ui as unknown as TetherUi, { emblem: () => ['emblema'], caret: () => 'seta', leaf: () => 'folha' } as never)
    await app.settle()
    return (split!.children as El[])[1]!
  }
  type Row = { id?: string; label: string; trail?: El; children?: Row[]; run(): void }
  const rowsOf = async (app: ReturnType<typeof deskApp>): Promise<Row[]> => { (await arrowOf(app)).click(); return app.calls.menu as Row[] }
  const find = (rows: readonly Row[] | undefined, label: string): Row => rows!.find(r => typeof r === 'object' && r.label === label)!

  test('the menu: the awake desk, then "Hibernadas · 1" with the hibernated one inside, each a submenu', async () => {
    const app = deskApp()
    const rows = await rowsOf(app)
    assert.deepEqual(rows.map(r => (typeof r === 'string' ? r : (r as { heading?: string }).heading ?? r.label)), ['Mesas de agente', 'Kai', 'sep', 'Hibernadas · 1'])
    const asleep = find(rows, 'Hibernadas · 1')
    assert.deepEqual(asleep.children!.map(r => r.label), ['Atrium'])
    assert.deepEqual(find(asleep.children, 'Atrium').children!.map(r => (typeof r === 'string' ? '|' : r.label)), ['Ver a mesa', 'Despertar sem abrir', '|', 'Ir para Atrium', '|', 'Tirar a mesa de Atrium…'])
  })

  test('"Suspender" suspends every agent pane of the desk at once; then the desk is "suspensa" and "Retomar" asks the daemon', async () => {
    const app = deskApp()
    find(find(await rowsOf(app), 'Kai').children, 'Suspender').run()
    await app.settle()
    assert.deepEqual(app.calls.suspended, ['w1', 'w2'], 'the agent panes, not the note')
    const row = find(await rowsOf(app), 'Kai')
    assert.deepEqual((row.trail!.children[1] as El).children, ['folha', 'suspensa'])
    find(row.children, 'Retomar').run()
    await app.settle()
    assert.deepEqual(app.calls.requests, [['resume-panes', { panes: ['w1', 'w2'] }]])
  })

  test('"Tirar a mesa de X…": asks first; cancelled, nothing; confirmed, the owner goes and the mark goes, no pane closed', async () => {
    const no = deskApp('cancel')
    find(find(await rowsOf(no), 'Kai').children, 'Tirar a mesa de Kai…').run()
    await no.settle()
    assert.deepEqual(no.calls.asked.map(a => a.message), ['Ela vira uma mesa comum, sua, com as 3 guias dentro. Nada é fechado.'])
    assert.deepEqual(no.calls.marked, [])
    assert.ok(no.objects.has('desk:m1:owner'))

    const yes = deskApp('remove')
    find(find(await rowsOf(yes), 'Kai').children, 'Tirar a mesa de Kai…').run()
    await yes.settle(); await yes.settle()
    assert.deepEqual(yes.calls.marked, [['m1', false]])
    assert.equal(yes.objects.has('desk:m1:owner'), false, 'the agent no longer commands it')
    assert.deepEqual(yes.desks.find(d => d.id === 'm1')!.panes, ['w1', 'w2', 'n1'], 'the panes stay in it')
  })

  test('"Ir para X" goes to the owner\'s tab; on a hibernated desk "Ver a mesa" wakes it and opens it', async () => {
    const app = deskApp()
    const rows = await rowsOf(app)
    find(find(rows, 'Kai').children, 'Ir para Kai').run()
    assert.deepEqual(app.calls.focused, ['K'])
    find(find(find(rows, 'Hibernadas · 1').children, 'Atrium').children, 'Ver a mesa').run()
    await app.settle(); await app.settle()
    assert.deepEqual([app.calls.woke, app.calls.toggled], [['m2'], ['m2']])
  })
})
