// The pure rules of the file tabs (a page of a folder of this computer, design "tether-browser-file"): whose session a folder
// belongs to, what the folder's session lets through, where a file tab's page may go, and what the pane says when there is no
// page to show. No Electron, no disk.
import { LOCAL_PAGE_SCHEME } from '../../app/main/local-page/address.ts'
import { REFUSAL_TEXT, type Refusal } from '../../app/main/local-page/refusal.ts'
import { isPersonOwned, isWebUrl, type TabProblem } from './tab-rules.ts'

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
 * Where a main-frame navigation of a file tab goes: on in the tab (an address of its folder), to a new web tab of the same
 * owner (a web address, and only right after the person's own press in the page: the caller checks it), or nowhere.
 */
export function fileNavigation(url: string, id: string): 'stay' | 'web-tab' | 'refuse' {
  if (isOwnAddress(url, id)) return 'stay'
  return isWebUrl(url) ? 'web-tab' : 'refuse'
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
