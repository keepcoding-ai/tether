// What a pane says when its guide came by sync and its conversation stayed on the machine it came from
// (SlotState.conversationElsewhere): the conversation never travels. Pure: no DOM, no daemon.
import type { SlotState } from '../../src/daemon/protocol.ts'

export interface ElsewhereNotice {
  /** The hibernated card. */
  asleep: string
  /** The card of a pane with no process. */
  exited: string
  /** The strip over a running pane. */
  running: string
  /** What the wake/start button does. */
  start: string
}

/** Undefined: nothing to warn about. A shell never warns. */
export function elsewhereNotice(s: SlotState): ElsewhereNotice | undefined {
  if (!s.conversationElsewhere || s.kind === 'shell') return undefined
  const stayed = 'A conversa desta guia ficou na outra máquina'
  return {
    asleep: `${stayed} e não veio para cá.`,
    exited: `Nenhum processo neste painel. ${stayed} e não veio para cá.`,
    running: `${stayed}. Aqui é uma conversa nova.`,
    start: 'Abre uma conversa nova nesta pasta.',
  }
}
