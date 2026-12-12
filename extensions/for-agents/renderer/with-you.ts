// The pane that stays with the person, in the app ("D ajustada"; the rules are with-you-rules.ts, the daemon side
// daemon/with-you.ts): the banner on each pane she holds ("Pegar para mim" / "Devolver", or the owner's request with
// "Devolver" / "Ainda preciso"), the "Comigo" indicator of the top bar (count, list, "Devolver todos") and the touches the
// daemon's quiet periods are made of.
//
// Cost: one pass per change of the data (coalesced in a microtask) that walks only the panes with a `hand` of their own; the
// touches cost a Set lookup per gesture and send at most one request per pane every TOUCH_EVERY_MS (a key over an open request
// goes at once: it answers it); the countdown is one interval, alive only while a request with a deadline is open.
import type { Disposable, PaneBanner, TetherUi } from '../../../app/renderer/ext-api.ts'
import { toDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { WITH_YOU_STATUS } from '../manifest.ts'
import { OBJECT_KEYS, effective, type DeskFacts, type Frozen, type Hand, type Ownership } from '../rules.ts'
import { titleOf } from './menus.ts'
import { NUDGE_KEY, asAsk, bannerText, configOf, heldRows, type Ask, type HeldRow } from '../with-you-rules.ts'

/** A touch of the same pane reaches the daemon at most this often (the nudge is seconds long; this only bounds the requests). */
export const TOUCH_EVERY_MS = 2000

export const WITH_YOU_TEXT = {
  keep: 'Pegar para mim',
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

export function withYou(ui: TetherUi): Disposable[] {
  let rows: HeldRow[] = []
  let asking = false
  const asks = new Map<string, Ask>()
  const held = new Set<string>()
  const lastSent = new Map<string, number>()
  /** The banner on the app now, per pane, as a key: a pass writes only what differs. */
  const shown = new Map<string, string>()
  let tick: ReturnType<typeof setInterval> | undefined
  let queued = false
  let disposed = false

  const on = (): boolean => configOf(ui.settings.get(NUDGE_KEY), undefined).nudgeMs !== undefined
  const nameOf = (id: string): string => { const p = ui.panes.describe(id); return p ? titleOf(ui, p) : (ui.agents.get(id)?.name ?? id) }
  const set = (id: string, key: string, value: unknown): void => { ui.objects.set('pane', id, key, value).catch((e: unknown) => console.error(`for-agents: com você: ${(e as Error).message}`)) }
  const handOf = (id: string): Hand | undefined => ui.objects.get<Hand>('pane', id, OBJECT_KEYS.hand)

  const giveBack = (id: string): void => set(id, OBJECT_KEYS.hand, undefined)
  /** "Pegar para mim": the hand she has gets the lock; a pane still with its owner is taken with it. */
  const keep = (id: string): void => {
    const h = handOf(id)
    set(id, OBJECT_KEYS.hand, (h ? { ...h, keep: true } : { with: 'user', why: 'taken', by: 'gesture', since: new Date().toISOString(), keep: true }) satisfies Hand)
  }
  const still = (id: string): void => { const a = asks.get(id); if (a) set(id, OBJECT_KEYS.ask, { ...a, answer: 'keep' } satisfies Ask) }

  const bannerOf = (r: HeldRow, now: number): PaneBanner => {
    const owner = nameOf(r.owner)
    const ask = asks.get(r.paneId)
    if (ask) {
      return { tone: 'ask', text: bannerText({ owner, ask, keep: r.keep, now }), actions: [
        { id: 'for-agents.give-back', label: WITH_YOU_TEXT.give, primary: true, run: () => giveBack(r.paneId) },
        { id: 'for-agents.still', label: WITH_YOU_TEXT.still, run: () => still(r.paneId) },
      ] }
    }
    const back = { id: 'for-agents.give-back', label: WITH_YOU_TEXT.giveBack(owner), run: () => giveBack(r.paneId) }
    return r.keep
      ? { text: bannerText({ owner, keep: true, now }), actions: [back] }
      : { text: bannerText({ owner, keep: false, now }), actions: [{ id: 'for-agents.keep', label: WITH_YOU_TEXT.keep, run: () => keep(r.paneId) }, back] }
  }

  const paintBanners = (): void => {
    const now = Date.now()
    const want = new Set<string>()
    if (on()) {
      for (const r of rows) {
        want.add(r.paneId)
        const b = bannerOf(r, now)
        const key = JSON.stringify([b.tone, b.text, b.actions?.map(a => a.label)])
        if (shown.get(r.paneId) === key) continue
        shown.set(r.paneId, key)
        ui.panes.setBanner(r.paneId, b)
      }
    }
    for (const id of [...shown.keys()]) if (!want.has(id)) { shown.delete(id); ui.panes.setBanner(id, undefined) }
    // The countdown runs only while a request with a deadline is on screen.
    const counting = on() && rows.some(r => asks.get(r.paneId)?.until !== undefined)
    if (counting && !tick) tick = setInterval(paintBanners, 1000)
    if (!counting && tick) { clearInterval(tick); tick = undefined }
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
    paintBanners()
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
    if (asks.has(r.paneId)) return WITH_YOU_TEXT.asks(nameOf(r.owner))
    if (r.keep) return WITH_YOU_TEXT.kept
    return WITH_YOU_TEXT.since(Math.floor((Date.now() - Date.parse(r.since)) / 60_000))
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
      const name = el('button', 'fa-wy-name', nameOf(r.paneId))
      name.type = 'button'
      name.addEventListener('click', () => { closePopover(); ui.panes.reveal(r.paneId) })
      mid.append(name, el('span', asks.has(r.paneId) ? 'fa-wy-st ask' : 'fa-wy-st', `${nameOf(r.owner)} · ${rowStatus(r)}`))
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

  ui.test.expose('withYou', () => ({ rows, asking, asks: Object.fromEntries(asks), banners: Object.fromEntries(shown) }))
  schedule()
  return [
    status,
    used,
    ui.objects.onDidChange(schedule),
    ui.desks.onDidChange(schedule),
    ui.agents.onDidChange(schedule),
    ui.settings.onChange(NUDGE_KEY, schedule),
    ui.commands.registerCommand('for-agents.keep', (_s, arg) => { const id = activeTarget(arg); if (id) keep(id) }),
    ui.commands.registerCommand('for-agents.return-all', () => { for (const r of rows) giveBack(r.paneId) }),
    toDisposable(() => {
      disposed = true
      if (tick) clearInterval(tick)
      for (const id of shown.keys()) ui.panes.setBanner(id, undefined)
      shown.clear()
    }),
  ]
}
