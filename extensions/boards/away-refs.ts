// What a board names and this machine does not have. A board travels between machines, and the desks, the folders and the agents its
// filter names stay where they are, so a record here may hold, in the place of an id of this machine:
//   fora:Site                        a desk that only its name came of (none here has it, or more than one does)
//   fora:tether                      in `dir`, the last name of a folder of another machine
//   s_ab12@<machine>/Knot            an agent of another machine
// None of them ever equals an id of this machine, so a rule that compares ids says "not here" by itself. Pure; no zod: the screen uses it.
import { AWAY } from '../issues/words.ts'

const FAR = 'fora:'
export const far = (name: string): string => FAR + name
/** The name of what is not here; undefined for what is of this machine. */
export const farName = (v: string): string | undefined => (v.startsWith(FAR) ? v.slice(FAR.length) : undefined)

export interface AgentRef { id: string; machine: string; name: string }
const AGENT_RE = /^([^@/]+)@([^@/]+)\/(.*)$/s
export const agentRef = (v: string): AgentRef | undefined => { const m = AGENT_RE.exec(v); return m ? { id: m[1]!, machine: m[2]!, name: m[3]! } : undefined }
export const awayAgent = (r: AgentRef): string => `${r.id}@${r.machine}/${r.name}`

/** Whether more than one desk of this machine has the name. */
export type ManyDesks = (name: string) => boolean
export const manyOf = (desks: readonly { name: string }[]): ManyDesks => (name) => desks.filter((d) => d.name === name).length > 1
/** "Site, não existe nesta máquina", or "Site, há mais de uma mesa Site nesta máquina"; a desk of this machine by `deskName`. */
export function deskWord(v: string, deskName: (id: string) => string = (id) => id, many?: ManyDesks): string {
  const name = farName(v)
  return name === undefined ? deskName(v) : `${name}, ${many?.(name) ? `há mais de uma mesa ${name} nesta máquina` : AWAY.place}`
}
/** "Knot, não está nesta máquina"; an agent of this machine by `nameOf`. */
export function agentWord(v: string, nameOf: (slot: string) => string): string {
  const r = agentRef(v)
  return r ? `${r.name || r.id}, ${AWAY.agent}` : nameOf(v)
}
/** Why a folder's condition lets everything through here. */
export const DIR_OFF = 'desligado aqui: a pasta é de outra máquina'
