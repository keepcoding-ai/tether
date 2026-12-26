// The pad itself, over the fake DOM and the real client: a closed issue with versions to choose from is read with the open ones, stands
// in "Esperam você" and in the counts, and follows the events. Which rows there are and what is counted; no look and no time.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FNode } from './issues-pane-rig.ts'
import { IssuesClient, type IssuesDaemon } from '../../extensions/issues/renderer/client.ts'
import { IssuesPad, type PadDeps } from '../../extensions/issues/renderer/pad.ts'
import type { IssueEvent, Summary } from '../../extensions/issues/schema.ts'

const frames: (() => void)[] = []
/** Every element is 600 tall, told once. */
class Tall {
  private readonly told: (e: object[]) => void
  constructor(told: (e: object[]) => void) { this.told = told }
  observe(target: unknown): void { setImmediate(() => { this.told([{ target, contentRect: { height: 600, width: 300 } }]) }) }
  unobserve(): void {}
  disconnect(): void {}
}
const listens = { addEventListener: (): void => {}, removeEventListener: (): void => {} }
Object.assign(globalThis, {
  ResizeObserver: Tall, window: { ...listens }, getComputedStyle: () => ({ getPropertyValue: () => '' }),
  requestAnimationFrame: (f: () => void) => frames.push(f), cancelAnimationFrame: () => { frames.length = 0 },
})
Object.assign(document, listens)
const frame = async (): Promise<void> => { for (let i = 0; i < 5; i++) { await new Promise((r) => setImmediate(r)); for (const f of frames.splice(0)) f() } }

const NOW = Date.parse('2026-12-12T14:00:00Z')
let tick = 0
const issue = (id: string, o: Partial<Summary> = {}): Summary => ({
  id, number: 1, title: id, stage: 'doing', owner: 'a1', ownerName: 'Ana', to: 'user', toName: 'você', openedBy: 'user', openedByName: 'você', tags: [],
  created: '2026-12-12T08:00:00.000Z', updated: new Date(Date.parse('2026-12-12T13:00:00Z') + tick++ * 1000).toISOString(), withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...o,
})
const closed = (id: string, choices?: number): Summary => issue(id, { stage: 'closed', closedAt: '2026-12-12T12:00:00.000Z', withYou: choices ?? 0, ...(choices ? { choices } : {}) })

async function setup(open: Summary[], shut: Summary[]) {
  let hear: (e: IssueEvent) => void = () => {}
  const said: string[] = [], context: (string | undefined)[] = []
  const daemon: IssuesDaemon = {
    request: async <T>(name: string, args?: unknown): Promise<T> => {
      if (name !== 'list') return {} as T
      const a = args as { stage?: string[]; with_you?: boolean }
      const all = a.stage?.includes('closed') ? shut : open
      const issues = all.filter((s) => !a.with_you || s.withYou > 0)
      return { issues, total: issues.length, counts: { planning: 0, impeded: 0, doing: open.length, presenting: 0, closed: shut.length }, broken: 0 } as T
    },
    onEvent: (_name, l) => { if (_name === 'issue') hear = l as never; return { dispose: () => {} } },
  }
  const client = new IssuesClient(daemon)
  client.start()
  const none = { dispose: (): void => {} }
  const deps = {
    client, desks: { nameOf: () => undefined, onDidChange: () => none, tree: () => ({ desks: [] }), list: () => [] },
    agents: { onDidChange: () => none, chip: () => ({ key: '', build: () => undefined }) }, openTabs: { isOpen: () => false, onDidChange: () => () => {} },
    say: (t: string) => { said.push(t) }, linkify: (t: string) => document.createTextNode(t), now: () => NOW, workflows: {},
  } as unknown as PadDeps
  const pad = new IssuesPad({ padId: 'p', state: undefined, persist: () => {}, title: () => '', menuItems: () => [], setMenuHosted: () => {}, setContext: (t) => { context.push(t) }, menuChanged: () => {} }, deps)
  pad.setVisible(true)
  await frame()
  return { pad, said, context, tell: async (s: Summary) => { hear({ id: s.id, rev: 1, summary: s } as IssueEvent); await frame() }, items: () => pad.testView().items.join(' ') }
}

test('read with the open ones: in "Esperam você", counted once, and still counted among the closed', async () => {
  const p = await setup([issue('i_aberta1')], [closed('i_escolh1', 1), closed('i_pronta1')])
  assert.deepEqual(p.said, [], 'the loading failed')
  assert.match(p.items(), /moment\.you\|i_escolh1/)
  assert.match(p.items(), /moment\.doing\|i_aberta1/)
  assert.doesNotMatch(p.items(), /i_pronta1/)
  assert.deepEqual([p.context.at(-1), p.pad.testView().closedTotal], ['1 espera você', 2])
  assert.match((p.pad.element as unknown as FNode).textContent, /1 versão para escolher/)
})

test('the events: the choice made takes it out, one that comes brings it, and the closed are counted right', async () => {
  const p = await setup([issue('i_aberta1')], [closed('i_escolh1', 1), closed('i_pronta1')])
  await p.tell(closed('i_escolh1'))
  assert.doesNotMatch(p.items(), /i_escolh1/)
  assert.deepEqual([p.context.at(-1) || undefined, p.pad.testView().closedTotal], [undefined, 2])
  await p.tell(closed('i_pronta1', 2))
  assert.match(p.items(), /moment\.you\|i_pronta1/)
  assert.deepEqual([p.context.at(-1), p.pad.testView().closedTotal], ['1 espera você', 2])
  await p.tell(closed('i_aberta1'))
  assert.equal(p.pad.testView().closedTotal, 3)
  await p.tell(issue('i_pronta1'))
  assert.match(p.items(), /moment\.doing\|i_pronta1/)
  assert.equal(p.pad.testView().closedTotal, 2)
  assert.deepEqual(p.said, [])
})
