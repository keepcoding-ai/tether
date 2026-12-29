// The issue's tab with its gestures, over the fake DOM (issues-pane-rig.ts), the real client and a fake daemon that records every
// request and answers by a handler the test sets (it may hold an answer to prove the lock, or refuse it). The host's menu, picker and
// notices are recorded too. What is proven here is what is asked of the daemon and what is built; the real focus ring, the real
// textarea and the menu's own look are proven only in the app.
import assert from 'node:assert/strict'
import { doc, FNode } from './issues-pane-rig.ts'
import { IssuesClient, type IssuesDaemon } from '../../extensions/issues/renderer/client.ts'
import { IssuePane, type IssueHost } from '../../extensions/issues/renderer/issue-pane.ts'
import type { ActMenuEntry, ActMenuRow } from '../../extensions/issues/renderer/acts.ts'
import type { PlanLike } from '../../extensions/issues/renderer/sections.ts'
import type { IssueEvent } from '../../extensions/issues/schema.ts'
import { ISSUE_ID, Scene } from './issues-screen-fixture.ts'

/** The rows with the rows of every submenu laid out after it. */
const withKids = (rows: readonly ActMenuEntry[]): ActMenuEntry[] => rows.flatMap((r): ActMenuEntry[] => (r !== 'sep' && 'children' in r && r.children && r.id !== 'issues.discuss-other' ? [r, ...withKids(r.children)] : [r]))
export const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

export interface Call { name: string; args: Record<string, unknown> }

export class Daemon implements IssuesDaemon {
  calls: Call[] = []
  /** The answer to a request other than `read`; the default says the act was done. */
  handler: (name: string, args: Record<string, unknown>) => unknown = () => ({ acted: true })
  private readonly listeners = new Set<(e: IssueEvent) => void>()
  private readonly scene: Scene
  constructor(scene: Scene) { this.scene = scene }
  request<T>(name: string, args?: unknown): Promise<T> {
    const a = (args ?? {}) as Record<string, unknown>
    if (name === 'read') return Promise.resolve(clone(this.scene.document()) as T)
    this.calls.push({ name, args: a })
    try { return Promise.resolve(this.handler(name, a) as T) } catch (e) { return Promise.reject(e) }
  }
  onEvent<T>(_name: string, listener: (payload: T) => void): { dispose(): void } {
    const l = listener as unknown as (e: IssueEvent) => void
    this.listeners.add(l)
    return { dispose: () => { this.listeners.delete(l) } }
  }
  emit(e: IssueEvent): void { for (const l of [...this.listeners]) l(e) }
  named(name: string): Call[] { return this.calls.filter((c) => c.name === name) }
}

export const refusal = (code: string, message: string): Error => Object.assign(new Error(message), { code })

export interface ActsRig {
  daemon: Daemon; scene: Scene; pane: IssuePane; client: IssuesClient
  menus: { x: number; y: number; rows: ActMenuEntry[]; surface?: string }[]
  picks: { title: string; items: unknown[]; create?: (q: string) => { value: unknown; label: string } | undefined }[]
  /** What the next picker answers. */
  picked: { value: unknown }[]
  said: string[]
  /** The closings the tab waits to hear (the issues its pause waits for). */
  closing: { issue: string; listener: () => void }[]
  copied: { issue: string; item: string | undefined }[]
  agents: { id: string; name: string; kind: string }[]
  /** The channels' feed as the tab sees it: the directory, what was created, the quotes taken and what the doors answer. */
  chan: {
    list: { id: string; name: string; closed?: boolean }[]
    created: string[]
    createAnswer: { ok: true; id: string } | { refusal: string }
    quotes: { how: 'openWithQuote' | 'peek'; channel: string; quote: { label: string; link: string; text: string; card?: { to?: string } } | undefined }[]
    door: { openWithQuote: boolean; peek: boolean }
    /** The listeners of each channel, as `onChannel` registered them. */
    heard: Map<string, Set<() => void>>
  }
  markdown: { fail: Error | undefined; asked: number }
  show(v: boolean): void
  el: FNode
  rows(): FNode[]
  row(id: string): FNode
  /** The line of a row: what takes the keyboard and folds it. */
  head(id: string): FNode
  /** The menu's row by id from the last menu opened. */
  menuRow(id: string): Exclude<ActMenuRow, 'sep'>
  menuIds(): string[]
  field(id: string): FNode | undefined
  input(id: string): FNode
  push(id: string, text: string): void
  press(target: FNode, key: string, more?: object): void
  by(row: FNode, selector: string): FNode
}

/** The queue desks the rig's app has. */
export const DESKS = [{ id: 'd_obra', name: 'Obra' }, { id: 'd_casa', name: 'Casa' }]

/** The drawers, the second one renamed by the person. */
export const DRAWERS = [{ id: 'drawer', name: 'Gaveta' }, { id: 'drawer-2', name: 'Recados' }, { id: 'drawer-3', name: 'Gaveta 3' }, { id: 'drawer-4', name: 'Gaveta 4' }]

export async function setupActs(scene: Scene, o: { visible?: boolean; host?: Partial<IssueHost> } = {}): Promise<ActsRig> {
  const daemon = new Daemon(scene)
  const client = new IssuesClient(daemon)
  client.start()
  const menus: ActsRig['menus'] = []
  const picks: ActsRig['picks'] = []
  const picked: ActsRig['picked'] = []
  const said: string[] = []
  const closing: ActsRig['closing'] = []
  const copied: ActsRig['copied'] = []
  const agents: ActsRig['agents'] = [{ id: 'a1', name: 'ana', kind: 'claude' }, { id: 'k2', name: 'kai', kind: 'claude' }]
  const markdown: ActsRig['markdown'] = { fail: undefined, asked: 0 }
  const chan: ActsRig['chan'] = { list: [{ id: 'c_1', name: 'obra', closed: false }, { id: 'c_2', name: 'velho', closed: true }], created: [], createAnswer: { ok: true, id: 'c_9' }, quotes: [], door: { openWithQuote: true, peek: true }, heard: new Map() }
  const api = { title: 'Issue', visibility: [] as ((e: { isVisible: boolean }) => void)[] }
  const host: IssueHost = {
    client,
    linkify: (t) => doc.createTextNode(t) as never,
    copyLink: async (issue, item) => { copied.push({ issue, item }); return true },
    menu: (x, y, rows, _opener, surface) => { menus.push({ x, y, rows: [...rows], ...(surface ? { surface } : {}) }) },
    bar: (o) => {
      const element = new FNode('button')
      element.className = 'is-more'
      element.addEventListener('click', (e) => { o.openMenu((e.clientX as number | undefined) ?? 0, (e.clientY as number | undefined) ?? 0, element as never) })
      return { element: element as never, dispose: () => {} }
    },
    pick: (spec) => { picks.push({ title: spec.title, items: spec.items as unknown[], ...(spec.create ? { create: spec.create as never } : {}) }); return Promise.resolve(picked.shift()?.value as never) },
    onClosed: (issue, listener) => { closing.push({ issue, listener }); return { dispose: () => { const at = closing.findIndex((c) => c.listener === listener); if (at >= 0) closing.splice(at, 1) } } },
    agents: () => agents,
    channels: {
      list: () => chan.list,
      create: (name) => { chan.created.push(name); return Promise.resolve(chan.createAnswer) },
      openWithQuote: (channel, quote) => { chan.quotes.push({ how: 'openWithQuote', channel, quote }); return chan.door.openWithQuote },
      peek: (channel, quote) => { chan.quotes.push({ how: 'peek', channel, quote }); return chan.door.peek },
    },
    onChannel: (id, l) => { const set = chan.heard.get(id) ?? new Set(); chan.heard.set(id, set); set.add(l); return { dispose: () => { set.delete(l) } } },
    desks: { list: () => DESKS, drawers: () => DRAWERS, nameOf: (id) => [...DESKS, ...DRAWERS].find((d) => d.id === id)?.name, onDidChange: () => ({ dispose: () => {} }) },
    say: (t) => { said.push(t) },
    mountPlan: () => ({ update: () => {}, reveal: () => true, setVisible: () => {}, dispose: () => {} }) as PlanLike,
    markdown: () => { markdown.asked++; return markdown.fail ? Promise.reject(markdown.fail) : Promise.resolve({ element: new FNode('iframe') as never, set: () => {}, dispose: () => {} }) },
    saved: () => {},
    now: () => Date.parse('2026-12-12T12:00:00.000Z'),
    ...o.host,
  }
  const pane = new IssuePane(host, ISSUE_ID)
  pane.init({
    params: { issueId: ISSUE_ID },
    api: {
      id: `issue:${ISSUE_ID}`, get title() { return api.title }, isVisible: o.visible ?? true,
      onDidVisibilityChange: (cb: (e: { isVisible: boolean }) => void) => { api.visibility.push(cb); return { dispose: () => {} } },
      setTitle: (t: string) => { api.title = t },
      updateParameters: () => {},
    },
  } as never)
  await tick()
  const el = pane.element as unknown as FNode
  const rig: ActsRig = {
    daemon, scene, pane, client, menus, picks, picked, said, closing, copied, agents, chan, markdown, el,
    show: (v) => { for (const cb of api.visibility) cb({ isVisible: v }) },
    rows: () => el.querySelectorAll('.is-it'),
    row: (id) => { const r = el.querySelectorAll('.is-it').find((e) => e.dataset.id === id); assert.ok(r, `row ${id}`); return r },
    head: (id) => rig.by(rig.row(id), '.is-ih'),
    // The menu's rows by id, the rows inside a submenu (Canal ›, Mesa ›, Dormir ›…) included, in the order a person would reach them.
    menuRow: (id) => { const m = menus[menus.length - 1]; assert.ok(m, 'a menu was opened'); const r = withKids(m.rows).find((x): x is Exclude<ActMenuRow, 'sep'> => x !== 'sep' && 'id' in x && x.id === id); assert.ok(r, `menu row ${id}`); return r },
    menuIds: () => withKids(menus[menus.length - 1]?.rows ?? []).flatMap((r) => (r === 'sep' ? ['-'] : 'id' in r ? [r.id] : [])),
    field: (id) => el.querySelectorAll('.is-fd').find((f) => f.dataset.fk?.endsWith(`:${id}`)),
    input: (id) => { const f = rig.field(id); assert.ok(f, `field of ${id}`); return f.querySelector('.is-in')! },
    push: (id, text) => { rig.input(id).value = text },
    press: (target, key, more = {}) => { target.fire('keydown', { key, ...more }) },
    by: (row, selector) => { const e = row.querySelector(selector); assert.ok(e, `${selector} in row`); return e },
  }
  return rig
}

export { doc, FNode }
