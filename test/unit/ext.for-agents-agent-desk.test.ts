// Tether for agents: the agent desk, slice 1 (extensions/for-agents/renderer/agent-desk.ts). One agent desk per agent (the rule
// the gesture, the command and the daemon share), the row of an agent tab's ⋯ that turns from "Dar uma mesa a X…" into "Abrir
// a mesa de X", the button that exists only with an agent desk and whose emblem opens and closes the one used last, and the
// dialog: nothing happens before "Dar a mesa"; then the desk is born closed and the owner is written as any desk's.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { DeskView, TetherUi } from '../../app/renderer/ext-api.ts'
import { agentDesk, agentDeskButton, agentDeskList, agentDeskTabRow, type AgentDeskInput } from '../../extensions/for-agents/renderer/agent-desk.ts'
import type { MenuFacts } from '../../extensions/for-agents/renderer/menus.ts'
import { giveAgentDeskDialog } from '../../extensions/for-agents/renderer/texts.ts'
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
    assert.deepEqual(agentDeskList(input(desks, 'm2', 'm2')).map(r => `${r.label}${r.open ? ' (aberta)' : ''}`), ['Mesa de Kai', 'Mesa de Atrium (aberta)'])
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
  const art = { emblem: (o: { name: string } | undefined) => [o ? `emblema de ${o.name}` : 'cards'], caret: () => 'seta' }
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
    assert.deepEqual(rec.calls.menu, [{ heading: 'Mesas de agente' }, { id: 'for-agents.agent-desk:m1', dynamic: true, icon: 'cards', label: 'Mesa de Kai', checked: true, agent: 'K', run: (rec.calls.menu[1] as { run: unknown }).run }])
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
