// The menu of an agent's name, wherever the name shows: the way to its pane (go, peek), its identity rows (the core's) and the link.
// Pure (no DOM): the words, the icons and the entries live here, each caller gives its own row ids and runs.
import type { ContextMenuRow } from './ext-api.ts'

export const AGENT_NAME_TEXT = {
  goTab: 'Ir para a guia',
  peekTab: 'Espiar',
  copyLink: 'Copiar link',
  goHint: 'Clique',
  peekHint: 'Alt+clique',
  /** The tooltip of the name says both gestures; the menu has both rows with their hints. */
  nameTip: 'Clique: ir para a guia · Alt+clique ou botão direito: espiar',
  /** An agent with no pane has no tab to go to: the click peeks. */
  nameTipNoDesk: 'Sem mesa. Clique ou botão direito: espiar',
} as const

/** An entry of the menu: an act (`id`; `identity` stands for the core's identity rows), a line of information, or a separator. */
export type AgentNameEntry =
  | { heading: string }
  | 'sep'
  | { id: 'go' | 'peek' | 'identity' | 'copy'; icon: string; label: string; hint?: string }

/** The way to an agent. `noDesk`: it has no pane, so the click is the peek. */
export const goRows = (noDesk = false): AgentNameEntry[] => noDesk
  ? [{ id: 'peek', icon: 'eye', label: AGENT_NAME_TEXT.peekTab, hint: AGENT_NAME_TEXT.goHint }, { id: 'identity', icon: 'tag', label: '' }]
  : [
    { id: 'go', icon: 'arrow-square-out', label: AGENT_NAME_TEXT.goTab, hint: AGENT_NAME_TEXT.goHint },
    { id: 'peek', icon: 'eye', label: AGENT_NAME_TEXT.peekTab, hint: AGENT_NAME_TEXT.peekHint },
    // The identity block (Renomear…, Emblema…, Cor…) is the core's: the caller swaps this row for its rows (`identityMenu`).
    { id: 'identity', icon: 'tag', label: '' },
  ]

/** The menu of a plain agent name: only the way to its pane and the link. */
export function agentNameMenu(name: string, noDesk = false): AgentNameEntry[] {
  return [{ heading: name }, ...goRows(noDesk), 'sep', { id: 'copy', icon: 'copy', label: AGENT_NAME_TEXT.copyLink }]
}

type RowAct = 'go' | 'peek' | 'copy'

/** The plain name's menu as rows ready to show. With `noDesk` there is no "go" row, so its id and run go unused. */
export function agentNameRows(o: {
  name: string
  noDesk?: boolean
  ids: Record<RowAct, string>
  run: Record<RowAct, () => void>
  identity: () => ContextMenuRow[]
}): ContextMenuRow[] {
  return agentNameMenu(o.name, o.noDesk).flatMap((e): ContextMenuRow[] =>
    e === 'sep' || 'heading' in e ? [e]
      : e.id === 'identity' ? o.identity()
        : [{ id: o.ids[e.id], icon: e.icon, label: e.label, run: o.run[e.id], ...(e.hint ? { hint: e.hint } : {}) }])
}
