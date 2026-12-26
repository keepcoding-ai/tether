// A closed session (it ended and has no pane) as an agent acts on it, by its id: reopened on a desk, or forgotten. The app's own
// gestures of the "Sessões" menu, on the same seams; nothing comes to the front and no desk is switched.
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import { inputOf, textOf, type AgentInput } from '../command-input.ts'

export interface ClosedSessionsUi {
  desks: Pick<TetherUi['desks'], 'list' | 'tree'>
  sessions: Pick<TetherUi['sessions'], 'closed' | 'reopen' | 'forget'>
}

const SESSION = { type: 'string', minLength: 1, description: 'The session: its slot id, as command.sessions.search gives it.' }

export const REOPEN_INPUT = inputOf(['session', 'desk'], { session: SESSION, desk: { type: 'string', minLength: 1, description: 'The id of the desk its pane is born on.' } })
export const REOPEN_TARGETS = { session: 'pane', desk: 'desk' } as const
export const FORGET_INPUT = inputOf(['session'], { session: SESSION, confirm: { type: 'boolean', description: 'true: you are sure. Without it nothing is done.' } })
export const FORGET_TARGETS = { session: 'pane' } as const

const NOT_CLOSED = 'Nothing was done: there is no closed session with this id. One that has a pane, or still runs, is not closed.'

/** Resuming such a conversation is a choice only the person has, in the pane; a being can start a new one, or try a failed start again. */
const NOT_STARTED = 'Its pane is on the desk, but it is stopped: the tether is not sure which conversation is its own, or its last start failed. '
  + 'The person can choose in the pane. You can start a new conversation in it, leaving the old one behind, with agents.restart (guia: this session, fresh: true); '
  + 'after a failed start, agents.wake (guia: this session) tries again with the same conversation, and refuses when that needs a choice.'

/**
 * `started`: the start was asked for, not that it worked. The app asks for it only when the pane it opened is of a process that
 * `exited`; the tree still says so here, for the answer of tetherd comes later.
 */
export const reopenAct = (ui: ClosedSessionsUi) => (input: AgentInput): unknown => {
  const session = textOf(input, 'session'), desk = textOf(input, 'desk')
  if (!ui.desks.list().some(d => d.id === desk)) throw new Error(`Nothing was done: there is no desk "${desk}".`)
  if (!ui.sessions.reopen(session, desk)) throw new Error(NOT_CLOSED)
  const started = ui.desks.tree().desks.some(d => d.panes.some(p => p.id === session && p.exited === true))
  return { session, desk, started, ...(started ? {} : { note: NOT_STARTED }) }
}

export const forgetAct = (ui: ClosedSessionsUi) => async (input: AgentInput): Promise<unknown> => {
  const session = textOf(input, 'session')
  const name = ui.sessions.closed().find(s => s.slotId === session)?.name
  if (input.confirm !== true) throw new Error('Nothing was done: the session would be forgotten and could not be reopened. If that is what you want, repeat it with confirm: true.')
  const refused = await ui.sessions.forget(session)
  if (refused !== undefined) throw new Error(`Nothing was done: ${refused}`)
  return { forgotten: session, ...(name !== undefined ? { name } : {}) }
}
