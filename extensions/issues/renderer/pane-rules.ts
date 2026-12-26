// The tab's pure rules: which issue a pane holds, what is saved in its params, and the words of the states in which the tab has no
// issue to show (reading, gone, broken file, tetherd away). No DOM, no clock, no requests; the shell draws what these say.
import { ISSUE_PREFIX } from '../manifest.ts'
import { issueTitled } from '../words.ts'
import { MOVING, TRAVEL } from './travel-rules.ts'
import type { DocState } from './client.ts'

/** What a tab saves of itself: the issue, the folded sections and the plan's open milestones. Nothing else: the issue is read again. */
export interface SavedFolds { [key: string]: boolean }

export const issuePaneId = (issue: string): string => `${ISSUE_PREFIX}${issue}`

/** The issue of a pane: from its saved params, else from its id (`issue:<id>`). */
export function issueIdOf(params: unknown, paneId: string): string | undefined {
  const saved = (params as { issueId?: unknown } | null | undefined)?.issueId
  if (typeof saved === 'string' && saved !== '') return saved
  return paneId.startsWith(ISSUE_PREFIX) && paneId.length > ISSUE_PREFIX.length ? paneId.slice(ISSUE_PREFIX.length) : undefined
}

export const issueParams = (issue: string): Record<string, unknown> => ({ issueId: issue })

/** The tab's title: "#16 Título" (the number first, so a cut takes the end of the title); "Issue" while it has not been read. */
export const paneTitle = (title: string | undefined, number?: number): string => {
  const t = title?.trim() || 'Issue'
  return number === undefined ? t : issueTitled({ number, title: t })
}

/** The folds a pane restored from its params; anything that is not a map of booleans is dropped. */
export function foldsOf(raw: unknown): SavedFolds {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'boolean')) as SavedFolds
}

export type NoticeKind = 'loading' | 'moving' | 'gone' | 'broken' | 'failed' | 'offline'

/** What the tab says about the state of its reading: the cause, the next step, and whether it stands in the place of the issue. */
export interface Notice {
  kind: NoticeKind
  text: string
  next: string
  /** "Tentar de novo" reads the issue again. */
  retry: boolean
  /** There is no issue to show behind it. */
  blocks: boolean
}

/** The notice of a document's state, or none when the issue reads fine. Cause and next step are always in the words. */
export function noticeOf(issue: string, state: DocState): Notice | undefined {
  const has = state.doc !== undefined
  if (state.status === 'gone') {
    return { kind: 'gone', text: `Esta issue (${issue}) não existe mais: foi apagada ou o endereço está errado.`, next: 'Feche esta guia, ou abra outra issue pelo +.', retry: false, blocks: true }
  }
  if (state.offline) {
    return {
      kind: 'offline', blocks: !has, retry: true,
      text: `Sem conexão com o tetherd${has ? '; o que está na tela pode estar velho' : ''}.`,
      next: 'A leitura volta sozinha quando ele voltar; se quiser, tente de novo agora.',
    }
  }
  // Read again by itself when the issues open (travel-watch.ts): nothing failed, and there is nothing for her to do.
  if (state.status === 'failed' && state.error?.code === MOVING) return { kind: 'moving', blocks: !has, retry: false, text: TRAVEL.tab, next: TRAVEL.tabNext }
  if (state.status === 'failed') {
    const broken = state.error?.code === 'broken-file'
    return {
      kind: broken ? 'broken' : 'failed', blocks: !has, retry: true,
      text: state.error?.message || `Não consegui ler a issue (${issue}).`,
      next: broken
        ? 'Confira o arquivo da issue na pasta issues/ da casa do tether, ou peça ao agente dono que o conserte; depois tente de novo.'
        : 'Tente de novo; se persistir, olhe o log do tetherd.',
    }
  }
  if (state.status === 'loading' && !has) return { kind: 'loading', text: 'Lendo a issue…', next: '', retry: false, blocks: true }
  return undefined
}
