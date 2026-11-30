// What the tab of a `web` pane shows and does (PaneType.tab): data and actions only, the core draws it. Pure (no DOM, unit-tested).
import type { PaneTabMark, PaneTabPane, PaneTabSpec, PaneTabView } from '../../../app/renderer/ext-api.ts'
import { WEB_PANE_PREFIX } from '../manifest.ts'
import { LOADING, ownerChip, PERSON_NAME, PERSON_TITLE, shortName } from '../rules.ts'
import { isPersonOwned } from '../tab-rules.ts'

/** The title of a tab that has none yet. */
export const WEB_TAB_TITLE = 'Guia'
export const ACTING = 'O agente está agindo'
const AGENT_PREFIX = 'Agente: '

/** What the pane knows of its page. */
export interface WebTabPage {
  /** Absent while nothing is saved for the pane. */
  tabId?: string | undefined
  ownerSlotId?: string | undefined
  title?: string | undefined
  url?: string | undefined
  favicon?: string | undefined
  activity: 'loading' | 'agent' | 'idle'
}

export interface WebTabHost {
  /** undefined: the pane does not exist yet. */
  pageOf(paneId: string): WebTabPage | undefined
  /** undefined: no pane or slot shows this agent. */
  agentOf(slotId: string): { name: string; alive: boolean } | undefined
  /** The agent's engine (a slot kind); '' when unknown. */
  engineOf(slotId: string): string
  /** When a device afar last took a photo of the tab. */
  shotAt(tabId: string): number | undefined
  /** The × of a pane with a browser tab (it may ask). */
  closeTab(tabId: string): void
  /** The × of a pane without one. */
  closePane(paneId: string): void
}

/** The owner's mark: the person, or the agent with its tooltip ("Agente: ‹name›", "‹name› encerrado", or "Agente" when unknown). */
export function ownerMark(slotId: string, agent: { name: string; alive: boolean } | undefined, engine: string): PaneTabMark {
  if (isPersonOwned(slotId)) return { kind: 'person', name: PERSON_NAME, tip: PERSON_TITLE }
  const chip = ownerChip(agent)
  return {
    kind: 'owner', agent: slotId, name: shortName(agent?.name), engine,
    tip: agent && !chip.ended ? `${AGENT_PREFIX}${agent.name}` : chip.text,
    ...(chip.ended ? { ended: true } : {}),
  }
}

/** The owner's short text ("Sonda", "Sonda encerrado", "Você"), read back from its mark's tooltip (the test hook). */
export function ownerLabelOf(tip: string, person: boolean): string {
  if (person) return PERSON_NAME
  return tip.startsWith(AGENT_PREFIX) ? shortName(tip.slice(AGENT_PREFIX.length)) : tip
}

export function webTabView(pane: PaneTabPane, host: Omit<WebTabHost, 'closeTab' | 'closePane'>): PaneTabView {
  const page = host.pageOf(pane.id)
  const title = pane.title || WEB_TAB_TITLE
  // Before the pane exists, the owner is the one its layout keeps.
  const saved = pane.params.ownerSlotId
  const owner = page?.ownerSlotId ?? (typeof saved === 'string' && saved ? saved : undefined)
  const agent = owner ? host.agentOf(owner) : undefined
  const marks: PaneTabMark[] = []
  if (owner) marks.push(ownerMark(owner, agent, isPersonOwned(owner) ? '' : host.engineOf(owner)))
  const shotAt = host.shotAt(page?.tabId ?? pane.id.slice(WEB_PANE_PREFIX.length))
  if (shotAt !== undefined) marks.push({ kind: 'afar', afar: { shotAt } })
  const ownerLine = !owner ? '' : isPersonOwned(owner) ? PERSON_TITLE : `${AGENT_PREFIX}${agent?.name || 'agente'}`
  return {
    icon: 'globe-simple',
    ...(page?.favicon ? { image: page.favicon } : {}),
    title,
    tooltip: [page?.title || title, page?.url ?? '', ownerLine].filter(Boolean).join('\n'),
    ...(page?.activity === 'loading' ? { status: { kind: 'loading', tip: LOADING } as const }
      : page?.activity === 'agent' ? { status: { kind: 'acting', tip: ACTING } as const } : {}),
    marks,
  }
}

export function webTab(host: WebTabHost): PaneTabSpec {
  return {
    describe: pane => webTabView(pane, host),
    close: {
      label: 'Fechar guia',
      run: id => {
        const tabId = host.pageOf(id)?.tabId
        if (tabId) host.closeTab(tabId); else host.closePane(id)
      },
    },
  }
}
