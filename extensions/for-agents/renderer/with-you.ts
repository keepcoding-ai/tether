// The pane that stays with the person, in the app ("D ajustada"; the rules are with-you-rules.ts, the daemon side
// daemon/with-you.ts): the owner's request on a pane she holds ("Devolver" / "Ainda preciso"), the menu of the
// "Com você" seal (marks.ts draws it; a pane nobody asks for shows only that), the "Comigo" indicator of the top bar (count, list, "Devolver todos") and the touches the
// daemon's quiet periods are made of.
//
// Cost: one pass per change of the data (coalesced in a microtask) that walks only the panes with a `hand` of their own; the
// touches cost a Set lookup per gesture and send at most one request per pane every TOUCH_EVERY_MS (a key over an open request
// goes at once: it answers it); the countdown is the core's (`deadline`).
import type { ContextMenuRow, Disposable, PaneRequest, TetherUi } from '../../../app/renderer/ext-api.ts'
import { toDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { WITH_YOU_STATUS } from '../manifest.ts'
import { OBJECT_KEYS, effective, type DeskFacts, type Frozen, type Hand, type Ownership } from '../rules.ts'
import { beingName } from './owner-name.ts'
import { askGesture } from './gestures.ts'
import { titleOf } from './menus.ts'
import { NUDGE_KEY, asAsk, askText, configOf, heldRows, type Ask, type HeldRow } from '../with-you-rules.ts'
import type { HeldMark } from './view-model.ts'

/** A touch of the same pane reaches the daemon at most this often (the nudge is seconds long; this only bounds the requests). */
export const TOUCH_EVERY_MS = 2000

export const WITH_YOU_TEXT = {
  keep: 'Pegar para mim (ele não pede)',
  giveBack: (o: string) => `Devolver a ${o}`,
  give: 'Devolver',
  still: 'Ainda preciso',
  head: (n: number) => `Agentes comigo (${n})`,
  none: 'Nenhuma guia de agente está com você.',
  all: (n: number) => `Devolver todos (${n})`,
  title: (n: number, asking: boolean) => n === 0 ? 'Comigo: nenhuma guia de agente está com você' : `Comigo: ${n} ${n === 1 ? 'guia de agente está' : 'guias de agente estão'} com você${asking ? ', com pedido do agente' : ''}`,
  since: (min: number) => min < 1 ? 'com você agora' : `com você há ${min} min`,
  kept: 'pegou para você',
  asks: (o: string) => `${o} pede a guia de volta`,
} as const

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

const logged = (written: Promise<unknown>): void => { written.catch((e: unknown) => console.error(`for-agents: com você: ${(e as Error).message}`)) }
const nameOf = (ui: TetherUi, id: string): string => { const p = ui.panes.describe(id); return p ? titleOf(ui, p) : (ui.agents.get(id)?.name ?? beingName(ui, id) ?? id) }
/** Whether an owner may ask for a pane back at all (the setting is live). */
const asksOn = (ui: TetherUi): boolean => configOf(ui.settings.get(NUDGE_KEY), undefined).nudgeMs !== undefined

const giveBackPane = (ui: TetherUi, id: string): Promise<unknown> => ui.objects.set('pane', id, OBJECT_KEYS.hand, undefined)
/** "Pegar para mim": the hand she has gets the lock; a pane still with its owner is taken with it. */
function keepPane(ui: TetherUi, id: string): Promise<unknown> {
  const { author: _, being: __, ...h }: Hand = ui.objects.get<Hand>('pane', id, OBJECT_KEYS.hand) ?? { with: 'user', why: 'taken', by: 'gesture', since: new Date().toISOString() }
  return ui.objects.set('pane', id, OBJECT_KEYS.hand, { ...h, keep: true } satisfies Hand)
}

/** The menu of the "Com você" seal: give it back, keep it from being asked for (where it still can be), and since when it is hers. */
export function heldMenu(ui: TetherUi, paneId: string, held: HeldMark, now = Date.now()): ContextMenuRow[] {
  return [
    { id: 'for-agents.return', icon: 'arrow-u-up-left', label: WITH_YOU_TEXT.giveBack(nameOf(ui, held.owner)), run: () => logged(giveBackPane(ui, paneId)) },
    ...(held.keep || !asksOn(ui) ? [] : [{ id: 'for-agents.keep', icon: 'lock-simple', label: WITH_YOU_TEXT.keep, run: () => logged(keepPane(ui, paneId)) }]),
    { id: 'for-agents.held-since', icon: '', label: WITH_YOU_TEXT.since(sinceMin(held.since, now)), dynamic: true, disabled: true, run: () => {} },
  ]
}
const sinceMin = (iso: string, now: number): number => Math.floor((now - Date.parse(iso)) / 60_000)

export function withYou(ui: TetherUi): Disposable[] {
  let rows: HeldRow[] = []
  let asking = false
  const asks = new Map<string, Ask>()
  const held = new Set<string>()
  const lastSent = new Map<string, number>()
  /** The request on the app now, per pane, as a key: a pass writes only what differs. */
  const shown = new Map<string, string>()
  let queued = false
  let disposed = false

  const giveBack = (id: string): void => logged(giveBackPane(ui, id))
  const still = (id: string): void => { const a = asks.get(id); if (a) logged(ui.objects.set('pane', id, OBJECT_KEYS.ask, { ...a, answer: 'keep' } satisfies Ask)) }

  const requestOf = (r: HeldRow, ask: Ask): PaneRequest => ({
    id: 'ask', from: r.owner, text: askText(nameOf(ui, r.owner), ask), ...(ask.until !== undefined ? { deadline: Date.parse(ask.until) } : {}), actions: [
      { id: 'for-agents.give-back', label: WITH_YOU_TEXT.give, primary: true, run: () => giveBack(r.paneId) },
      { id: 'for-agents.still', label: WITH_YOU_TEXT.still, run: () => still(r.paneId) },
    ],
  })

  const paintRequests = (): void => {
    const want = new Set<string>()
    if (asksOn(ui)) {
      for (const r of rows) {
        const ask = asks.get(r.paneId)
        if (!ask || ask.answer) continue
        want.add(r.paneId)
        const request = requestOf(r, ask)
        const key = JSON.stringify([request.text, request.deadline])
        if (shown.get(r.paneId) === key) continue
        shown.set(r.paneId, key)
        ui.panes.setRequests(r.paneId, [request])
      }
    }
    for (const id of [...shown.keys()]) if (!want.has(id)) { shown.delete(id); ui.panes.setRequests(id, undefined) }
  }

  const apply = (): void => {
    if (disposed) return
    const deskOf = new Map<string, string>()
    for (const d of ui.desks.list()) for (const id of d.panes) deskOf.set(id, d.id)
    const frozen = new Set(ui.objects.entries<Frozen>('pane', OBJECT_KEYS.frozen).map(([id]) => id))
    asks.clear()
    for (const [id, v] of ui.objects.entries<unknown>('pane', OBJECT_KEYS.ask)) { const a = asAsk(v); if (a) asks.set(id, a) }
    const deskFacts = (id: string | undefined): DeskFacts | undefined => {
      if (id === undefined) return undefined
      const owner = ui.objects.get<Ownership>('desk', id, OBJECT_KEYS.owner)
      const hand = ui.objects.get<Hand>('desk', id, OBJECT_KEYS.hand)
      return { id, ...(owner ? { owner } : {}), ...(hand ? { hand } : {}) }
    }
    // Only the panes with a hand of their own can be held by her this way: the walk is over them, not over every pane.
    const panes = ui.objects.entries<Hand>('pane', OBJECT_KEYS.hand).map(([id, hand]) => {
      const owner = ui.objects.get<Ownership>('pane', id, OBJECT_KEYS.owner)
      const eff = effective({ id, ...(owner ? { owner } : {}), hand }, deskFacts(deskOf.get(id)), frozen)
      return { id, eff, hand, ask: asks.get(id) }
    })
    const r = heldRows(panes)
    const changed = r.rows.length !== rows.length || r.asking !== asking || r.rows.some((x, i) => JSON.stringify(x) !== JSON.stringify(rows[i]))
    rows = r.rows
    asking = r.asking
    held.clear()
    for (const x of rows) held.add(x.paneId)
    for (const id of [...lastSent.keys()]) if (!held.has(id)) lastSent.delete(id)
    paintRequests()
    if (changed) status.update()
  }

  const schedule = (): void => {
    if (queued || disposed) return
    queued = true
    queueMicrotask(() => { queued = false; try { apply() } catch (e) { console.error(`for-agents: com você: ${(e as Error).message}`) } })
  }

  // ---- the "Comigo" indicator ---------------------------------------------------------------------------------------------------

  const closePopover = (): void => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) }

  const rowStatus = (r: HeldRow): string => {
    if (asks.has(r.paneId)) return WITH_YOU_TEXT.asks(nameOf(ui, r.owner))
    if (r.keep) return WITH_YOU_TEXT.kept
    return WITH_YOU_TEXT.since(sinceMin(r.since, Date.now()))
  }

  const render = (pop: HTMLElement): void => {
    pop.replaceChildren()
    pop.classList.add('fa-with-you')
    pop.append(el('h5', 'fa-wy-head', WITH_YOU_TEXT.head(rows.length)))
    if (rows.length === 0) { pop.append(el('p', 'fa-wy-none', WITH_YOU_TEXT.none)); return }
    for (const r of rows) {
      const item = el('div', 'fa-wy-row')
      item.dataset.pane = r.paneId
      const mid = el('span', 'fa-wy-mid')
      const name = el('button', 'fa-wy-name', nameOf(ui, r.paneId))
      name.type = 'button'
      name.addEventListener('click', () => { closePopover(); ui.panes.reveal(r.paneId) })
      mid.append(name, el('span', asks.has(r.paneId) ? 'fa-wy-st ask' : 'fa-wy-st', `${nameOf(ui, r.owner)} · ${rowStatus(r)}`))
      const back = el('button', 'fa-wy-btn', WITH_YOU_TEXT.give)
      back.type = 'button'
      back.addEventListener('click', () => giveBack(r.paneId))
      item.append(mid, back)
      pop.append(item)
    }
    const foot = el('div', 'fa-wy-foot')
    const all = el('button', 'fa-wy-btn pri', WITH_YOU_TEXT.all(rows.length))
    all.type = 'button'
    all.addEventListener('click', () => { for (const r of rows) giveBack(r.paneId) })
    foot.append(all)
    pop.append(foot)
  }

  const status = ui.status.register({
    id: WITH_YOU_STATUS,
    title: () => WITH_YOU_TEXT.title(rows.length, asking),
    state: () => (asking ? 'warn' : rows.length > 0 ? 'normal' : 'idle'),
    badge: () => (rows.length > 0 ? rows.length : undefined),
    render,
  })

  // ---- the touches ----------------------------------------------------------------------------------------------------------------

  const used = ui.panes.onDidUse((paneId, kind) => {
    if (!held.has(paneId)) return
    const now = Date.now()
    const answers = kind === 'key' && asks.has(paneId)
    if (!answers && now - (lastSent.get(paneId) ?? 0) < TOUCH_EVERY_MS) return
    lastSent.set(paneId, now)
    ui.daemon.request('touch', { pane: paneId, kind }).catch(() => { /* the daemon away: the quiet period is its own business */ })
  })

  const activeTarget = (arg: unknown): string | undefined => {
    const o = arg as { kind?: unknown; id?: unknown } | undefined
    if (o && o.kind === 'pane' && typeof o.id === 'string') return o.id
    return ui.panes.activeId()
  }

  ui.test.expose('withYou', () => ({ rows, asking, asks: Object.fromEntries(asks), requests: Object.fromEntries(shown) }))
  schedule()
  return [
    status,
    used,
    ui.objects.onDidChange(schedule),
    ui.desks.onDidChange(schedule),
    ui.agents.onDidChange(schedule),
    ui.settings.onChange(NUDGE_KEY, schedule),
    ui.commands.registerCommand('for-agents.keep', (_s, arg, ctx) => {
      const id = activeTarget(arg)
      if (!id) return undefined
      return ctx ? askGesture(ui, 'keep', { kind: 'pane', id }, ctx) : keepPane(ui, id)
    }),
    ui.commands.registerCommand('for-agents.return-all', async (_s, _arg, ctx) => {
      await Promise.all(rows.map(r => (ctx ? askGesture(ui, 'return', { kind: 'pane', id: r.paneId }, ctx) : giveBackPane(ui, r.paneId))))
    }),
    toDisposable(() => {
      disposed = true
      for (const id of shown.keys()) ui.panes.setRequests(id, undefined)
      shown.clear()
    }),
  ]
}
