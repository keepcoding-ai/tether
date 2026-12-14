// What the dialog "Nova issue" decides, as data: what goes in the request, the rows of each picker, who can be asked for a draft of the
// vision. No DOM, no clock, no requests: the dialog is new-issue.ts.
import type { PickItem } from '../../../app/renderer/ext-api.ts'
import { USER } from '../rules.ts'
import type { ArgsOf } from '../schema.ts'
import { NEW_ISSUE } from '../words.ts'
import type { ChannelInfo } from './channel-rules.ts'

/** What is known before the dialog opens: the fields start with it. */
export interface NewIssueGiven { title?: string | undefined; owner?: string | undefined; to?: string | undefined; channel?: string | undefined; workflow?: string | undefined }

/** What the dialog holds when the person creates. `vision`: as `VisionEdit.written` gives it; `asking`: she asked the owner for a draft. */
export interface NewIssueChoice { title: string; vision: string; asking: boolean; owner: string; to: string; channel: string; workflow: string }

export interface NewIssueAgent { id: string; name: string; kind: string; /** False: it is not running. */ alive?: boolean }

/** The value of the row that chooses nothing ("Ninguém", "Nenhum"). */
export const NOTHING = ''

export const titleOf = (typed: string): string => typed.replace(/\s+/g, ' ').trim()

/** The request: only what was chosen. The person is who an issue is for when nobody is named; a draft being asked leaves the vision for the owner to write. */
export function createArgs(c: NewIssueChoice): ArgsOf<'create'> {
  return {
    title: titleOf(c.title),
    ...(c.vision === '' || c.asking ? {} : { vision: c.vision }),
    ...(c.owner === NOTHING ? {} : { owner: c.owner }),
    ...(c.to === USER ? {} : { to: c.to }),
    ...(c.channel === NOTHING ? {} : { channel: c.channel }),
    ...(c.workflow === NOTHING ? {} : { workflow: c.workflow }),
  }
}

const isLive = (a: NewIssueAgent): boolean => a.alive !== false && a.kind !== 'shell'

export const agentName = (agents: readonly NewIssueAgent[], id: string): string => agents.find((a) => a.id === id)?.name ?? id

/** The owner's name when a draft can be asked of it: an agent, running. */
export const askable = (agents: readonly NewIssueAgent[], owner: string): string | undefined => agents.find((a) => a.id === owner && isLive(a))?.name

const now = (on: boolean): { detail: string } | Record<string, never> => (on ? { detail: 'atual' } : {})

/** Nobody (the owner) or the person (who it is for), then the live agents. */
export function agentRows(which: 'owner' | 'to', agents: readonly NewIssueAgent[], current: string): PickItem<string>[] {
  const first: PickItem<string> = which === 'owner' ? { value: NOTHING, label: NEW_ISSUE.nobody, ...now(current === NOTHING) } : { value: USER, label: 'Você', icon: 'user', ...now(current === USER) }
  return [first, ...agents.filter(isLive).map((a) => ({ value: a.id, label: a.name, engine: a.kind, letter: a.name.charAt(0).toUpperCase() || '?', ...now(a.id === current) }))]
}

/** None, then the open channels. */
export function channelRows(channels: readonly ChannelInfo[], current: string): PickItem<string>[] {
  return [
    { value: NOTHING, label: NEW_ISSUE.none, ...now(current === NOTHING) },
    ...channels.filter((c) => !c.closed).map((c) => ({ value: c.id, label: `#${c.name}`, icon: 'chats-circle', ...now(c.id === current) })),
  ]
}
