// The desks and the conversations on the phone: the funnel in the place of the long lists, inside the one drawer of the narrow
// window (phone-drawer.ts). "Agora", the blocks with their counts and the search by name; what each one holds is
// phone-funnel-rules.ts, the look is phone-funnel.css. While closed it does nothing: no listener, no timer, nothing kept but the
// cuts and the pinned blocks. While open it reads the house again at most once a frame, and touches the page only when what it
// shows changed.
import { icon, type IconName } from './icons.ts'
import { isNarrow } from './narrow.ts'
import { phoneDrawer } from './phone-drawer.ts'
import {
  type AgentFacts, type ChannelFacts, chatFacets, chatItems, type ChatItem, type Cuts, type DeskFacts, DESK_FACETS, deskItems, ASLEEP, moveTargets, MOVE_FACETS, STATE, STEP,
  type FunnelBlocks, type FunnelFacet, type FunnelItem, type FunnelLabel, type FunnelView, funnelView, pinId, togglePin, withCut, withoutCut,
} from './phone-funnel-rules.ts'

export type { AgentFacts, ChannelFacts, DeskFacts, FunnelLabel } from './phone-funnel-rules.ts'

/** The keys the drawer says while one of the two is open (phoneDrawer.key). */
export const DESKS_KEY = 'desks'
export const CHATS_KEY = 'chats'
/** Not DESKS_KEY: "Mesas" in the bar is not what is open while a desk is being picked. */
const PICK_DESK_KEY = 'pick-desk'

export interface FunnelDesk extends DeskFacts {
  /** CSS value. main.ts: `deskTokensOf(d, special).fill`. */
  color?: string
  /** In the dot's place. main.ts: `systemIcons.get(d.id)` for a system desk, 'lightning' for a drawer. */
  icon?: IconName
}

/**
 * What the funnel reads and does, answered by main.ts out of what the renderer holds, in the app and away from the PC (afar).
 * Everything is read again at each drawing: nothing here needs a cache.
 */
export interface FunnelHost {
  /**
   * Every desk, in the row's order: `desks.commonDesks`, `desks.agentDesks`, `desks.systemDesks` that `offers(d.id)`, and the
   * `desks.drawerDesks` on screen or with something in them (the rule narrow.ts's list had).
   * - `active`: `d.id === desks.activeDeskId`; `asleep`: `d.asleep === true` (afar: the map's `asleep`)
   * - `kind`: `desks.isDrawer(d.id)` 'drawer'; `d.id === 'browser.desk'` 'browser'; another `desks.isSystem(d.id)`: absent;
   *   `d.agent` 'agent' (afar: the map's `agent`); else 'mine'
   * - `attention`: `done + waiting` of `markAttention(deskMarkOf(d.id))`; `busy`: that mark is 'busy', or is an object with `busy`
   */
  desks(): FunnelDesk[]
  /** The desks this device was in, most recent first: `paneVisits.list()`, each pane's `desks.deskOf(id) ?? framePadOf(id)?.deskId`, once each. */
  visitedDesks(): readonly string[]
  /** As narrow.ts's host does. */
  goToDesk(id: string): void
  /** `showDeskMenu(id, x, y)`, for a desk of the row; a long press asks for it. */
  deskMenu?(id: string, x: number, y: number): void
  /** `createBlankDesk('after', …)`; absent where `offers('desk.new')` is false. */
  createDesk?(): void

  /**
   * The agents: `agentPanes()`. For each `p`, with `s = slots.get(p.slotId)`:
   * - `id`: `p.slotId`; `name`: `p.name`
   * - `attention`: `paneAttention(p.paneId)`; `busy`: `s?.turn === 'busy'`; `exited`: `!p.alive`
   * - `asleep`: `asleepPanes.has(p.paneId)`; `deskAsleep`: the desk `p.deskId` is asleep; `suspended`: `isSuspendedPane(p.paneId)`
   * - `labels`: `labelIdsOf(s, undefined)` (the slot's; afar it carries them too)
   * - `at`: `lastActivityOf(s)` (src/daemon/sessions-vocab.ts; afar without the person's typing and the creation, which stay home)
   * The person's star is a channel's: an agent has none.
   */
  agents(): AgentFacts[]
  /** How many of them wait for her (`paneAttention(id) === 'waiting'`), counted over `slots` with no list built: the bar asks at each drawing. */
  agentsWaiting(): number
  /** From afar, how many wait as the house said before the lists came: each half until its own list is here, then absent. */
  ahead?(): { agents?: number; rooms?: number }
  /**
   * The open channels: `channelEmbeds.list()` (extensions/channels/renderer/embed.ts) with no `closed`. For each `c`, with
   * `m = channelEmbeds.marksOf(c.id)`:
   * - `name`: `channelLabel(c)`; `paneId`: `channelPaneId(c.id)`; `starred`: `c.starred === true`
   * - `unread`: `m.unread`; `calls`: `m.toMe + m.asks + m.owed`; `call`: `m.first?.text`
   * - `at`: `Date.parse(c.lastAt ?? '') || undefined`; from a tetherd that does not say it, the channel has no time and never sleeps
   * - `labels`: those of its pane, when it is open, and of the agents in it:
   *   `[...new Set([...labelIdsOf(undefined, findPanel(channelPaneId(c.id))?.params), ...(c.memberIds ?? []).flatMap(id => slots.get(id)?.labels ?? [])])]`
   */
  channels(): ChannelFacts[]
  /**
   * The labels there are: `allLabels()`, with `color: \`var(--x-${l.color})\``. Afar the catalog comes in the map of the desks
   * (`bindLabels`' `catalog`: `(afar.map as { labels?: unknown } | undefined)?.labels`); from a house that does not send it, it is empty and
   * "Assunto" is not shown.
   */
  labels(): readonly FunnelLabel[]
  /** The agent's face: `identityMark(menuRowIdentity(s, emblemOfPanel(id)))`. */
  agentMark(id: string): Node | undefined
  /** To its pane, without waking who sleeps: `revealPane(id, false)`; an agent with no pane (`deskHolding(id)` is none): `peek(id)`. */
  openAgent(id: string): void
  /** `openChannelLink(id)`. */
  openChannel(id: string): void
  /** The panes this device was in, most recent first: `paneVisits.list()`. */
  visited(): readonly string[]
  /** Opens "Parar agentes" (phone-stop.ts): the last row of "Conversas". */
  stopAgents?(): void

  /**
   * Tells while it lives that any of the above may have changed; as often as it likes. main.ts: the end of `renderStrip()` (every
   * state of a slot, seal and change of a desk passes there) and `channelEmbeds.onDidChange(fn)`.
   */
  watch(fn: () => void): { dispose(): void }
}

/** How many desks ask for the person: the number of "Mesas" in the bar. */
export function deskWaiting(host: FunnelHost): number {
  return host.desks().reduce((n, d) => n + (d.attention > 0 ? 1 : 0), 0)
}

/** How many conversations wait for the person: the number of "Conversas" in the bar. */
export function chatWaiting(host: FunnelHost): number {
  const ahead = host.ahead?.()
  return (ahead?.agents ?? host.agentsWaiting()) + (ahead?.rooms ?? host.channels().reduce((n, c) => n + (c.calls > 0 ? 1 : 0), 0))
}

// ---------- the pinned blocks, of this device ----------

type Which = 'desks' | 'chats'
const PINS_KEY = 'tether.phone.funnel.pins'

function loadPins(): Record<Which, string[]> {
  let raw: unknown
  try { raw = JSON.parse(localStorage.getItem(PINS_KEY) ?? 'null') } catch { /* storage unavailable or broken: none */ }
  const of = (which: Which): string[] => {
    const v = (raw as Partial<Record<Which, unknown>> | null | undefined)?.[which]
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  }
  return { desks: of('desks'), chats: of('chats') }
}

function savePins(which: Which, pins: string[]): void {
  try { localStorage.setItem(PINS_KEY, JSON.stringify({ ...loadPins(), [which]: pins })) } catch { /* kept while it is open */ }
}

// ---------- the screen ----------

/** The cuts of each one, kept while the window lives: it opens again where the person left it. */
const kept: Record<Which, Cuts> = { desks: {}, chats: {} }
/** The click comes after the finger leaves: until then a drawing would take the button from under it. */
const RELEASE_MS = 80

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
/** `key`: who it is across drawings, for the keyboard's focus. */
export const button = (className: string, key: string, run: () => void, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = el('button', className, ...children)
  b.type = 'button'
  b.dataset.key = key
  b.addEventListener('click', run)
  return b
}
const dot = (color: string | undefined): HTMLElement => { const d = el('i', 'fun-dot'); if (color) d.style.setProperty('--c', color); return d }

/**
 * Keeps a view of the drawer up to date: what `watch` tells is drawn in the next frame, however many times it is told, and never
 * under a finger. `free`: the button under the finger is gone, and its release may never be told.
 */
export function liveView(body: HTMLElement, watch: FunnelHost['watch'], draw: () => void): { free(): void; dispose(): void } {
  let stale = false
  let frame = 0
  let pressed = false
  let release = 0
  const life = new AbortController()
  const later = (): void => {
    stale = true
    if (frame || pressed) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (!stale || pressed) return
      stale = false
      draw()
    })
  }
  body.addEventListener('pointerdown', () => { clearTimeout(release); pressed = true })
  for (const type of ['pointerup', 'pointercancel'] as const) {
    window.addEventListener(type, () => {
      if (!pressed) return
      clearTimeout(release)
      release = window.setTimeout(() => { pressed = false; if (stale) later() }, RELEASE_MS)
    }, { capture: true, signal: life.signal })
  }
  const watching = watch(later)
  return {
    free: () => { pressed = false },
    dispose: () => {
      watching.dispose()
      life.abort()
      cancelAnimationFrame(frame)
      clearTimeout(release)
      // A frame asked for after this would draw what nobody sees.
      pressed = true
    },
  }
}

/** Puts `rows` in the body, with the keyboard's focus kept on who had it. */
export function redraw(body: HTMLElement, rows: readonly HTMLElement[]): void {
  const at = document.activeElement
  const focused = at instanceof HTMLElement && body.contains(at) ? at.dataset.key : undefined
  body.replaceChildren(...rows)
  if (focused !== undefined) [...body.querySelectorAll<HTMLElement>('[data-key]')].find(e => e.dataset.key === focused)?.focus({ preventScroll: true })
}

interface Funnel<T extends FunnelItem> {
  which: Which
  key: string
  title: string
  /** The title goes without the number of items. */
  uncounted?: boolean
  /** Its cuts start empty and die with it: the kept ones of `which` are neither read nor written. */
  ownCuts?: boolean
  placeholder: string
  /** The words of the link to who sleeps in a cut. */
  asleep: string
  read(): { items: T[]; facets: readonly FunnelFacet[] }
  lead(item: T): Node
  /** The name's own mark (a star). */
  starred?(item: T): boolean
  /** After the drawer closed. */
  go?(item: T): void
  /** In the place of closing and `go`: the tap acts and the drawer stays. */
  tap?(item: T): void
  /** Fixed over the list, and all there is when there are no items. `state` says everything `rows` shows: it is drawn again when that changes. */
  head?(items: readonly T[]): { state: string; rows(): HTMLElement[] }
  /** Over the search field. */
  foot?: HTMLElement
  /** The drawer closed, whatever the way: with the item tapped, or none. Before `go`. */
  closed?(item: T | undefined): void
  menu?(item: T, x: number, y: number): void
  /** The last row of the first screen. */
  add?: { label: string; icon?: IconName; run(): void }
}

function openFunnel<T extends FunnelItem>(f: Funnel<T>, host: FunnelHost): void {
  if (!isNarrow()) return
  const body = el('div', 'fun')
  const field = el('input', 'fun-field')
  field.type = 'search'
  field.placeholder = f.placeholder
  field.setAttribute('aria-label', 'Buscar pelo nome')
  field.autocomplete = 'off'
  field.spellcheck = false
  field.enterKeyHint = 'search'

  let { items, facets } = f.read()
  let pins = loadPins()[f.which]
  let cuts: Cuts = f.ownCuts ? {} : kept[f.which]
  let chosen: T | undefined
  let limit = STEP
  let drawn = ''

  const draw = (): void => {
    const view = funnelView(items, facets, { cuts, query: field.value, pins, limit })
    const head = f.head?.(items)
    const now = JSON.stringify(view) + (head?.state ?? '')
    if (now === drawn) return
    drawn = now
    const list = head && items.length === 0 ? [] : rowsOf(view)
    redraw(body, head ? [el('div', 'fun-top', ...head.rows()), ...list] : list)
  }
  /** The person's own gesture: from the top, at once. */
  const cut = (next: Cuts): void => {
    cuts = next
    if (!f.ownCuts) kept[f.which] = next
    limit = STEP
    field.value = ''
    draw()
    if (body.parentElement) body.parentElement.scrollTop = 0
  }

  const heading = (text: string, strong = false): HTMLElement => el('p', `fun-head${strong ? ' strong' : ''}`, text)
  const row = (x: T): HTMLElement => {
    const text = el('span', 'fun-text', el('span', 'fun-name', x.name), ...(x.sub ? [el('span', 'fun-sub', x.sub)] : []))
    if (f.starred?.(x)) text.firstElementChild!.prepend(icon('star-fill'))
    const b = button('fun-row', `row:${x.id}`, () => { if (f.tap) { f.tap(x); return } chosen = x; phoneDrawer.close(); f.go?.(x) }, el('span', 'fun-lead', f.lead(x)), text)
    if (x.count > 0) b.append(el('span', x.waiting ? 'cnt' : 'fun-new', x.count > 99 ? '99+' : String(x.count)))
    if (f.menu) b.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); f.menu!(x, ev.clientX, ev.clientY) })
    return b
  }
  const group = (g: FunnelBlocks): HTMLElement[] => [heading(g.title), el('div', 'fun-blocks', ...g.blocks.map(b => {
    const id = pinId(b.facet, b.id)
    // Not `disabled`: an empty block keeps its place and can still be pinned.
    const e = button(`fun-block${b.hot ? ' hot' : ''}${b.pinned ? ' pinned' : ''}`, `block:${id}`, () => { if (b.count > 0) cut(withCut(cuts, b.facet, b.id)) },
      el('b', '', String(b.count)), el('span', '', ...(b.color ? [dot(b.color)] : []), b.label))
    if (b.count === 0) e.setAttribute('aria-disabled', 'true')
    e.setAttribute('aria-label', `${b.label}: ${b.count}${b.pinned ? ', fixado' : ''}`)
    // narrow.ts turns a long press into this where the browser does not, and swallows the click that follows.
    e.addEventListener('contextmenu', ev => {
      ev.preventDefault()
      ev.stopPropagation()
      pins = togglePin(pins, id)
      savePins(f.which, pins)
      draw()
      live.free()
    })
    return e
  }))]

  const rowsOf = (v: FunnelView<T>): HTMLElement[] => {
    if (v.kind === 'search') {
      return [
        ...v.rows.map(row),
        ...(v.more > 0 ? [heading(`Mais ${v.more}. Escreva mais um pouco.`)] : v.rows.length === 0 ? [heading('Nada com esse nome.')] : []),
      ]
    }
    if (v.kind === 'front') {
      return [
        heading('Agora'), ...(v.rows.length > 0 ? v.rows.map(row) : [el('p', 'fun-none', 'Nada por aqui agora.')]),
        ...v.groups.flatMap(group),
        ...(f.add ? [button('fun-row fun-add', 'add', () => { phoneDrawer.close(); f.add!.run() }, el('span', 'fun-lead', icon(f.add.icon ?? 'plus')), el('span', 'fun-text', f.add.label))] : []),
      ]
    }
    const few = v.rows.length === v.total
    const chips = v.chips.map(c => {
      const b = button('fun-chip', `chip:${c.facet}`, () => { cut(withoutCut(cuts, c.facet)) }, el('span', '', c.label), '✕')
      b.setAttribute('aria-label', `Tirar ${c.label}`)
      return b
    })
    return [
      el('div', 'fun-chips', ...chips, button('fun-clear', 'clear', () => { cut({}) }, 'Limpar')),
      heading(few ? `${v.total} ${v.total === 1 ? 'item' : 'itens'}` : `Os ${v.rows.length} mais recentes de ${v.total}`),
      ...v.rows.map(row),
      ...(v.groups.length > 0 ? [heading(`Ainda são ${v.total}. Corte de novo:`, true), ...v.groups.flatMap(group)] : []),
      ...(v.more ? [button('fun-link', 'more', () => { limit += STEP; draw() }, `Mostrar mais ${Math.min(STEP, v.total - v.rows.length)}`)] : []),
      ...(v.asleep > 0 ? [button('fun-link', 'asleep', () => { cut(withCut(cuts, STATE, ASLEEP)) }, `${f.asleep} neste recorte: ${v.asleep}`)] : []),
    ]
  }

  field.addEventListener('input', () => { draw(); if (body.parentElement) body.parentElement.scrollTop = 0 })
  // The house changed: read again only when it is drawn.
  const live = liveView(body, fn => host.watch(fn), () => { ;({ items, facets } = f.read()); draw() })
  draw()
  phoneDrawer.open(f.key, {
    title: f.uncounted ? f.title : `${f.title} · ${items.length}`, body, foot: f.foot ? el('div', '', f.foot, field) : field, tall: true,
    onClose: () => {
      live.dispose()
      f.closed?.(chosen)
    },
  })
}

const deskLead = (d: FunnelDesk | undefined): Node => (d?.icon ? icon(d.icon) : dot(d?.color))

/** "Mesas". Opening it again is up to the bar (`phoneDrawer.key === DESKS_KEY`). */
export function openDesksFunnel(host: FunnelHost): void {
  let looks = new Map<string, FunnelDesk>()
  openFunnel<FunnelItem>({
    which: 'desks', key: DESKS_KEY, title: 'Mesas', placeholder: 'Buscar mesa pelo nome', asleep: 'Hibernadas',
    read: () => {
      const desks = host.desks()
      looks = new Map(desks.map(d => [d.id, d]))
      return { items: deskItems(desks, host.visitedDesks()), facets: DESK_FACETS }
    },
    lead: x => deskLead(looks.get(x.id)),
    go: x => { host.goToDesk(x.id) },
    ...(host.deskMenu ? { menu: (x: FunnelItem, px: number, py: number) => { const kind = looks.get(x.id)?.kind; if (kind === 'mine' || kind === 'agent') host.deskMenu!(x.id, px, py) } } : {}),
    ...(host.createDesk ? { add: { label: 'Nova mesa', run: () => { host.createDesk!() } } } : {}),
  }, host)
}

/**
 * Picks a desk to move something to, out of the desks of the row but `from`: the id of the one tapped, or undefined when the
 * drawer closes any other way (or the window is not narrow). It shares the pinned blocks of "Mesas", not its cuts.
 */
export function pickDeskInFunnel(host: FunnelHost, o: { title: string; from: string }): Promise<string | undefined> {
  if (!isNarrow()) return Promise.resolve(undefined)
  return new Promise(resolve => {
    let looks = new Map<string, FunnelDesk>()
    openFunnel<FunnelItem>({
      which: 'desks', key: PICK_DESK_KEY, title: o.title, uncounted: true, ownCuts: true, placeholder: 'Buscar mesa pelo nome', asleep: 'Hibernadas',
      read: () => {
        const desks = moveTargets(host.desks(), o.from)
        looks = new Map(desks.map(d => [d.id, d]))
        return { items: deskItems(desks, host.visitedDesks()), facets: MOVE_FACETS }
      },
      lead: x => deskLead(looks.get(x.id)),
      closed: x => { resolve(x?.id) },
    }, host)
  })
}

/** "Conversas": the channels and the agents together. */
export function openChatsFunnel(host: FunnelHost): void {
  openFunnel<ChatItem>({
    which: 'chats', key: CHATS_KEY, title: 'Conversas', placeholder: 'Buscar conversa pelo nome', asleep: 'Dormindo',
    read: () => {
      const labels = host.labels()
      return { items: chatItems(host.agents(), host.channels(), labels, host.visited(), Date.now()), facets: chatFacets(labels) }
    },
    lead: x => (x.kind === 'channel' ? icon('chats-circle') : host.agentMark(x.ref) ?? dot(undefined)),
    starred: x => x.starred === true,
    go: x => { if (x.kind === 'channel') host.openChannel(x.ref); else host.openAgent(x.ref) },
    ...(host.stopAgents ? { add: { label: 'Parar agentes…', icon: 'stop-circle' as const, run: () => { host.stopAgents!() } } } : {}),
  }, host)
}

/** "Parar agentes": the funnel over the agents at work; a tap acts and the drawer stays (phone-stop.ts). */
export function openStopFunnel(host: FunnelHost, o: Pick<Funnel<ChatItem>, 'key' | 'read' | 'tap' | 'head' | 'foot' | 'closed'>): void {
  openFunnel<ChatItem>({
    // The labels pinned in "Conversas" come first here too.
    which: 'chats', ownCuts: true, uncounted: true, title: 'Parar agentes', placeholder: 'Buscar agente pelo nome', asleep: 'Dormindo',
    lead: x => host.agentMark(x.ref) ?? dot(undefined), ...o,
  }, host)
}
