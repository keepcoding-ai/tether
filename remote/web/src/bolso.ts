// The pocket app's shell (tether de bolso, M5 5a): what the house opens on once the session is unlocked. A list of
// conversations, as a messaging app has it, and the items beside it:
//   "Conversas"  the Diretos of the agents that run now and the rooms (channels, broadcasts), from `chats.list`, live by
//                the thin notice `chats.changed` (chats.ts);
//   "Itens"      what the house declares as an item, read from `chats.catalog`: a row appears only when the catalog brings
//                it (bolso-rules.ts itemRowsOf). The issues, the boards and the efforts (5b1), the notes, the previews
//                and the processes (5b2) open their own list in this same column (items-lists.ts), and one of them opens
//                at the right (items-view.ts, notes-view.ts, procs-view.ts); any other row opens the
//                generic screen (its name, and that it opens on the PC).
// On a phone (under 768 px) one thing takes the screen at a time: the list, then the conversation, with a way back (the
// system's back gesture included). From the tablet on, the list stays at the left and what is open at the right.
//
// A Direto opens the channel's own view over the conversation (the same chat as the PC's), fed by the portal's lines (direct-afar.ts), and exists only while on
// screen. A room opens the channel's view the web already has (extensions/channels/renderer, host.ts, talk-view.ts,
// channel-afar.ts), unchanged; its house (the marks, the pages) starts with the first room opened in a session. The
// Regency's tree is never read. Nothing of the house is kept on the device.
//
// Cost: the list is painted once per frame at most, row by row (a row is rebuilt only when what it says changed), and
// not at all while the conversation covers it on the phone (it is marked stale and painted when it shows again). Nothing
// ticks at rest.
import { engineSeal, identityOf } from '../../../app/renderer/agent-identity.ts'
import { icon, ICON_NAMES, type IconName } from '../../../app/renderer/icons.ts'
import { setSelectMenu } from '../../../app/renderer/select-button.ts'
import { createChannelViews } from '../../../extensions/channels/renderer/channel-pane.ts'
import type { AgentRef } from '../../../extensions/regency/model.ts'
import {
  conversationRows, itemRowsOf, layoutOf, openKey, openNow, retryWords, TEXT, whenOf,
  type Chats, type ConvRow, type ItemRow, type Layout, type Open,
} from './bolso-rules.ts'
import { ChannelAfar } from './channel-afar.ts'
import { channelAfarOf } from './channel-afar-rules.ts'
import { createChats, type ChatsSession, type ChatsStore } from './chats.ts'
import { createItemLists, type ItemLists } from './items-lists.ts'
import {
  effortSub, isThingKind, ISSUE_FILTERS, issueSub, itemChangedOf, ITEMS_TEXT, kindOfRow, kindOfThing, ROW_OF_KIND,
  type IssueFilter, type ItemKind, type ThingKind,
} from './items-rules.ts'
import { mountThing, type ItemsSession, type ThingScreen } from './items-view.ts'
import { NOTES_TEXT, noteSub, rowsOfList } from './notes-rules.ts'
import { mountNote, mountPreview } from './notes-view.ts'
import { PROCS_TEXT, procSub } from './procs-rules.ts'
import { mountProc } from './procs-view.ts'
import { mountDirect, remotePairPlace, type DirectAfar, type DirectSession } from './direct-afar.ts'
import { createPairMount, type PairMount } from '../../../extensions/channels/renderer/pair-mount.ts'
import { closeUserCard } from '../../../extensions/channels/renderer/user-card.ts'
import { brandMark } from './brand-mark.ts'
import { remoteFiles } from './files.ts'
import { EVT } from '../../../src/remote/index.ts'
import { bindHouseHues, RemoteHouse, remoteChannelHost, type RemoteSource } from './host.ts'
import type { Manager } from './manage.ts'
import { createMenu } from './menu.ts'
import type { DevicePush } from './push.ts'
import { SIGN_OUT_TEXT } from './sign-out.ts'
import type { Talker } from './talk.ts'
import { deviceOfPage, readOnlyWhy } from './guard-rules.ts'
import { mountTalkView } from './talk-view.ts'
import { el, registerEngines } from './ui-lite.ts'

export interface OfflineState {
  /** When the house last answered (epoch ms, this device's clock); absent when it never did in this visit. */
  lastContactMs?: number
  /** Seconds until the next try; absent or 0 while one is in course. */
  retryInS?: number
}

/** What the shell reads a session through: its requests, and the channels' source over it (source.ts, the tree off). */
export interface BolsoSession {
  live: ChatsSession & DirectSession & ItemsSession
  source: RemoteSource
}

export interface BolsoOptions {
  /** The house's name, as the pairing kept it. */
  houseName: string
  /** "Tentar agora". */
  onRetry(): void
  /** "Sair deste aparelho", in the menu of the house; runs once the person confirmed. */
  onSignOut?(): void
  /** The app's whole screen (afar.html), in the menu of the house; only where the build has it. */
  onWhole?(): void
  /** A reading answered "trancado": the session asks for presence. */
  onLocked(): void
  /** The house answered: it was seen alive now. */
  onContact?(): void
  now?: () => number
  /** The device may converse (a presence credential is registered): the rooms' gestures go through it. Absent: reading only. */
  talk?: Talker
  /** "Trancar" (only a device that can unlock again gets the gesture). */
  onLock?(): void
  /** "Avisos neste aparelho", beside "Trancar". */
  push?: DevicePush
  /** The acts on a room from afar (calling, muting, closing), by the device's scopes. */
  manage?: Manager
}

export interface Bolso {
  readonly element: HTMLElement
  /** The session is up: the house is read through it (each session gives its own). */
  online(session: BolsoSession): void
  /** The link fell: the notice takes the screen and what was read of the house is let go. */
  offline(state: OfflineState): void
  /** The countdown of the notice moved. */
  retryIn(seconds: number | undefined): void
  /** An event of the session. True when it was the shell's (the list's, the open Direto's). */
  heard(evt: number, body: Record<string, unknown>): boolean
  /** What a capture or a test reads of the screen: text and flags, never elements. */
  snapshot(): {
    link: 'live' | 'offline' | 'loading'; layout: Layout; tab: 'chats' | 'items'; pane: 'list' | 'detail'; open: string | undefined
    /** The items' list shown in "Itens" (issues, boards, efforts), and how many times each list was read. */
    itemKind: ItemKind | undefined; itemReads: ReturnType<ItemLists['reads']>
    thing?: ReturnType<ThingScreen['probe']>
    /** How many times the list was read in this session, and how many rows were built since the shell was mounted. */
    listReads: number; rowsBuilt: number
    direct?: ReturnType<DirectAfar['probe']>
  }
  dispose(): void
}

/** The visual viewport this much shorter than the window: the virtual keyboard is up. */
const KEYBOARD_PX = 120
const TOAST_MS = 5_000

function glyph(name: IconName): SVGSVGElement {
  const g = icon(name)
  g.setAttribute('aria-hidden', 'true')
  return g
}
const glyphOf = (name: string, fallback: IconName): SVGSVGElement => glyph((ICON_NAMES as readonly string[]).includes(name) ? name as IconName : fallback)

/** What is up while a session is: the two readings, and the rooms' kit once a room was opened. */
interface Up {
  session: BolsoSession
  chats: ChatsStore
  /** The issues', boards' and efforts' lists of "Itens". */
  lists: ItemLists
  kit: RoomKit | undefined
  /** The Diretos' views (the channel's own over a conversation of two), made when the first Direto opens. */
  pairs: PairMount | undefined
  /** The Diretos as agents (the channel's view names and draws who speaks by them): the same array while the list is. */
  agents(): AgentRef[]
  dispose(): void
}

/** The channel's view over the session: the house's marks and pages, the files, the acts from afar. */
interface RoomKit {
  house: RemoteHouse
  views: ReturnType<typeof createChannelViews>
  dispose(): void
}

/** What is open at the right (or over the list, on the phone). */
interface Detail {
  open: Open; dispose(): void; direct?: DirectAfar; wrap?: HTMLElement; thing?: ThingScreen
  /** What was open before it (a board, when its card opened the issue): the way back returns there. */
  from?: Open
}

/** A row of the list as drawn: its element and what it said when it was built. */
interface Drawn { element: HTMLElement; said: string }

export function mountBolso(root: HTMLElement, o: BolsoOptions): Bolso {
  registerEngines()
  const now = o.now ?? Date.now
  const shell = el('div', 'bl')
  let layout: Layout = layoutOf(window.innerWidth)
  let link: 'loading' | 'live' | 'offline' = 'loading'
  let tab: 'chats' | 'items' = 'chats'
  /** The items' list "Itens" shows (an issue's, a board's, an effort's), or the rows of the catalog. */
  let itemKind: ItemKind | undefined
  let up: Up | undefined
  let detail: Detail | undefined
  let offlineState: OfflineState = {}
  let frame = 0
  let disposed = false
  /** The list changed while the conversation covered it (the phone): painted when it shows again. */
  let listStale = false
  let rowsBuilt = 0
  /** This page pushed a history entry for what is open (the phone's back gesture closes it). */
  let pushed = false
  const tier = (): 'mobile' | 'tablet' => (layout === 'phone' ? 'mobile' : 'tablet')

  const menu = createMenu({ sheet: () => layout === 'phone', tier })
  // The same menu is the list of the shared screens' selects ("para …").
  setSelectMenu((x, y, rows, _opener, onClose) => ({ element: menu.open(x, y, rows, onClose), close: menu.close }))

  // ---- the strip of the house -------------------------------------------------------------------------------------

  const top = el('header', 'bl-top')
  const brand = el(o.onSignOut ? 'button' : 'span', 'bl-brand')
  brand.append(brandMark())
  if (brand instanceof HTMLButtonElement) {
    brand.type = 'button'
    brand.title = SIGN_OUT_TEXT.menu
    brand.setAttribute('aria-label', SIGN_OUT_TEXT.menu)
    brand.setAttribute('aria-haspopup', 'menu')
    const at = (): { x: number; y: number } => { const r = brand.getBoundingClientRect(); return { x: r.left, y: r.bottom + 6 } }
    brand.addEventListener('click', () => {
      const p = at()
      menu.open(p.x, p.y, [
        { heading: o.houseName ? `Pareado com ${o.houseName}` : SIGN_OUT_TEXT.menu },
        ...(o.onWhole ? [{ icon: 'monitor' as const, label: 'Abrir as mesas do computador', run: () => o.onWhole?.() }] : []),
        { icon: 'sign-out', label: SIGN_OUT_TEXT.action, danger: true, run: () => {
          // A second step: leaving is not undone here (a new pairing is), so the menu asks once more.
          const q = at()
          menu.open(q.x, q.y, [
            { heading: SIGN_OUT_TEXT.lead(o.houseName) },
            { icon: 'sign-out', label: SIGN_OUT_TEXT.confirm, danger: true, run: () => o.onSignOut?.() },
            { icon: 'x', label: SIGN_OUT_TEXT.cancel, run: () => undefined },
          ])
        } },
      ])
    })
  }
  const houseName = el('b', 'bl-house-n', o.houseName || 'Tether')
  const dot = el('i', 'bl-dot')
  const where = el('span', 'bl-where-t')
  const whereBox = el('span', 'bl-where')
  whereBox.setAttribute('role', 'status')
  whereBox.append(dot, where)
  const house = el('div', 'bl-house')
  house.append(houseName, whereBox)
  top.append(brand, house, el('span', 'bl-sp'))

  let paintPush: (() => void) | undefined
  if (o.push) {
    const push = o.push
    const pushBtn = el('button', 'bl-ib bl-push')
    pushBtn.type = 'button'
    pushBtn.append(glyph('bell'))
    const paint = (): void => {
      const m = push.model(false)
      pushBtn.dataset.state = m.phase
      pushBtn.title = `${m.title}: ${m.state}`
      pushBtn.setAttribute('aria-label', `${m.title}: ${m.state}`)
      pushBtn.querySelector('svg')?.replaceWith(glyph(m.phase === 'on' ? 'bell' : 'bell-slash'))
    }
    pushBtn.addEventListener('click', () => {
      const m = push.model(false)
      const r = pushBtn.getBoundingClientRect()
      menu.open(r.left, r.bottom + 6, [
        { heading: m.title }, { heading: m.lead }, { heading: m.state },
        ...(m.action ? [{ icon: m.action.turn === 'on' ? 'bell' : 'bell-slash', label: m.action.label, run: () => void push.turn(m.action!.turn) }] : []),
      ])
    })
    push.onChange = paint
    paintPush = paint
    top.append(pushBtn)
  }
  const lockBtn = o.onLock ? el('button', 'bl-ib bl-lock') : undefined
  if (lockBtn) {
    lockBtn.type = 'button'
    lockBtn.title = TEXT.lockTip
    lockBtn.setAttribute('aria-label', TEXT.lock)
    lockBtn.append(glyph('lock'))
    lockBtn.addEventListener('click', () => o.onLock?.())
    top.append(lockBtn)
  }

  // ---- the list (the left column; the phone's first screen) ---------------------------------------------------------

  const side = el('aside', 'bl-side')
  const tabs = el('nav', 'bl-tabs')
  tabs.setAttribute('role', 'tablist')
  const tabBtn = (id: 'chats' | 'items', label: string): HTMLButtonElement => {
    const b = el('button', 'bl-tab', label)
    b.type = 'button'
    b.dataset.tab = id
    b.setAttribute('role', 'tab')
    b.addEventListener('click', () => { if (tab !== id) { tab = id; paintTabs(); paintList() } })
    return b
  }
  const chatsTab = tabBtn('chats', TEXT.conversations)
  const itemsTab = tabBtn('items', TEXT.items)
  // The counter of who calls the person, on the tab of the conversations.
  const callsBadge = el('span', 'bl-cnt')
  callsBadge.hidden = true
  chatsTab.append(callsBadge)
  tabs.append(chatsTab, itemsTab)
  const list = el('div', 'bl-list')
  list.setAttribute('role', 'tabpanel')
  side.append(tabs, list)

  // ---- what is open (the right column; the phone's second screen) -----------------------------------------------------

  const main = el('main', 'bl-main')
  const empty = el('p', 'bl-pick', TEXT.pick)
  const dhead = el('header', 'bl-dh')
  const back = el('button', 'bl-ib bl-back')
  back.type = 'button'
  back.title = TEXT.back
  back.setAttribute('aria-label', TEXT.back)
  back.append(glyph('arrow-left'))
  const dmark = el('span', 'bl-dmark')
  const dtitle = el('b', 'bl-dt')
  const dsub = el('span', 'bl-ds')
  const dnames = el('div', 'bl-dn')
  dnames.append(dtitle, dsub)
  dhead.append(back, dmark, dnames)
  const dbody = el('div', 'bl-dbody')
  dhead.hidden = true
  dbody.hidden = true
  main.append(empty, dhead, dbody)

  // ---- the notice of "offline" and the brief notice of an act ----------------------------------------------------------

  const off = el('section', 'bl-off')
  off.hidden = true
  const offFine = el('span', 'bl-off-t')
  const offBtn = el('button', 'bl-btn')
  offBtn.type = 'button'
  offBtn.append(glyph('arrows-clockwise'), el('span', '', TEXT.retry))
  offBtn.addEventListener('click', () => o.onRetry())
  {
    const box = el('div', 'bl-off-in')
    box.setAttribute('role', 'status')
    const ic = el('span', 'bl-off-ic')
    ic.append(glyph('plugs'))
    const fine = el('p', 'bl-off-fine')
    fine.append(el('i', 'bl-dot err'), offFine)
    box.append(ic, el('h1', '', TEXT.offTitle), el('p', '', TEXT.offLead), fine, offBtn, el('p', 'bl-off-kept', TEXT.offKept))
    off.append(box)
  }
  const toast = el('div', 'bl-toast')
  toast.setAttribute('role', 'status')
  toast.hidden = true
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  const say = (text: string): void => {
    toast.textContent = text
    toast.hidden = text === ''
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = text === '' ? undefined : setTimeout(() => { toastTimer = undefined; toast.hidden = true }, TOAST_MS)
  }

  const body = el('div', 'bl-body')
  body.append(side, main)
  shell.append(top, body, off, toast)
  root.replaceChildren(shell)

  // ---- painting --------------------------------------------------------------------------------------------------------

  const set = (e: HTMLElement, key: string, value: string): void => { if (e.dataset[key] !== value) e.dataset[key] = value }

  const paintTop = (): void => {
    set(shell, 'link', link)
    set(shell, 'layout', layout)
    set(shell, 'pane', detail ? 'detail' : 'list')
    const words = link === 'live' ? TEXT.live : link === 'offline' ? TEXT.offline : TEXT.loading
    if (where.textContent !== words) where.textContent = words
    const cls = `bl-dot ${link === 'live' ? 'ok' : link === 'offline' ? 'err' : ''}`
    if (dot.className !== cls) dot.className = cls
    if (lockBtn && lockBtn.hidden !== (link === 'offline')) lockBtn.hidden = link === 'offline'
  }

  const paintTabs = (): void => {
    for (const b of [chatsTab, itemsTab]) {
      const on = b.dataset.tab === tab
      if (b.getAttribute('aria-selected') !== String(on)) b.setAttribute('aria-selected', String(on))
    }
    set(list, 'tab', tab)
  }

  const drawn = new Map<string, Drawn>()

  const avatar = (row: ConvRow): HTMLElement => {
    const a = el('span', `bl-av ${row.kind}`)
    a.setAttribute('aria-hidden', 'true')
    if (row.kind === 'room') { a.textContent = '#'; return a }
    // A Direto is a pane, so an agent: a square with the letter and its engine's seal on the corner.
    const ident = identityOf({ kind: row.engine ?? '', name: row.name, seed: row.id })
    if (ident.mark.type === 'letter') { a.textContent = ident.mark.letter; a.style.setProperty('--bl-hue', String(ident.mark.hue)) }
    a.dataset.engine = ident.kind
    a.append(engineSeal(ident))
    return a
  }

  const convRow = (row: ConvRow): HTMLElement => {
    const b = el('button', 'bl-row')
    b.type = 'button'
    b.dataset.key = row.key
    b.dataset.kind = row.kind
    if (row.calls) b.dataset.calls = ''
    if (row.closed) b.disabled = true
    const names = el('span', 'bl-rn')
    names.append(el('span', 'bl-rt', row.name))
    const second = [row.sub, row.state].filter(Boolean)
    if (second.length > 0) {
      const sub = el('span', 'bl-rs')
      if (row.sub) sub.append(el('span', 'bl-rs-w', row.sub))
      if (row.sub && row.state) sub.append(' · ')
      if (row.state) sub.append(el('span', 'bl-rs-st', row.state))
      names.append(sub)
    }
    b.append(avatar(row), names)
    if (row.count > 0) b.append(el('span', 'bl-cnt', row.count > 99 ? '99+' : String(row.count)))
    return b
  }

  const itemRow = (row: ItemRow): HTMLElement => {
    const b = el('button', 'bl-row')
    b.type = 'button'
    b.dataset.key = row.key
    b.dataset.kind = 'item'
    const a = el('span', 'bl-av item')
    a.setAttribute('aria-hidden', 'true')
    a.append(glyphOf(row.icon, 'squares-four'))
    const names = el('span', 'bl-rn')
    names.append(el('span', 'bl-rt', row.title))
    b.append(a, names)
    return b
  }

  /** A row of an items' list: an issue, a board, an effort. */
  const thingRow = (kind: ThingKind, id: string, title: string, sub: string, calls: boolean, ic: string): HTMLElement => {
    const b = el('button', 'bl-row')
    b.type = 'button'
    b.dataset.key = `${kind}:${id}`
    b.dataset.kind = kind
    if (calls) b.dataset.calls = ''
    const a = el('span', 'bl-av item')
    a.setAttribute('aria-hidden', 'true')
    a.append(glyphOf(ic, 'squares-four'))
    const names = el('span', 'bl-rn')
    names.append(el('span', 'bl-rt', title))
    if (sub) { const s2 = el('span', 'bl-rs'); s2.append(el('span', 'bl-rs-w', sub)); names.append(s2) }
    b.append(a, names)
    return b
  }
  /** A gesture of the list that is not a row: back to "Itens", a filter, the next page. */
  const actBtn = (act: string, label: string, cls: string, icn?: IconName): HTMLButtonElement => {
    const b = el('button', cls)
    b.type = 'button'
    b.dataset.act = act
    if (icn) b.append(glyph(icn))
    b.append(el('span', '', label))
    return b
  }

  const heading = (text: string): HTMLElement => { const h = el('h2', 'bl-h', text); return h }
  const line = (text: string, cls = 'bl-note'): HTMLElement => el('p', cls, text)

  /** What the list holds now, in order: each entry with its key, what it says and how to build it. */
  const wanted = (): { key: string; said: string; build(): HTMLElement }[] => {
    const out: { key: string; said: string; build(): HTMLElement }[] = []
    const note = (key: string, text: string): void => { out.push({ key, said: text, build: () => line(text) }) }
    const chats = up?.chats
    if (!chats) return out
    if (tab === 'items' && itemKind && up) {
      const kind = itemKind
      const lists = up.lists
      const row = itemRowsOf(chats.catalog).find(r => r.key === ROW_OF_KIND[kind])
      const title = row?.title ?? kind
      out.push({ key: 'up', said: title, build: () => {
        const bar = el('div', 'bl-up')
        bar.append(actBtn('up', ITEMS_TEXT.back, 'bl-upb', 'arrow-left'), el('b', 'bl-up-t', title))
        return bar
      } })
      if (kind === 'issues') {
        const f = lists.filter
        out.push({ key: 'filters', said: f, build: () => {
          const bar = el('div', 'bl-filters')
          bar.setAttribute('role', 'radiogroup')
          for (const x of ISSUE_FILTERS) {
            const b = actBtn(`filter:${x.id}`, x.label, 'bl-chip')
            b.setAttribute('role', 'radio')
            b.setAttribute('aria-checked', String(x.id === f))
            bar.append(b)
          }
          return bar
        } })
      }
      const st = kind === 'previews' ? lists.notes : lists[kind]
      const empty = kind === 'issues' ? ITEMS_TEXT.noIssues : kind === 'boards' ? ITEMS_TEXT.noBoards : kind === 'efforts' ? ITEMS_TEXT.noEfforts
        : kind === 'notes' ? NOTES_TEXT.noNotes : kind === 'previews' ? NOTES_TEXT.noPreviews : PROCS_TEXT.noProcs
      const noteRows = kind === 'notes' || kind === 'previews' ? rowsOfList(lists.notes.rows, kind) : []
      const shown = kind === 'notes' || kind === 'previews' ? noteRows.length : st.rows.length
      if (st.problem) note('n:problem', st.problem)
      else if (!st.loaded) note('n:load', TEXT.loading)
      else if (shown === 0) note('n:empty', empty)
      const ic = row?.icon ?? 'squares-four'
      if (kind === 'issues') for (const r of lists.issues.rows) out.push({ key: `issue:${r.id}`, said: JSON.stringify(r), build: () => thingRow('issue', r.id, r.title, issueSub(r), r.withYou > 0, ic) })
      if (kind === 'boards') for (const r of lists.boards.rows) out.push({ key: `board:${r.id}`, said: JSON.stringify(r), build: () => thingRow('board', r.id, r.name, '', false, ic) })
      if (kind === 'efforts') for (const r of lists.efforts.rows) out.push({ key: `effort:${r.id}`, said: JSON.stringify(r), build: () => thingRow('effort', r.id, r.title, effortSub(r), r.openDecisions > 0, ic) })
      const thing = kind === 'notes' ? 'note' : 'preview'
      for (const r of noteRows) out.push({ key: `${thing}:${r.id}`, said: JSON.stringify(r), build: () => thingRow(thing, r.id, r.title, noteSub(r), false, ic) })
      if (kind === 'procs') {
        for (const r of lists.procs.rows) out.push({ key: `proc:${r.name}`, said: JSON.stringify(r), build: () => thingRow('proc', r.name, r.name, procSub(r), r.attention, ic) })
        const beyond = lists.procs.beyond ?? 0
        if (beyond > 0 && !st.problem) note('n:beyond', PROCS_TEXT.more(beyond))
      }
      if (st.next) out.push({ key: 'more', said: 'more', build: () => actBtn('more', ITEMS_TEXT.more, 'bl-btn bl-more') })
      return out
    }
    if (tab === 'items') {
      const rows = itemRowsOf(chats.catalog)
      if (rows.length === 0) note('n:items', chats.loaded ? TEXT.noItems : TEXT.loading)
      for (const r of rows) out.push({ key: r.key, said: JSON.stringify(r), build: () => itemRow(r) })
      return out
    }
    if (chats.problem === 'no-scope') { note('n:scope', TEXT.noScope); return out }
    const l = chats.list
    if (!l) { note('n:load', chats.problem === 'failed' ? TEXT.failed : TEXT.loading); return out }
    const rows = conversationRows(l, chats.catalog, !o.talk)
    // A device that only reads is never mute: why it does not write, and what to do about it.
    if (!o.talk) note('n:readonly', readOnlyWhy(deviceOfPage()))
    if (rows.directs.length + rows.rooms.length === 0) { note('n:none', TEXT.noChats); return out }
    const section = (key: string, title: string, list2: ConvRow[], more: number): void => {
      if (list2.length === 0) return
      out.push({ key: `h:${key}`, said: title, build: () => heading(title) })
      for (const r of list2) out.push({ key: r.key, said: JSON.stringify(r), build: () => convRow(r) })
      if (more > 0) note(`m:${key}`, TEXT.more(more))
    }
    section('agents', TEXT.agents, rows.directs, l.directsMore)
    section('rooms', TEXT.rooms, rows.rooms, l.roomsMore)
    return out
  }

  /** The list follows what was read: a row is built only when what it says changed, and moved only when its place did. */
  const paintList = (): void => {
    if (layout === 'phone' && detail) { listStale = true; return }
    listStale = false
    // The items' list on screen is read when it was never read, or changed at the house while out of sight.
    if (tab === 'items' && itemKind) up?.lists.show(itemKind)
    const want = wanted()
    const keep = new Set(want.map(w => w.key))
    for (const [key, d] of drawn) if (!keep.has(key)) { d.element.remove(); drawn.delete(key) }
    let at: Element | null = list.firstElementChild
    for (const w of want) {
      let d = drawn.get(w.key)
      if (!d || d.said !== w.said) {
        const fresh = w.build()
        rowsBuilt++
        if (d) { if (at === d.element) at = d.element.nextElementSibling; d.element.remove() }
        d = { element: fresh, said: w.said }
        drawn.set(w.key, d)
        list.insertBefore(fresh, at)
      } else if (d.element !== at) list.insertBefore(d.element, at)
      else at = at.nextElementSibling
    }
    paintCurrent()
    const calls = up?.chats.list ? up.chats.list.directs.filter(d => d.state === 'asks').length + up.chats.list.rooms.filter(r => r.toMe > 0).length : 0
    const said = calls > 0 ? String(calls) : ''
    if (callsBadge.textContent !== said) callsBadge.textContent = said
    if (callsBadge.hidden !== (calls === 0)) callsBadge.hidden = calls === 0
  }

  /** The row of what is open is marked (the tablet shows both). */
  const paintCurrent = (): void => {
    const key = detail ? openKey(detail.open) : ''
    for (const [k, d] of drawn) {
      const on = k === key
      if (on) { if (d.element.getAttribute('aria-current') !== 'true') d.element.setAttribute('aria-current', 'true') } else if (d.element.hasAttribute('aria-current')) d.element.removeAttribute('aria-current')
    }
  }

  /** The head of what is open: its mark, its name and one line about now, from the lists as they are. */
  const paintHead = (): void => {
    const d = detail
    if (dhead.hidden !== !d) dhead.hidden = !d
    if (dbody.hidden !== !d) dbody.hidden = !d
    if (empty.hidden !== !!d) empty.hidden = !!d
    set(main, 'kind', d?.open.kind ?? 'none')
    if (!d) {
      if (main.dataset.trail !== undefined) delete main.dataset.trail
      // Nothing open: the head keeps no name of what was (offline, nothing of the house stays in the page).
      if (dtitle.textContent !== '') dtitle.textContent = ''
      if (dsub.textContent !== '') dsub.textContent = ''
      if (dmark.dataset.said !== '') { dmark.dataset.said = ''; dmark.replaceChildren() }
      return
    }
    const chats = up?.chats
    let title = ''
    let sub = ''
    let mark: HTMLElement | undefined
    if (d.thing) {
      title = d.thing.title()
      sub = d.thing.sub()
      const row = itemRowsOf(chats?.catalog ?? []).find(r => r.key === ROW_OF_KIND[kindOfThing(d.thing!.kind)])
      mark = el('span', 'bl-av item')
      mark.append(glyphOf(row?.icon ?? '', 'squares-four'))
    } else if (d.open.kind === 'item') {
      const row = itemRowsOf(chats?.catalog ?? []).find(r => r.key === openKey(d.open))
      title = row?.title ?? TEXT.items
    } else {
      const rows = chats?.list ? conversationRows(chats.list, chats.catalog, !o.talk) : undefined
      const row = (d.open.kind === 'direct' ? rows?.directs : rows?.rooms)?.find(r => r.id === d.open.id)
      title = row?.name ?? dtitle.textContent ?? ''
      sub = row ? [row.sub, row.state].filter(Boolean).join(' · ') : d.open.kind === 'direct' && chats?.list ? TEXT.gone : ''
      if (row) mark = avatar(row)
    }
    if (dtitle.textContent !== title) dtitle.textContent = title
    if (dsub.textContent !== sub) dsub.textContent = sub
    const said = mark ? `${mark.className}|${mark.dataset.engine ?? ''}|${mark.textContent}|${mark.style.getPropertyValue('--bl-hue')}|${d.thing?.kind ?? ''}` : ''
    if (d.from) set(main, 'trail', ''); else if (main.dataset.trail !== undefined) delete main.dataset.trail
    if (dmark.dataset.said !== said) { dmark.dataset.said = said; dmark.replaceChildren(...(mark ? [mark] : [])) }
  }

  const paintOffline = (): void => {
    const last = offlineState.lastContactMs
    const text = `${last === undefined ? '' : `Último contato ${whenOf(last, now())}. `}${retryWords(offlineState.retryInS)}`
    if (offFine.textContent !== text) offFine.textContent = text
  }

  const paint = (): void => {
    frame = 0
    if (disposed) return
    const chats = up?.chats
    if (up) link = chats?.loaded ? 'live' : 'loading'
    // What is open follows the lists: a room or an item that left closes; a Direto whose agent stopped stays to be read.
    if (detail && chats && openNow(detail.open, chats.list, itemRowsOf(chats.catalog)) === 'gone') closeDetail(false)
    paintTop()
    paintTabs()
    paintList()
    paintHead()
    detail?.direct?.listChanged()
  }
  const schedule = (): void => { if (!frame && !disposed) frame = requestAnimationFrame(paint) }

  // ---- opening and closing ---------------------------------------------------------------------------------------------

  const listedState = (id: string) => up?.chats.list?.directs.find(d => d.id === id)?.state

  /** The rooms' kit of this session, made when the first room opens: the marks are read from then on. */
  const kitOf = (u: Up): RoomKit => {
    if (u.kit) return u.kit
    const house = new RemoteHouse(u.session.source)
    house.agentsWithoutTree = u.agents
    bindHouseHues(house)
    const files = remoteFiles(house)
    const afar = o.talk && o.manage ? new ChannelAfar({ house, manager: o.manage, tier, say }) : undefined
    const views = createChannelViews(remoteChannelHost(house, {
      // An agent's name in a room leads to its Direto, when it runs now.
      quick: id => { if (listedState(id) !== undefined) openDetail({ kind: 'direct', id }) },
      menu: (x, y, entries) => menu.open(x, y, entries),
    }, o.talk, files, afar))
    house.start()
    u.kit = {
      house, views,
      dispose: () => { for (const d of views.disposables) d.dispose(); house.dispose(); files.dispose() },
    }
    return u.kit
  }

  const mountRoom = (u: Up, id: string): Detail => {
    const kit = kitOf(u)
    // The channel's view takes its sizes and its phone form from the casing it was drawn for (`.rr` and `.rg` with their
    // tier): the same two boxes stand around it here, with nothing else of the Regency inside.
    const wrap = el('div', 'rr bl-rr')
    const rg = el('div', 'rg')
    if (!o.manage) rg.dataset.readonly = ''
    const center = el('div', 'rg-center')
    const embed = el('div', 'rg-embed')
    center.append(embed)
    rg.append(center)
    wrap.append(rg)
    wrap.dataset.tier = tier()
    rg.dataset.tier = tier()
    dbody.replaceChildren(wrap)
    const view = kit.views.mountEmbed(embed, id, {})
    kit.house.openViews.add(id)
    const extra = o.talk ? mountTalkView({ element: view.element, channelId: id, talker: o.talk, phone: () => layout === 'phone' }) : undefined
    return {
      open: { kind: 'room', id }, wrap,
      // The card of a user is over the room, and leaves with it (the way back closes the room).
      dispose: () => { closeUserCard(); extra?.dispose(); menu.close(); kit.house.openViews.delete(id); view.dispose(); wrap.remove() },
    }
  }

  /** The generic screen of a row of "Itens" this app has no screen for: its icon, its name as declared, and where it opens. */
  const mountItem = (open: Open): Detail => {
    const row = itemRowsOf(up?.chats.catalog ?? []).find(r => r.key === openKey(open))
    const box = el('div', 'bl-gen')
    const ic = el('span', 'bl-gen-ic')
    ic.append(glyphOf(row?.icon ?? '', 'squares-four'))
    box.append(ic, el('h1', '', row?.title ?? TEXT.items), el('p', '', TEXT.onPc))
    dbody.replaceChildren(box)
    return { open, dispose: () => box.remove() }
  }

  const mountThingOf = (u: Up, kind: ThingKind, id: string, from: Open | undefined): Detail => {
    const place = el('div', 'bl-thing')
    dbody.replaceChildren(place)
    const deps = {
      session: u.session.live,
      canWrite: () => o.manage?.caps.items === true,
      onLocked: o.onLocked,
      openIssue: (issue: string) => openDetail({ kind: 'issue', id: issue }, detail?.open),
      named: schedule,
      canManageProcs: () => o.manage?.caps.procs === true,
      ...(o.manage ? { procAct: (name: 'procs.start' | 'procs.stop' | 'procs.restart', body: Record<string, unknown>) => o.manage!.act(name, body) } : {}),
    }
    const thing = kind === 'note' ? mountNote(place, id, deps) : kind === 'preview' ? mountPreview(place, id, deps)
      : kind === 'proc' ? mountProc(place, id, deps) : mountThing(place, kind, id, deps)
    return { open: { kind, id }, thing, ...(from ? { from } : {}), dispose: () => { thing.dispose(); place.remove() } }
  }

  const mountDirectOf = (u: Up, id: string): Detail => {
    const place = el('div', 'bl-direct')
    dbody.replaceChildren(place)
    const direct = mountDirect(place, {
      slot: id, session: u.session.live, onLocked: o.onLocked,
      pairs: u.pairs ??= createPairMount(remotePairPlace((x, y, entries) => menu.open(x, y, entries as Parameters<typeof menu.open>[2]))),
      name: () => u.chats.list?.directs.find(d => d.id === id)?.name ?? '',
      listed: () => listedState(id),
    })
    return { open: { kind: 'direct', id }, direct, dispose: () => { direct.dispose(); place.remove() } }
  }

  function openDetail(open: Open, from?: Open): void {
    const u = up
    if (!u || disposed) return
    if (detail && openKey(detail.open) === openKey(open)) return
    const had = detail !== undefined
    detail?.dispose()
    detail = open.kind === 'direct' ? mountDirectOf(u, open.id) : open.kind === 'room' ? mountRoom(u, open.id)
      : open.kind === 'item' ? mountItem(open) : mountThingOf(u, open.kind, open.id, from)
    // The phone's back gesture (and the browser's) closes what is open instead of leaving the app.
    if (!had && !pushed) { try { history.pushState({ bolso: 'detail' }, '') ; pushed = true } catch { /* no history here */ } }
    paintTop()
    paintHead()
    paintCurrent()
  }

  /** Closes what is open. `fromHistory`: the entry this page pushed is already gone. */
  function closeDetail(fromHistory: boolean): void {
    if (!detail) return
    detail.dispose()
    detail = undefined
    dbody.replaceChildren()
    if (pushed && !fromHistory) { pushed = false; try { history.back() } catch { /* no history here */ } } else if (fromHistory) pushed = false
    paintTop()
    paintHead()
    if (listStale) paintList()
    else paintCurrent()
  }

  /** "Itens" shows an items' list, or the catalog's rows again. */
  const enterKind = (kind: ItemKind | undefined): void => {
    if (itemKind === kind) return
    itemKind = kind
    // A list no notice keeps fresh (notes, previews, processes) is read again each time the person enters it.
    if (kind) up?.lists.entered(kind)
    paintList()
  }

  list.addEventListener('click', ev => {
    const t = ev.target instanceof Element ? ev.target : null
    const act = t?.closest<HTMLElement>('[data-act]')?.dataset.act
    if (act === 'up') { enterKind(undefined); return }
    if (act === 'more') { if (itemKind) up?.lists.more(itemKind); return }
    if (act?.startsWith('filter:')) { up?.lists.setFilter(act.slice(7) as IssueFilter); return }
    const b = t?.closest<HTMLElement>('.bl-row')
    const key = b?.dataset.key
    const kind = b?.dataset.kind
    if (!key || !kind) return
    const id = key.slice(kind === 'room' ? 5 : kind.length + 1)
    const listKind = kind === 'item' ? kindOfRow(key) : undefined
    if (listKind) { enterKind(listKind); return }
    if (kind === 'direct' || kind === 'room' || kind === 'item' || isThingKind(kind)) openDetail({ kind, id })
  })
  /** The way back: to what opened this (a board's card opened its issue), else to the list. */
  const goBack = (): void => { if (detail?.from) openDetail(detail.from); else closeDetail(false) }
  back.addEventListener('click', goBack)
  // Landing on the entry this page pushed is no way back (a close and an open crossed): only the entry under it closes.
  const onPop = (ev: PopStateEvent): void => {
    const at = ev.state as { bolso?: unknown } | null
    if (detail && pushed && at?.bolso !== 'detail') closeDetail(true)
  }
  window.addEventListener('popstate', onPop)
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape' || ev.defaultPrevented || !detail || menu.isOpen()) return
    // Esc in a box that holds text is the box's (it never throws the conversation away).
    if (ev.target instanceof HTMLTextAreaElement || ev.target instanceof HTMLInputElement) return
    goBack()
  }
  shell.addEventListener('keydown', onKey)

  // ---- the session -----------------------------------------------------------------------------------------------------

  const endSession = (): void => {
    const u = up
    if (!u) return
    detail?.dispose()
    detail = undefined
    dbody.replaceChildren()
    up = undefined
    u.dispose()
  }

  /** What was open when a session ended opens again with the next one (the link came back under the same screen). */
  let reopen: Open | undefined
  let lastAfar = 'null'

  const online = (session: BolsoSession): void => {
    if (disposed) return
    reopen = detail?.open ?? reopen
    endSession()
    offlineState = {}
    off.hidden = true
    body.hidden = false
    const chats = createChats(session.live, { onLocked: o.onLocked, ...(o.onContact ? { onContact: o.onContact } : {}) })
    const lists = createItemLists(session.live, { onLocked: o.onLocked })
    let agentsOf: Chats | undefined
    let agents: AgentRef[] = []
    const u: Up = {
      session, chats, lists, kit: undefined, pairs: undefined,
      agents: () => {
        const l = chats.list
        if (l !== agentsOf) { agentsOf = l; agents = (l?.directs ?? []).map(d => ({ id: d.id, kind: d.engine, name: d.name })) }
        return agents
      },
      dispose: () => { sub.dispose(); subItems.dispose(); chats.dispose(); lists.dispose(); u.kit?.dispose(); u.pairs?.dispose() },
    }
    const sub = chats.onChange(schedule)
    const subItems = lists.onChange(schedule)
    up = u
    link = 'loading'
    chats.start()
    if (reopen) { const again = reopen; reopen = undefined; openDetail(again) }
    paint()
  }

  const offline = (state: OfflineState): void => {
    if (disposed) return
    reopen = detail?.open ?? reopen
    endSession()
    offlineState = state
    link = 'offline'
    for (const d of drawn.values()) d.element.remove()
    drawn.clear()
    callsBadge.textContent = ''
    callsBadge.hidden = true
    body.hidden = true
    off.hidden = false
    paintTop()
    paintHead()
    paintOffline()
  }

  // What the device may do in a room came (or changed) with the session's scopes: the open views read again.
  if (o.manage) {
    o.manage.onChange = () => {
      // The items' acts follow `items:write` (they are drawn or not).
      detail?.thing?.caps()
      const afar = JSON.stringify(channelAfarOf(o.manage!.caps) ?? null)
      if (afar === lastAfar) return
      lastAfar = afar
      up?.kit?.house.touchViews()
    }
  }

  // ---- the size of the screen ------------------------------------------------------------------------------------------

  // The observer hands the width: nothing is measured here.
  const ro = new ResizeObserver(entries => {
    const w = entries[0]?.contentRect.width
    if (w === undefined || w === 0) return
    const next = layoutOf(w)
    if (next === layout) return
    layout = next
    menu.close()
    if (detail?.wrap) { detail.wrap.dataset.tier = tier(); const rg = detail.wrap.firstElementChild; if (rg instanceof HTMLElement) rg.dataset.tier = tier() }
    paintTop()
    if (listStale || layout === 'tablet') paintList()
  })
  ro.observe(shell)
  // The phone's virtual keyboard: the shell takes the height that is left, so the box stays right above the keys.
  const vv = window.visualViewport
  const onViewport = (): void => {
    if (!vv) return
    const kb = window.innerHeight - vv.height > KEYBOARD_PX
    if (kb) { shell.style.setProperty('--bl-vvh', `${Math.round(vv.height)}px`); set(shell, 'kb', 'up') } else if (shell.dataset.kb !== undefined) { shell.style.removeProperty('--bl-vvh'); delete shell.dataset.kb }
  }
  vv?.addEventListener('resize', onViewport)

  paintPush?.()
  paintTop()
  paintTabs()
  paintHead()

  return {
    element: shell,
    online,
    offline,
    retryIn: seconds => { offlineState = { ...offlineState, retryInS: seconds }; if (link === 'offline') paintOffline() },
    heard: (evt, b) => {
      if (evt === EVT.itemsChanged.code) {
        const c = itemChangedOf(b)
        if (c && up) {
          const shown = tab === 'items' && !(layout === 'phone' && detail) ? itemKind : undefined
          up.lists.changed(c, shown)
          detail?.thing?.changed(c)
        }
        return true
      }
      return (up?.chats.heard(evt, b) ?? false) || (detail?.direct?.heard(evt, b) ?? false)
    },
    snapshot: () => ({
      link, layout, tab, pane: detail ? 'detail' : 'list', open: detail ? openKey(detail.open) : undefined,
      listReads: up?.chats.reads ?? 0, rowsBuilt,
      itemKind, itemReads: up?.lists.reads() ?? { issues: 0, boards: 0, efforts: 0, notes: 0, procs: 0 },
      ...(detail?.thing ? { thing: detail.thing.probe() } : {}),
      ...(detail?.direct ? { direct: detail.direct.probe() } : {}),
    }),
    dispose: () => {
      disposed = true
      if (frame) cancelAnimationFrame(frame)
      if (toastTimer) clearTimeout(toastTimer)
      ro.disconnect()
      vv?.removeEventListener('resize', onViewport)
      window.removeEventListener('popstate', onPop)
      shell.removeEventListener('keydown', onKey)
      menu.close()
      setSelectMenu(undefined)
      endSession()
      if (o.push) o.push.onChange = () => {}
      if (o.manage) o.manage.onChange = () => {}
      shell.remove()
    },
  }
}
