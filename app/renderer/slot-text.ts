// How a slot is named and described where its pane shows it (the status bar, the overlays, the tab). Pure (no DOM, unit-tested).
import { agentTable } from './agent-ui.ts'
import { PANE_MARK_TEXT } from '../shared/pane-state.ts'
import { slotTitle } from '../shared/agent-info.ts'
import type { SlotKind, SlotState, SlotStatus } from '../../src/daemon/protocol.ts'

export const KIND_LABEL: Record<SlotKind, string> = agentTable('Shell', ui => ui.label, n => n)
export const STATUS_LABEL: Record<SlotStatus, string> = {
  running: 'rodando',
  queued: 'na fila',
  starting: 'iniciando…',
  exited: PANE_MARK_TEXT.ended,
  unconfirmed: 'não confirmado',
  error: 'erro',
}

/** The unsafe marker (tab and header): the launch carries --dangerously-skip-permissions. */
export const UNSAFE_LABEL = 'sem restrições'
export const UNSAFE_TOOLTIP = 'Sem restrições: o Claude age sem pedir confirmação (--dangerously-skip-permissions).'

/** The status bar's profile text: the profile's name, or what its absence means. */
export const NO_PROFILE_LABEL = 'sem perfil'

/**
 * The status the panel shows. The daemon reports a slot whose binding was inferred (not confirmed by the
 * agent) as `exited`; starting it is refused until the user chooses, so the panel treats it as `unconfirmed`.
 */
export function effectiveStatus(s: SlotState): SlotStatus {
  if (s.status === 'exited' && s.binding && !s.binding.confirmed) return 'unconfirmed'
  return s.status
}

/**
 * Text shown in the tab (next to the agent's icon): the slot name (chosen by the user: tab rename, CLI --name),
 * else the session title (set by the agent), else the folder name.
 */
export function panelTitle(s: SlotState): string {
  return slotTitle(s)
}

export function panelTooltip(s: SlotState): string {
  const lines = [panelTitle(s), `${KIND_LABEL[s.kind]} · ${STATUS_LABEL[effectiveStatus(s)]}`, `Pasta: ${s.cwd}`, `Slot: ${s.slotId}`]
  if (s.name && s.title) lines.push(`Título: ${s.title}`)
  if (!s.profileName && !s.profileId) lines.push(`Perfil: ${NO_PROFILE_LABEL}`)
  if (s.profileName) lines.push(`Perfil: ${s.profileName}`)
  else if (s.profileId) lines.push(`Perfil: ${s.profileId} (apagado)`)
  if (s.unsafe) lines.push(UNSAFE_TOOLTIP)
  if (s.restarting) lines.push('Reiniciando com o novo perfil…')
  if (s.binding?.sessionId) lines.push(`Sessão: ${s.binding.sessionId}`)
  if (s.error) lines.push(`Erro: ${s.error.message}`)
  return lines.join('\n')
}
