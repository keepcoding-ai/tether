// What the HTML preview's page may reach (F5, "prévia de HTML"). Pure functions (no Electron): the main process applies
// them to every request and navigation of the isolated webview (app/main/html-preview-main.ts), the unit tests run them
// under plain Node.
//
// The page lives at an internal address, `tether-file://<id>/…` (app/main/local-page): the handler of that address opens the
// files and is the only door to the disk. A `file:` URL is refused whoever asks: from a `file:` page, workers read any file of
// the disk without passing through webRequest. Here:
//   - top-level navigation: the preview's own id moves the preview; `http(s)` may leave for the system browser (see "the system
//     browser" below); the rest is refused;
//   - sub-resources (scripts, styles, images, fonts, fetches, frames) come from the own id, from `https:` (CDNs, web fonts: the
//     previews the agents write use them), `wss:`, `data:` and `blob:`. Plain `http:`/`ws:` and any host that names this machine
//     or its network (localhost, loopback, private ranges, link-local, `.local`) are refused: a page of ours must not probe
//     services the person runs, and a referer-less request over plain text is not worth the risk. This judges the NAME, to
//     tell the strip why; the address a name resolves to is judged at connection time by the previews' egress proxy
//     (app/main/preview-egress.ts), which also sees what never passes here (a shared worker's WebSocket, WebRTC over TCP);
//   - a PDF as the page itself is drawn by Chromium's own viewer, an extension of the browser: only then its document may be a
//     frame, and only that document may ask for the viewer's files (decidePdfViewer);
//   - everything else (another preview's id, `file:`, `ftp:`, `devtools:`, `chrome-extension:`, `view-source:`…) is refused.
import { LOCAL_PAGE_SCHEME } from './local-page/address.ts'
import { REFUSAL_TEXT, type Refusal } from './local-page/refusal.ts'
import type { PreviewProblem } from '../shared/api.ts'
import { isPdfPath } from '../shared/preview.ts'

/** Hosts that mean "this machine or its network". `hostname` as the URL parser prints it (IPv4 numeric forms are already dotted). */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (host === '' || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) return true
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  }
  if (host.includes(':')) { // IPv6 literal
    if (host === '::' || host === '::1') return true
    if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return true // unique-local, link-local
    const mapped = /^::ffff:(.+)$/.exec(host) // IPv4-mapped: judged as the IPv4 it carries
    if (mapped) {
      const tail = mapped[1]!
      const dotted = /^\d+\.\d+\.\d+\.\d+$/.test(tail) ? tail : hexPairToV4(tail)
      return dotted === undefined ? true : isLocalHost(dotted)
    }
  }
  return false
}

function hexPairToV4(tail: string): string | undefined {
  const m = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail)
  if (!m) return undefined
  const hi = parseInt(m[1]!, 16)
  const lo = parseInt(m[2]!, 16)
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
}

/** Whether `url` is an address of the preview `id`. Letter by letter: the browser hands addresses already normalised. */
function isOwn(url: string, id: string): boolean {
  return id !== '' && url.startsWith(`${LOCAL_PAGE_SCHEME}://${id}/`)
}

export type RequestDecision = { allow: true } | { allow: false; reason: string }

/** A sub-resource request of the page `id` (or of a frame in it). */
export function decideRequest(url: string, id: string): RequestDecision {
  let parsed: URL
  try { parsed = new URL(url) } catch { return { allow: false, reason: 'URL inválida' } }
  switch (parsed.protocol) {
    case `${LOCAL_PAGE_SCHEME}:`:
      return isOwn(url, id) ? { allow: true } : { allow: false, reason: 'endereço de outra prévia' }
    case 'file:':
      return { allow: false, reason: 'arquivo fora da prévia' }
    case 'https:':
    case 'wss:':
      return isLocalHost(parsed.hostname) ? { allow: false, reason: 'endereço da máquina ou da rede local' } : { allow: true }
    case 'data:':
    case 'blob:':
    case 'about:':
    case 'chrome-error:':
      return { allow: true }
    case 'http:':
    case 'ws:':
      return { allow: false, reason: 'sem criptografia (use https)' }
    default:
      return { allow: false, reason: `protocolo ${parsed.protocol} não permitido` }
  }
}

/** Chromium's PDF viewer: a component extension with this fixed id. */
const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'
/** The browser's own shared scripts and styles, which the viewer's document uses. */
const PDF_VIEWER_SHARED = 'chrome://resources/'

/** Whether the document the preview `id` last loaded (`PdfViewerRequest.page`) is a PDF of its own folder. */
export function isPdfPage(page: string, id: string): boolean {
  return isOwn(page, id) && isPdfPath(page.split(/[?#]/, 1)[0]!)
}

/** One request as the PDF rule reads it. */
export interface PdfViewerRequest {
  url: string
  /** Electron's `resourceType`. */
  resourceType: string
  /**
   * The document the top level last loaded. Never the frame's present address: a web page writes its own with
   * `history.pushState`, and would pass for a PDF.
   */
  page: string
  /** The address of the frame that asks, when there is one. */
  frame: string | undefined
}

/** Whether a request refused by `decideRequest` is the PDF viewer at work in the preview `id`, whose page is itself a PDF. */
export function decidePdfViewer(r: PdfViewerRequest, id: string): boolean {
  if (!isPdfPage(r.page, id)) return false
  if (r.resourceType === 'mainFrame') return false
  if (r.resourceType === 'subFrame') return r.url === `${PDF_VIEWER}index.html`
  return r.frame !== undefined && r.frame.startsWith(PDF_VIEWER) && (r.url.startsWith(PDF_VIEWER) || r.url.startsWith(PDF_VIEWER_SHARED))
}

export type NavigationDecision =
  | { kind: 'allow' }
  /** Leaves for the system browser; nothing navigates in the preview. */
  | { kind: 'external'; url: string }
  | { kind: 'block'; reason: string }

/** The page `id` (top level) wants to go to `url`: a click, a redirect, `location=`, a `window.open`. */
export function decideNavigation(url: string, id: string): NavigationDecision {
  let parsed: URL
  try { parsed = new URL(url) } catch { return { kind: 'block', reason: 'URL inválida' } }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return { kind: 'external', url: parsed.href }
  if (parsed.href === 'about:blank' || isOwn(url, id)) return { kind: 'allow' }
  const d = decideRequest(url, id)
  return { kind: 'block', reason: d.allow ? `protocolo ${parsed.protocol} não permitido` : d.reason }
}

// ---------- the system browser ----------
// A page cannot send the person's own browser (outside the sandbox, with her cookies) anywhere by itself: an external link
// opens only right after her own click, tap or key press in the page, once per press, a few times a minute at most, and
// never to this machine or its network (judged by the address too: app/main/preview-egress.ts).

/** How long after the person's press in the page (main sees it as an input event of the guest) a link may still leave. */
export const EXTERNAL_GESTURE_MS = 2_000
/** At most EXTERNAL_RATE_MAX external opens per preview in any EXTERNAL_RATE_WINDOW_MS. */
export const EXTERNAL_RATE_MAX = 5
export const EXTERNAL_RATE_WINDOW_MS = 60_000

/** The input events that count as the person's press (a move or a wheel does not). */
export function isGestureInput(type: string): boolean {
  return type === 'mouseDown' || type === 'keyDown' || type === 'rawKeyDown' || type === 'touchStart' || type === 'gestureTap'
}

/** One preview's record: its last press, the press already used by an open, and its recent opens. */
export interface ExternalGate { lastGesture: number; usedGesture: number; opens: number[] }

export function newExternalGate(): ExternalGate {
  return { lastGesture: Number.NEGATIVE_INFINITY, usedGesture: Number.NEGATIVE_INFINITY, opens: [] }
}

export const EXTERNAL_NO_GESTURE = 'aberto sem clique ou tecla da pessoa na página'
export const EXTERNAL_TOO_MANY = 'aberturas demais em pouco tempo'

/** Whether an external open may go now: undefined when it may (the press is then used up), else why not. */
export function passExternalGate(gate: ExternalGate, now: number): string | undefined {
  if (!(now - gate.lastGesture <= EXTERNAL_GESTURE_MS) || gate.usedGesture === gate.lastGesture) return EXTERNAL_NO_GESTURE
  gate.opens = gate.opens.filter(t => now - t < EXTERNAL_RATE_WINDOW_MS)
  if (gate.opens.length >= EXTERNAL_RATE_MAX) return EXTERNAL_TOO_MANY
  gate.usedGesture = gate.lastGesture
  gate.opens.push(now)
  return undefined
}

/** Partition names of the previews: in memory (no `persist:`), one per pane, nothing shared with the app's session. */
export const PREVIEW_PARTITION_PREFIX = 'htmlprev-'

export function isPreviewPartition(name: unknown): name is string {
  return typeof name === 'string' && /^htmlprev-[A-Za-z0-9_-]{1,80}$/.test(name)
}

// ---------- what the person sees ----------

/** What the page merely did not get. It is not a block: the strip does not count it. */
const NOT_BLOCKS: ReadonlySet<Refusal> = new Set(['not-found', 'method', 'range', 'aborted'])

/** Whether a refusal of the handler is a rule at work, to be counted as blocked. */
export function isBlock(reason: Refusal): boolean {
  return !NOT_BLOCKS.has(reason)
}

/** A refused address as the person reads it: a path in the page's folder for an internal one, and never an internal id. */
export function shownAddress(url: string, id: string): string {
  let shown = url
  if (isOwn(url, id)) {
    shown = url.slice(`${LOCAL_PAGE_SCHEME}://${id}/`.length)
    try { shown = decodeURIComponent(shown) } catch { /* a bad escape: shown as it came */ }
  }
  shown = shown.replace(/tether-file:\/\/[^/?#]*\/?/gi, '')
  return (id === '' ? shown : shown.replaceAll(id, '…')).slice(0, 300)
}

/**
 * What Chromium refused on its own, before any request (so neither webRequest nor the handler saw it), read from the line it
 * logs: a `file:` address, and what the page's policy does not allow (`http:`, `ws:`, `wss:`, `<object>`). The page can write
 * such a line itself, so main lists and counts these apart, as told by the page, never among its own refusals.
 */
export function consoleBlock(message: string, id: string): { url: string; reason: string } | undefined {
  const local = /^Not allowed to load local resource: (\S+)$/.exec(message)
  if (local) return { url: local[1]!, reason: 'arquivo fora da prévia' }
  const csp = /^(?:Loading the [\w ]+|Connecting to|Refused to load (?:the )?[\w ]+(?: from)?) '([^']+)' violates the following Content Security Policy directive/.exec(message)
  if (!csp) return undefined
  const url = csp[1]!
  const d = decideRequest(url, id)
  if (!d.allow) return { url, reason: d.reason }
  return { url, reason: /^wss:/i.test(url) ? 'WebSocket não permitido' : 'não permitido na prévia' }
}

const useOthers = (path: string): string => isPdfPath(path) ? 'Use "Abrir no programa do sistema".' : 'Use "Abrir no navegador" ou "Ver código".'

/** Why the folder of `path` did not open. */
export function folderProblem(reason: Refusal, path: string): PreviewProblem {
  const pdf = isPdfPath(path)
  const refused = (text: string): PreviewProblem => ({
    kind: 'refused', title: 'Esta pasta não abre na prévia',
    text: `${pdf ? text.replace('A página está', 'O PDF está').replace('daria a ela', 'daria a ele').replace('Mova a página', 'Mova o PDF') : text} ${useOthers(path)}`,
  })
  switch (reason) {
    case 'not-found':
    case 'not-folder':
      return { kind: 'missing', title: 'Arquivo não encontrado', text: path }
    case 'drive-root':
      return refused('A página está na raiz do disco, e a prévia daria a ela acesso ao disco inteiro. Mova a página para uma pasta própria.')
    case 'home':
      return refused('A página está na sua pasta de usuário, ou acima dela, e a prévia daria a ela acesso aos seus arquivos. Mova a página para uma pasta própria.')
    case 'network':
      return refused('A página está em uma pasta de rede. A prévia só abre pastas deste computador.')
    case 'unverified':
      return refused('O tether não conseguiu confirmar onde a pasta fica neste computador, e sem isso não pode proteger os seus outros arquivos.')
    default:
      return refused(`Motivo: ${REFUSAL_TEXT[reason]}.`)
  }
}

/** Why the page file itself did not open, in a folder that did. */
export function pageProblem(reason: Refusal, path: string): PreviewProblem {
  if (reason === 'not-found') return { kind: 'missing', title: 'Arquivo não encontrado', text: path }
  return { kind: 'refused', title: isPdfPath(path) ? 'Este PDF não abre na prévia' : 'Esta página não abre na prévia', text: `Motivo: ${REFUSAL_TEXT[reason]}. ${useOthers(path)}` }
}
