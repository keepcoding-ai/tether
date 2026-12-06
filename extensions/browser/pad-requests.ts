// What the agents' tabs ask of the person, fed to the pad's requests strip and queue (the mold's setRequests; modelo das
// pranchetas de gestão, item 4), and the one line an agent's group says about itself. Only what no agent solves alone comes up:
// a login (WebAskUser with kind "login"), a page's dialog on a tab she holds (a confirmation), any other help request. The same
// site asked by several agents is one ask: the tabs share one partition (session.ts), so she logs in once for all of them.
// No DOM: the unit tests run these as they are.
import type { PadRequest, RequestKind } from '../../app/renderer/resource-pad-rules.ts'
import { countWord } from '../../app/renderer/resource-pad-rules.ts'
import { hostOf } from './pad-rules.ts'
import { isPersonOwned } from './tab-rules.ts'

export const BROWSER_REQUEST_KINDS: readonly RequestKind[] = [
  { id: 'login', label: ['login', 'logins'], title: 'Logins', act: 'Entrar', actMerged: 'Entrar uma vez', batch: 'Abrir todos' },
  { id: 'confirm', label: ['confirmação', 'confirmações'], title: 'Confirmações', act: 'Ver', batch: 'Recusar todas' },
  { id: 'help', label: ['pedido de ajuda', 'pedidos de ajuda'], title: 'Ajuda', act: 'Ver' },
]

/** One tab as the requests need it: its open help request and the page's dialog waiting for her, if any. */
export interface AskingTab {
  tabId: string
  ownerSlotId: string
  title: string
  url: string
  ask?: { kind: 'login' | 'other'; message: string }
  dialog?: { message: string }
}

const ASK_PREFIX = 'ask:'
const DIALOG_PREFIX = 'dlg:'
export const askRequestId = (tabId: string): string => `${ASK_PREFIX}${tabId}`
export const dialogRequestId = (tabId: string): string => `${DIALOG_PREFIX}${tabId}`
/** The tab a request id is about. */
export function tabIdOfRequest(id: string): string | undefined {
  if (id.startsWith(ASK_PREFIX)) return id.slice(ASK_PREFIX.length)
  if (id.startsWith(DIALOG_PREFIX)) return id.slice(DIALOG_PREFIX.length)
  return undefined
}

/** A line of at most `max` characters (a message may have several). */
const line = (s: string, max = 90): string => {
  const flat = s.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

/**
 * The requests of the agents' tabs, in the order the tabs are given: a login keyed by its site (several agents asking the same
 * host merge into one row), a page dialog as a confirmation, any other help request. The person's own tabs ask nothing.
 */
export function browserRequests(tabs: readonly AskingTab[]): PadRequest[] {
  const out: PadRequest[] = []
  for (const t of tabs) {
    if (isPersonOwned(t.ownerSlotId)) continue
    const host = hostOf(t.url)
    if (t.ask?.kind === 'login') {
      out.push({ id: askRequestId(t.tabId), kind: 'login', owner: t.ownerSlotId, title: host || t.title || 'Guia', ...(t.ask.message ? { sub: line(t.ask.message) } : {}), ...(host ? { key: `login:${host}` } : {}) })
    } else if (t.ask) {
      out.push({ id: askRequestId(t.tabId), kind: 'help', owner: t.ownerSlotId, title: line(t.ask.message) || t.title || host || 'Guia', ...(host ? { sub: host } : {}) })
    }
    if (t.dialog) out.push({ id: dialogRequestId(t.tabId), kind: 'confirm', owner: t.ownerSlotId, title: line(t.dialog.message) || 'Aviso da página', ...(host ? { sub: host } : {}) })
  }
  return out
}

/** The row's badge for what its tab asks: "login", "confirmar", "pede ajuda"; '' for none. */
export function askBadge(t: Pick<AskingTab, 'ask' | 'dialog'>): string {
  if (t.ask?.kind === 'login') return 'login'
  if (t.dialog) return 'confirmar'
  return t.ask ? 'pede ajuda' : ''
}

/** What an agent's group asks of her, by kind. */
export interface GroupAsks { login: number; confirm: number; help: number }
export const noAsks = (): GroupAsks => ({ login: 0, confirm: 0, help: 0 })
export function countAsk(a: GroupAsks, t: Pick<AskingTab, 'ask' | 'dialog'>): void {
  if (t.ask?.kind === 'login') a.login++
  else if (t.ask) a.help++
  if (t.dialog) a.confirm++
}

/**
 * The group's one line after its number: what it waits for from her first ("⚠ 2 logins · confirmar", "esperando você"), else
 * what the agent does now ("lendo electronjs.org"), else nothing.
 */
export function groupSummaryText(asks: GroupAsks, doing: string | undefined): string {
  const parts: string[] = []
  if (asks.login > 0) parts.push(countWord(asks.login, ['login', 'logins']))
  if (asks.confirm > 0) parts.push('confirmar')
  if (parts.length > 0) return `⚠ ${parts.join(' · ')}`
  if (asks.help > 0) return 'esperando você'
  return doing ?? ''
}
