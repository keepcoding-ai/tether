// Who conducts a Claude Code opened by the hands with a Soul agent present (src/agents/led-claude.ts): the organization's address
// and the agent's id, and the checks on them. Pure and free of node: the data of the derived agents (derived-data.ts), which the
// renderer imports, uses them too.
import { handsOrigin } from './hands-account.ts'

/** The agent of the hands extension that opens Claude Code conducted by one of the person's agents. */
export const LED_CLAUDE = 'led-claude'

/**
 * The person's "Permitir nesta sessão", as claude's own arg of one pane: the conductor uses the tether's tools (the MCP server
 * `tether`, src/daemon/door/types.ts DOOR_MCP_SERVER) without asking each time. Nothing else is allowed by it, and it is never
 * copied to another pane.
 */
export const TETHER_LICENSE = '--allowedTools=mcp__tether'

export interface LedBy {
  /** The organization's address, as the hands takes it after `-H`. */
  address: string
  /** The agent's id there, as the hands takes it after `-a`. */
  agentId: string
}

/** Every problem of who conducts, in Portuguese (empty = valid). The address is not repeated: it may carry a password. */
export function ledByProblems(by: { address?: unknown; agentId?: unknown }): string[] {
  const errors: string[] = []
  if (handsOrigin(by.address) === undefined) errors.push('o endereço da organização do agente não serve: use o endereço dela, começando com https://')
  const id = typeof by.agentId === 'string' ? by.agentId.trim() : ''
  if (!id) errors.push('falta dizer qual agente vai conduzir o Claude Code')
  // An id that starts with `-` would be read by the hands as an option of its own.
  else if (id.startsWith('-') || /[\u0000-\u001f\u007f]/.test(id)) errors.push(`o agente ${JSON.stringify(id)} não serve: o id de um agente não começa com "-" nem tem caracteres de controle`)
  return errors
}

/** `by` as it goes on the command line (the address as an origin); throws with the problems when it must not go. */
export function checkedLedBy(by: { address?: unknown; agentId?: unknown }): LedBy {
  const errors = ledByProblems(by)
  if (errors.length) throw new Error(errors.join('; '))
  return { address: handsOrigin(by.address)!, agentId: (by.agentId as string).trim() }
}
