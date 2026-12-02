// The pure rules of the file tabs (a page of a folder of this computer, design "tether-browser-file"): whose session a folder
// belongs to, what the folder's session lets through, where a file tab's page may go, and what the pane says when there is no
// page to show. No Electron, no disk.
import { LOCAL_PAGE_SCHEME } from '../../app/main/local-page/address.ts'
import { REFUSAL_TEXT, type Refusal } from '../../app/main/local-page/refusal.ts'
import { isFileUrl, isPersonOwned, type TabProblem } from './tab-rules.ts'

/**
 * Whose session a folder opens in: the person's tabs share one per folder; an agent's go by its profile (its slot when it has
 * none), so no agent ever shares the person's, and two profiles never share one.
 */
export function ownerKeyOf(ownerSlotId: string, profile?: string): string {
  if (isPersonOwned(ownerSlotId)) return 'person'
  return profile ? `profile:${profile}` : `slot:${ownerSlotId}`
}

/** Whether `url` is an address of the folder `id` (its own origin, exactly: no other id that begins the same). */
export function isOwnAddress(url: string, id: string): boolean {
  if (id === '') return false
  const m = /^tether-file:\/\/([^/?#]*)/i.exec(url)
  return m !== null && m[1] === id && url.startsWith(`${LOCAL_PAGE_SCHEME}://`)
}

/**
 * What the folder's session lets through (its webRequest): its own addresses, `data:`, a `blob:` of its own origin (or of an
 * opaque one), the blank page and Chromium's error page. Every other request is cancelled: no internet, no local network, no
 * `file:`, no other folder.
 */
export function fileRequestAllowed(url: string, id: string): boolean {
  if (isOwnAddress(url, id)) return true
  if (/^data:/i.test(url)) return true
  if (url.startsWith(`blob:${LOCAL_PAGE_SCHEME}://${id}/`) || url.startsWith('blob:null/')) return id !== ''
  return url === 'about:blank' || /^about:srcdoc$/.test(url) || url.startsWith('chrome-error:')
}

/**
 * Where a main-frame navigation of a file tab goes: on in the tab (an address of its folder) or nowhere. The owner's rule, with no
 * exception: a file page never has internet, not even with the person's press in it, so a web address is refused like any other
 * (the tab stays on its page; the person or the agent opens the web in a web tab of their own).
 */
export function fileNavigation(url: string, id: string): 'stay' | 'refuse' {
  return isOwnAddress(url, id) ? 'stay' : 'refuse'
}

/** A popup of a file tab: a new tab of the same folder, or nothing. */
export function filePopup(url: string, id: string): 'file-tab' | 'refuse' {
  return isOwnAddress(url, id) ? 'file-tab' : 'refuse'
}

const REFUSED_FOLDER = 'Esta pasta não abre no navegador'
const REFUSED_PAGE = 'Esta página não abre no navegador'

/** Why the folder of the page `path` did not open. */
export function folderProblem(reason: Refusal, path: string): TabProblem {
  const refused = (text: string): TabProblem => ({ kind: 'refused', title: REFUSED_FOLDER, text })
  switch (reason) {
    case 'not-found':
    case 'not-folder':
      return { kind: 'missing', title: 'Arquivo não encontrado', text: path }
    case 'drive-root':
      return refused('A página está na raiz do disco, e abri-la daria a ela acesso ao disco inteiro. Mova a página para uma pasta própria.')
    case 'home':
      return refused('A página está na sua pasta de usuário, ou numa pasta acima dela, e abri-la daria a ela acesso aos seus arquivos. Mova a página para uma pasta própria.')
    case 'network':
      return refused('A página está numa pasta de rede. O navegador do tether só abre pastas deste computador.')
    case 'unverified':
      return refused('O tether não conseguiu confirmar onde a pasta fica neste computador, e sem isso não pode proteger os seus outros arquivos.')
    default:
      return refused(`Motivo: ${REFUSAL_TEXT[reason]}.`)
  }
}

/** Why the page `path` itself did not open, in a folder that did. */
export function pageProblem(reason: Refusal, path: string): TabProblem {
  if (reason === 'not-found' || reason === 'not-file') return { kind: 'missing', title: 'Arquivo não encontrado', text: path }
  return { kind: 'refused', title: REFUSED_PAGE, text: `Motivo: ${REFUSAL_TEXT[reason]}.` }
}

/** A page that failed for another reason (Chromium's code). */
export function failedProblem(description: string, code: number): TabProblem {
  return { kind: 'failed', title: 'Não foi possível abrir a página', text: `${description} (${code})` }
}

const MAX_REWRITE_DEPTH = 64

/**
 * What an agent reads of a file tab through the gate (gate.ts): every internal address of the folder `id` found in the strings of
 * `value` becomes the page's real `file:` address (`toFile`, or `fallback` when the address names no path). A copy is made only
 * where something changed. KNOWN LIMIT (decided for step 2a): the gate applies it to the target's info, to the events outside
 * Runtime, Log and DOM, and to the answers of `Page.getFrameTree` and a page's `Target.getTargetInfo`
 * (`Page.getNavigationHistory` is not on the gate's page list). Runtime, DOM and whatever the page itself writes (its own `location.href` printed in the page) may
 * still carry `tether-file://`.
 */
export function rewriteAddresses(value: unknown, id: string, toFile: (internal: string) => string | undefined, fallback: string): unknown {
  if (id === '' || !/^[A-Za-z0-9-]+$/.test(id)) return value
  const re = new RegExp(`tether-file://${id}(?=[/?#]|$|[^A-Za-z0-9-])[^\\s"'<>\`]*`, 'gi')
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') {
      if (!v.toLowerCase().includes('tether-file://')) return v
      re.lastIndex = 0
      return v.replace(re, m => toFile(m) ?? fallback)
    }
    if (!v || typeof v !== 'object' || depth > MAX_REWRITE_DEPTH) return v
    if (Array.isArray(v)) {
      let out: unknown[] | undefined
      v.forEach((x, i) => { const y = walk(x, depth + 1); if (y !== x) { out ??= [...v]; out[i] = y } })
      return out ?? v
    }
    const o = v as Record<string, unknown>
    let out: Record<string, unknown> | undefined
    for (const k of Object.keys(o)) {
      const x = o[k]
      const y = walk(x, depth + 1)
      if (y !== x) { out ??= { ...o }; out[k] = y }
    }
    return out ?? v
  }
  return walk(value, 0)
}

/** Events whose addresses stay as Chromium wrote them (the known limit of `rewriteAddresses`). */
const UNREWRITTEN_DOMAINS = new Set(['Runtime', 'Log', 'DOM'])
export const rewritesEvent = (method: string): boolean => !UNREWRITTEN_DOMAINS.has(method.slice(0, method.indexOf('.')))

/**
 * An agent's `Page.navigate` (gate.ts), as far as file pages go (design B of step 2a): a file tab goes on only to pages of its own
 * folder (`addressOf` gives the internal address, undefined outside it); a web tab never turns into a file tab (a page never
 * changes session: the agent opens a new tab with `Target.createTarget`). Anything else is the web's to judge (`web`).
 */
export function agentNavigation(tabKind: 'web' | 'file', url: unknown, addressOf: (url: string) => string | undefined):
  { go: 'web' } | { go: 'file'; address: string } | { go: 'refuse'; why: string } {
  const file = isFileUrl(url)
  if (tabKind === 'web') {
    return file ? { go: 'refuse', why: 'a page of a folder of this computer opens only in a new tab (Target.createTarget with its file: address), never in a web tab.' } : { go: 'web' }
  }
  const address = file ? addressOf(url) : undefined
  return address !== undefined ? { go: 'file', address }
    : { go: 'refuse', why: 'this tab shows a page of a folder of this computer and goes only to pages of that folder; open any other address in a new tab.' }
}
