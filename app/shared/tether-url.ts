// The tether:// link: an address of a place in the app that anyone (an agent writing a note, the person pasting it in a
// chat) can follow from anywhere — the OS hands it to the app, which brings the window up and reveals that place,
// wherever it lives (a desk, a pad, the drawer). Four kinds:
//   tether://tab/<pane id>          a pane (a terminal's slot id, or any pane's id)
//   tether://channel/<channel id>   a channel's pane (opened or brought forward; a closed channel opens to be read)
//       ?slot=<pane id>            the agent that asks (`tether focus` inside its pane): what is born goes where the daemon places it
//   tether://issue/<issue id>       an issue's pane (the issues extension serves it: opened or brought forward)
//       ?item=<item id>            the item to reveal in it (q3, p12, y1, d2: the letter names the list)
//       ?attachment=<file name>    an attachment of it to reveal (`item` is then `file:<name>`)
//       &pad=…&slot=…&front=1      as for a note (pad: opened INSIDE it) and a channel (slot: the agent that asks)
//   tether://workflow/<id>          a shared workflow's pane (the issues extension serves it: opened or brought forward)
//   tether://note?path=<abs path>   a file: the note open on it is revealed, or the file is opened as a note
//       &pad=panel|desk|global     opened INSIDE that pad (a note already open elsewhere MOVES into it, never duplicated)
//       &slot=<pane id>            with a pad: the pane the pad belongs to (panel pad: that panel; desk pad: that panel's desk).
//                                  Without a pad: the agent that asks, as for a channel.
//       &front=1                   (note and channel) the asker wants it in front: window, desk, active tab, keyboard. Without it, a link
//                                  that names a slot opens in the background (see `linkManner`): nothing comes forward unasked.
// A link only ever FOCUSES or OPENS: it never runs a command, never passes arguments to an agent (any program can fire a
// tether:// link, so nothing in it may be an action). Pure (unit-tested in test/unit/app.tether-url.test.ts); shared
// by the app, the daemon (TETHER_TAB_URL in each terminal) and the CLI (`tether link`, `tether focus`).

export const TETHER_SCHEME = 'tether'

/** The pad a note link asks to open in: its scope, and the pane that owns it (the panel of a panel pad, the panel whose desk a desk pad is of). */
export type PadScopeName = 'panel' | 'desk' | 'global'
export const PAD_SCOPES: readonly PadScopeName[] = ['panel', 'desk', 'global']
export interface NotePad { scope: PadScopeName; slot?: string }

export type TetherLink =
  | { kind: 'tab'; id: string }
  /** `slot` (only without `pad`): the agent that asked; the new pane is born where the daemon places that agent's panes. */
  | { kind: 'note'; path: string; pad?: NotePad; slot?: string; front?: true }
  /** A channel of the channels extension, by its id (stable across renames): its pane is opened or brought forward. `slot`: the agent that asked. */
  | { kind: 'channel'; id: string; slot?: string; front?: true }
  /** An issue of the issues extension, by its id, and the item to reveal in it. `pad` / `slot` / `front` mean what they mean for a note. */
  | { kind: 'issue'; id: string; item?: string; pad?: NotePad; slot?: string; front?: true }
  /** A board of the boards extension, by its id. `pad` / `slot` / `front` mean what they mean for a note. */
  | { kind: 'board'; id: string; pad?: NotePad; slot?: string; front?: true }
  | WorkflowLink

/** A shared workflow of the issues extension, by its id (`w_` + 7 base36): its pane. `slot` / `front` mean what they mean for a channel. */
export type WorkflowLink = { kind: 'workflow'; id: string; slot?: string; front?: true }

/** Pane ids the link accepts: slot ids (8 hex) and the app's panel ids (`note-…`, `empty-…`), never anything with a path or a query in it. */
const PANE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/
const ABSOLUTE = /^(?:[a-zA-Z]:[\\/]|\/(?!\/))/

/** An issue's id (`i_` + 7 base36) and an item's (`q`uestion, `p`lan, `y`ours, `d`eliverable, `r`ule of the workflow, `dev`iation, `v`: a topic of the vision + a counter, and for an item made away from the machine its issue was born on, `-` and that machine's mark: `p43-k3x`): the contract of extensions/issues/rules.ts, which takes them from here. */
export const ISSUE_ID_RE = /^i_[0-9a-z]{7}$/
/** The mark an id may end with, as a pattern to build id patterns with. A topic of the vision takes none. */
export const ITEM_MARK = '(?:-[0-9a-z]{3})?'
export const ITEM_ID_RE = /^(?!v\d*-)(dev|[qpydrv])([1-9]\d*)(-[0-9a-z]{3})?$/
/**
 * An attachment of an issue has no id: where an item is named, it is `file:<name>` (a name alone, never a path). In the link it is a
 * parameter of its own, so whoever only knows the items still reads the issue.
 */
export const ATTACHMENT_PREFIX = 'file:'
export const attachmentItem = (name: string): string => `${ATTACHMENT_PREFIX}${name}`
/** The file's name in an item key that names an attachment; undefined for any other item. */
export const attachmentName = (item: string): string | undefined => (item.startsWith(ATTACHMENT_PREFIX) ? item.slice(ATTACHMENT_PREFIX.length) : undefined)
const isFileName = (name: string): boolean => name !== '' && name.length <= 255 && !/[\\/\u0000-\u001f]/.test(name)
/** encodeURIComponent leaves the marks a text reader may take for the end of a link. */
const encodeName = (name: string): string => encodeURIComponent(name).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** A board's id (`b_` + 7 base36), the same shape as an issue's. */
export const BOARD_ID_RE = /^b_[0-9a-z]{7}$/
/** A shared workflow's id (`w_` + 7 base36), the shape extensions/issues/daemon/workflows.ts writes. */
export const WORKFLOW_ID_RE = /^w_[0-9a-z]{7}$/

export function tabUrl(id: string): string {
  return `${TETHER_SCHEME}://tab/${encodeURIComponent(id)}`
}

/** `tether://channel/<id>`: the channel's address; it survives a rename (the id never changes). */
export function channelUrl(id: string, slot?: string, front?: boolean): string {
  const query = [...(slot ? [`slot=${encodeURIComponent(slot)}`] : []), ...(front ? ['front=1'] : [])].join('&')
  return `${TETHER_SCHEME}://channel/${encodeURIComponent(id)}${query ? `?${query}` : ''}`
}

/** `slot` without `pad` is the agent that asks; with `pad` the pad's own `slot` is the one that goes. */
export function noteUrl(path: string, pad?: NotePad, slot?: string, front?: boolean): string {
  const base = `${TETHER_SCHEME}://note?path=${encodeURIComponent(path)}`
  const tail = front ? '&front=1' : ''
  if (!pad) return `${base}${slot ? `&slot=${encodeURIComponent(slot)}` : ''}${tail}`
  return `${base}&pad=${pad.scope}${pad.slot ? `&slot=${encodeURIComponent(pad.slot)}` : ''}${tail}`
}

/**
 * `tether://issue/<id>`, with `?item=` the item to reveal. `slot` without `pad` is the agent that asks; with `pad` the pad's own
 * `slot` is the one that goes (as noteUrl). Without the optional parts it is the issue's plain address, as it has always been written.
 */
export function issueUrl(id: string, item?: string, pad?: NotePad, slot?: string, front?: boolean): string {
  const asker = pad ? pad.slot : slot
  const query = [
    ...(item ? [attachmentName(item) !== undefined ? `attachment=${encodeName(attachmentName(item)!)}` : `item=${encodeURIComponent(item)}`] : []),
    ...(pad ? [`pad=${pad.scope}`] : []),
    ...(asker ? [`slot=${encodeURIComponent(asker)}`] : []),
    ...(front ? ['front=1'] : []),
  ].join('&')
  return `${TETHER_SCHEME}://issue/${id}${query ? `?${query}` : ''}`
}

/** `tether://board/<id>`, with the optional `pad` / `slot` / `front` exactly as issueUrl writes them (a board has no item). */
export function boardUrl(id: string, pad?: NotePad, slot?: string, front?: boolean): string {
  const asker = pad ? pad.slot : slot
  const query = [
    ...(pad ? [`pad=${pad.scope}`] : []),
    ...(asker ? [`slot=${encodeURIComponent(asker)}`] : []),
    ...(front ? ['front=1'] : []),
  ].join('&')
  return `${TETHER_SCHEME}://board/${id}${query ? `?${query}` : ''}`
}

/** `tether://workflow/<id>`: a shared workflow's address (it only opens its pane). `slot` is the agent that asks. */
export function workflowUrl(id: string, slot?: string, front?: boolean): string {
  const query = [...(slot ? [`slot=${encodeURIComponent(slot)}`] : []), ...(front ? ['front=1'] : [])].join('&')
  return `${TETHER_SCHEME}://workflow/${id}${query ? `?${query}` : ''}`
}

function askedFront(url: URL): { front: true } | Record<string, never> {
  return url.searchParams.get('front') === '1' ? { front: true } : {}
}

/**
 * How a link that opens something comes into the app. `front`: the person's gesture (her own shell: no `slot`) or an agent that
 * asked for it (`--front`): the window, the desk, the tab and the keyboard come forward. `quiet`: an agent opened it on its own:
 * it is born where the agent's panes live, behind, and only a sign says so. A tab link is always the person's (no slot).
 */
export type LinkManner = 'front' | 'quiet'

export function linkManner(slot: string | undefined, front: boolean | undefined): LinkManner {
  return slot && !front ? 'quiet' : 'front'
}

/** The agent that asked, when the link names one: the note's `slot` (the pad's own with a pad), the channel's. */
export function askerOf(link: TetherLink): string | undefined {
  if (link.kind === 'tab') return undefined
  return (link.kind === 'note' || link.kind === 'issue' || link.kind === 'board') && link.pad ? link.pad.slot : link.slot
}

/** Whether following this link puts the app's window in front: not when an agent opened it quietly. Anything else is as ever. */
export function linkBringsWindow(text: string): boolean {
  const link = parseTetherUrl(text)
  if (!link || link.kind === 'tab') return true
  return linkManner(askerOf(link), link.front) === 'front'
}

/** The place a tether:// link names; undefined for anything else (another scheme, a malformed or unsafe link). */
export function parseTetherUrl(text: string): TetherLink | undefined {
  const raw = text.trim()
  if (!/^tether:\/\//i.test(raw) || raw.length > 4096) return undefined
  let url: URL
  try { url = new URL(raw) } catch { return undefined }
  const host = url.hostname.toLowerCase()
  if (host === 'tab') {
    let id: string
    try { id = decodeURIComponent(url.pathname.replace(/^\/+|\/+$/g, '')) } catch { return undefined }
    return PANE_ID.test(id) ? { kind: 'tab', id } : undefined
  }
  if (host === 'channel') {
    let id: string
    try { id = decodeURIComponent(url.pathname.replace(/^\/+|\/+$/g, '')) } catch { return undefined }
    if (!PANE_ID.test(id)) return undefined
    const slot = url.searchParams.get('slot')
    const front = askedFront(url)
    if (slot === null) return { kind: 'channel', id, ...front }
    return PANE_ID.test(slot) ? { kind: 'channel', id, slot, ...front } : undefined
  }
  if (host === 'issue') {
    let id: string
    try { id = decodeURIComponent(url.pathname.replace(/^\/+|\/+$/g, '')) } catch { return undefined }
    if (!ISSUE_ID_RE.test(id)) return undefined
    const named = url.searchParams.get('item')
    if (named !== null && !ITEM_ID_RE.test(named)) return undefined
    const file = url.searchParams.get('attachment')
    if (file !== null && !isFileName(file)) return undefined
    const item = named ?? (file !== null ? attachmentItem(file) : null)
    const scope = url.searchParams.get('pad')
    const slot = url.searchParams.get('slot')
    if (slot !== null && !PANE_ID.test(slot)) return undefined
    const base = { kind: 'issue' as const, id, ...(item !== null ? { item } : {}) }
    const front = askedFront(url)
    if (scope === null) return { ...base, ...(slot !== null ? { slot } : {}), ...front }
    if (!(PAD_SCOPES as readonly string[]).includes(scope)) return undefined
    return { ...base, pad: { scope: scope as PadScopeName, ...(slot ? { slot } : {}) }, ...front }
  }
  if (host === 'board') {
    let id: string
    try { id = decodeURIComponent(url.pathname.replace(/^\/+|\/+$/g, '')) } catch { return undefined }
    if (!BOARD_ID_RE.test(id)) return undefined
    const scope = url.searchParams.get('pad')
    const slot = url.searchParams.get('slot')
    if (slot !== null && !PANE_ID.test(slot)) return undefined
    const front = askedFront(url)
    if (scope === null) return { kind: 'board', id, ...(slot !== null ? { slot } : {}), ...front }
    if (!(PAD_SCOPES as readonly string[]).includes(scope)) return undefined
    return { kind: 'board', id, pad: { scope: scope as PadScopeName, ...(slot ? { slot } : {}) }, ...front }
  }
  if (host === 'workflow') {
    let id: string
    try { id = decodeURIComponent(url.pathname.replace(/^\/+|\/+$/g, '')) } catch { return undefined }
    if (!WORKFLOW_ID_RE.test(id)) return undefined
    const slot = url.searchParams.get('slot')
    if (slot !== null && !PANE_ID.test(slot)) return undefined
    return { kind: 'workflow', id, ...(slot !== null ? { slot } : {}), ...askedFront(url) }
  }
  if (host === 'note') {
    const path = url.searchParams.get('path')
    if (!path || path.includes('\0') || !ABSOLUTE.test(path)) return undefined // relative or a network share (\\host, //host): refused
    const scope = url.searchParams.get('pad')
    const slot = url.searchParams.get('slot')
    const front = askedFront(url)
    if (scope === null) return slot === null ? { kind: 'note', path, ...front } : PANE_ID.test(slot) ? { kind: 'note', path, slot, ...front } : undefined
    if (!(PAD_SCOPES as readonly string[]).includes(scope)) return undefined
    if (slot !== null && !PANE_ID.test(slot)) return undefined
    return { kind: 'note', path, pad: { scope: scope as PadScopeName, ...(slot ? { slot } : {}) }, ...front }
  }
  return undefined
}

/**
 * `tether://sync/now`: the one link that is not a place. `tether sync now|connect`, run in a terminal while the app is open,
 * hands it to the app, which runs its own sync cycle (app/main/sync-runner.ts); main answers it, the renderer never sees it.
 * It carries nothing (no query, no extra path): the worst any program can do with it is start the sync the person set up.
 */
export const SYNC_NOW_URL = `${TETHER_SCHEME}://sync/now`

export function isSyncNowUrl(text: string): boolean {
  const raw = text.trim()
  if (!/^tether:\/\//i.test(raw) || raw.length > 256) return false
  let url: URL
  try { url = new URL(raw) } catch { return false }
  return url.hostname.toLowerCase() === 'sync' && url.pathname.replace(/\/+$/, '').toLowerCase() === '/now' && url.search === '' && url.hash === ''
}

/**
 * `tether://update/apply` and `tether://update/rollback` (`tether update`): they only ask the app to show its card. Nothing
 * changes without the person's click there, so what any program can do with them is put a question on screen.
 */
export const UPDATE_ASK_URL = { apply: `${TETHER_SCHEME}://update/apply`, rollback: `${TETHER_SCHEME}://update/rollback` } as const

export type UpdateAsk = keyof typeof UPDATE_ASK_URL

export function updateAskOf(text: string): UpdateAsk | undefined {
  const raw = text.trim().replace(/\/+$/, '').toLowerCase()
  return raw === UPDATE_ASK_URL.apply ? 'apply' : raw === UPDATE_ASK_URL.rollback ? 'rollback' : undefined
}

/** The first tether:// link among a process's arguments (how the OS hands one to the app). */
export function tetherUrlInArgv(argv: readonly string[]): string | undefined {
  return argv.find(a => /^tether:\/\//i.test(a))
}
