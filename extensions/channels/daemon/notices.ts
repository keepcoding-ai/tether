// The tether's own lines in a channel (contract 1.2, 2.4, 2.5, 6.3): one line each, in Portuguese, and never a word written by
// someone else. What a notice may name: the room, a pane's name (its tab, as slotTitle shows it), the moderator's name,
// counts, an hour and a seq. Two kinds of text live here: the LINE every member and the channel's pane read (third person:
// "X entrou em #obra"), and the NOTICE the agent it is about gets ("você entrou em #obra"). Pure: no imports.

import { DOOR_MCP_SERVER } from '../../../src/daemon/door/types.ts'
import { VERB_NS } from '../manifest.ts'

/** A channels tool as Claude Code names it: `mcp__<server>__<ns>_<verb>` (the registry's own naming). */
export const claudeToolName = (verb: string): string => `mcp__${DOOR_MCP_SERVER}__${VERB_NS}_${verb}`

/** The sender of every notice of the channels. */
export const SYSTEM_FROM = { name: 'tether', id: 'tether', role: 'system' } as const
/** The same sender, as a line of the record keeps it. */
export const SYSTEM_LINE_FROM = { ...SYSTEM_FROM, seat: 'tether' } as const

/** The moderator's default name (setting `extensions.channels.moderatorName`). */
export const MODERATOR_NAME = 'usuário'

/** How many speakers a merged notice names before "e mais N". */
export const NAMES_SHOWN = 5

// A pane that does not hear inside is taught the tool only when the door KNOWS its client has the tether's MCP tools (`tools`,
// from `delivery.hasTools`: sticky, true once its stream opened). Otherwise `tools` false means "not known", not "none", so both
// ways are taught, tool first: a sandboxed client (Codex) may be denied the CLI's pipe while the tool works.
/** The way to speak in `room` from a pane that does not hear inside (the ronda writes the CLI form the same way). */
const sayHow = (room: string, tools: boolean): string =>
  tools ? `pela ferramenta channels_say (room "${room}")` : `pela ferramenta channels_say (room "${room}") ou node "$TETHER_CLI" channels say ${room} "<texto>"`
/** The way to read `room` from such a pane; `since` narrows it to what came after that seq. */
const readHow = (room: string, tools: boolean, since?: number): string => {
  const tool = `pela ferramenta channels_read (room "${room}"${since === undefined ? '' : `, since ${since}`})`
  return tools ? tool : `${tool} ou node "$TETHER_CLI" channels read ${room}${since === undefined ? '' : ` --since ${since}`}`
}
/** The how-to line a pane that does not hear inside needs. */
function cliHint(room: string, tools: boolean): string {
  return `para falar: ${sayHow(room, tools)}; para ler o que perdeu: ${readHow(room, tools)}${tools ? '' : ' (no PowerShell, $env:TETHER_CLI)'}`
}

/**
 * The last line of a SPOKEN message delivered to a pane that does not hear inside (typed in its terminal): what it writes in its
 * own tab reaches nobody in the channel, and how to speak there. Notices and the `inside` road are left as they are.
 */
export function withReplyHint(body: string, room: string, path: 'inside' | 'terminal' | 'wait', tools = false): string {
  if (path === 'inside') return body
  return `${body.replace(/\n+$/, '')}\n(para responder no canal: o que você escreve na sua guia ninguém no canal vê; fale ${sayHow(room, tools)})`
}

/**
 * The last line of a poll's request typed in a pane that does not hear inside: how to vote, and that voting is not speaking.
 * Inside, the body is the question alone (the instructions teach `channels_vote`).
 */
export function withVoteHint(question: string, room: string, seq: number, path: 'inside' | 'terminal' | 'wait', tools = false): string {
  if (path === 'inside') return question
  const cli = `node "$TETHER_CLI" channels vote ${room} ${seq} <número> [--reason "…"]`
  const how = tools ? `pela ferramenta channels_vote (canal "${room}", poll ${seq}, vote <número>)` : `pela ferramenta channels_vote (canal "${room}", poll ${seq}, vote <número>) ou ${cli}`
  return `${question}\n(para votar: ${how}. Votar não abre turno em ninguém; não responda falando.)`
}

/** `10:42 (em 10 min)`: a deadline in local hours and minutes and how far it is, so the reader needs no time zone. */
export function clockText(iso: string, now = Date.now()): string {
  const at = new Date(iso)
  const min = Math.max(0, Math.round((at.getTime() - now) / 60_000))
  const far = min < 120 ? `${min} min` : `${Math.round(min / 60)} h`
  return `${hourOf(at)} (em ${far})`
}

/** HH:MM, local time. */
export function hourOf(at: string | Date): string {
  const d = typeof at === 'string' ? new Date(at) : at
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function namesOf(names: readonly string[], shown: number = NAMES_SHOWN): string {
  if (names.length <= shown) return names.join(', ')
  return `${names.slice(0, shown).join(', ')} e mais ${names.length - shown}`
}

// ---- the lines (the record, and what the other members get) -----------------------------------

export const createdLine = (room: string, who: string): string => `${who} abriu #${room}`
export const joinedLine = (room: string, who: string): string => `${who} entrou em #${room}`
export const leftLine = (room: string, who: string): string => `${who} saiu de #${room}`
export const forgottenLine = (room: string, who: string): string => `${who} saiu de #${room} (a guia foi fechada)`
// These two say who did it first, so no name needs a gender. Lines recorded before say "foi tirado de" and "foi calado em".
export const removedLine = (room: string, who: string, by: string): string => `${by} tirou ${who} de #${room}`
export const mutedLine = (room: string, who: string, by: string): string => `${by} silenciou ${who} em #${room}`
export const unmutedLine = (room: string, who: string): string => `${who} pode falar de novo em #${room}`
/** "alfa", "alfa e beta", "alfa, beta e gama"; past NAMES_SHOWN, "… e mais N". */
export function namesAnd(names: readonly string[], shown: number = NAMES_SHOWN): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length <= shown) return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`
  return `${names.slice(0, shown).join(', ')} e mais ${names.length - shown}`
}
/** The person interrupted members' turns from the chat: every member reads it, so all know why they stopped. */
export const interruptedLine = (by: string, who: readonly string[]): string => `${by} interrompeu ${namesAnd(who)}`
export const quietLine = (room: string, by: string): string => `Canal calado por ${by}: só a pessoa fala.`
export const unquietLine = (_room: string): string => 'O canal volta a aceitar falas.'
export const closedLine = (room: string, by: string): string => `#${room} foi encerrado por ${by}`
export const reopenedLine = (room: string, by: string): string => `#${room} foi reaberto por ${by}`
/** A reserved conversation started (`by`: the person, who always hears; `starter`: who started it in her place): only those who hear it read this line (the others' windows closed before it). */
export const reservedLine = (room: string, by: string, heard: readonly string[], starter?: string): string =>
  `${starter !== undefined ? `${starter} começou uma ` : ''}conversa reservada em #${room}: só ${by}${heard.length ? ` e ${heard.join(', ')}` : ''} ouvem até ela terminar`
/** The reserved conversation ended (by `by`, or the channel closing): every member reads it, and hears from it on. */
export const unreservedLine = (room: string, by: string): string => `a conversa reservada em #${room} foi encerrada por ${by}: todos voltam a ouvir`
/** `by` shared lines lo..hi with an agent that did not see them: every member that hears reads it. */
export const sharedLine = (by: string, who: string, lo: number, hi: number): string =>
  lo === hi ? `${by} compartilhou com ${who} a fala #${lo}` : `${by} compartilhou com ${who} as falas #${lo} a #${hi}`
/** The person shared more speeches than one share delivers: the agent reads the rest. */
export const sharedMoreNotice = (room: string, n: number): string =>
  `e mais ${n} ${n === 1 ? 'fala compartilhada' : 'falas compartilhadas'} em #${room}: leia com channels read`
/** `who` edited or deleted one of its own speeches: the line every member reads, and the notice the agents get (one text). */
export const editedLine = (who: string, seq: number): string => `${who} editou a fala #${seq}`
export const deletedLine = (who: string, seq: number): string => `${who} apagou a fala #${seq}`
/** The person pinned or unpinned a speech: the line every member reads, and the notice the agents get (one text). */
export const pinnedLine = (who: string, seq: number): string => `${who} fixou a fala #${seq}`
export const unpinnedLine = (who: string, seq: number): string => `${who} desafixou a fala #${seq}`
export const renamedLine = (was: string, room: string, by: string): string => `#${was} agora é #${room}, por ${by}`
/** The desk channel that still had the plain name takes the desk room (`-desk`): said once, to its members. */
export const deskRenamedLine = (was: string, room: string): string => `#${was} agora é #${room}: o canal da mesa passou a levar o sufixo -desk`
// The desk channel's own lines: it follows its desk, nobody opens or closes it by hand. The desk's name is the person's text
// and never goes in a notice: the room says which desk.
export const deskCreatedLine = (room: string, owner: string): string => `#${room} nasceu com a mesa · owner: ${owner}`
/** `was`: the room it had, when another open channel took it while this one was closed. */
export const deskReopenedLine = (room: string, owner: string, was?: string): string =>
  `#${room} foi reaberto: a mesa é de ${owner}${was ? ` (antes #${was}; o nome estava tomado)` : ''}`
export const ownerChangedLine = (room: string, owner: string): string => `#${room} agora é de ${owner}`
const DESK_CLOSED_WHY = { revoked: 'a mesa ficou sem dono', ended: 'a guia dona da mesa foi fechada', gone: 'a mesa foi fechada' } as const
export type DeskClosedWhy = keyof typeof DESK_CLOSED_WHY
export const deskClosedLine = (room: string, why: DeskClosedWhy): string => `#${room} foi encerrado: ${DESK_CLOSED_WHY[why]}`
/** Who joins a pane to the desk channel, as the join notice names it. */
export const DESK_JOINER = 'a mesa'

export const ownerEndedLine =(room: string, who: string, moderator: string): string => `${who} deixou de ser o owner de #${room}; quem o comanda agora é ${moderator}`

// ---- the notices to the agent it is about -------------------------------------------------------

/** The name the agent has in the room, as every line (`from`) and address (`to`) writes it. */
export const asName = (name: string): string => `«${name}»`

export const createdNotice = (room: string, name?: string): string => `você abriu #${room}${name ? ` como ${asName(name)}` : ''} e é o owner dele`

/**
 * To the agent that joined. `by` absent: it joined itself. `path` is the delivery's `routeOf` (the road, not the instant): a pane that does not hear
 * inside learns how to speak by the CLI, and one that hears nothing now (`wait`) is told the lines wait for it.
 */
/** What a line or a notice says after who did it, when the person did it from a device (RR5: the pipe's client is `remote`). */
export const AFAR_MARK = ' (de longe)'

/** `being`: the one that joined lives outside the tether and speaks by running the function. `afar`: the person put the agent in from a device (RR5 B-1): the agent's own notice says so, as the channel's line does. */
export function joinedNotice(room: string, by: string | undefined, members: readonly string[], path: 'inside' | 'terminal' | 'wait', tools = false, name?: string, afar = false, being = false): string {
  let text = `você entrou em #${room}${name ? ` como ${asName(name)}` : ''}${by ? ` (por ${by}${afar ? ', de longe' : ''})` : ''} · members: ${namesOf(members, 12) || 'só você'} · você vê a conversa a partir de agora`
  if (being) text += ` · para responder no canal rode ${VERB_NS}.say (canal "${room}")`
  else if (path === 'inside') text += ` · para responder no canal chame a ferramenta ${claudeToolName('say')} (se ela não estiver carregada, carregue-a antes pela busca de ferramentas); o texto do seu turno não vai ao canal`
  else text += ` · ${cliHint(room, tools)}; o texto do seu turno não vai ao canal`
  if (path === 'wait') text += ' · agora esta guia não ouve as falas: elas esperam até ela poder ouvir, juntadas num aviso só'
  return text
}

// `afar`: done by the person from a device (RR5 B-1): "(de longe)" after who did it, as on the channel's line.
const afarMark = (afar: boolean): string => (afar ? AFAR_MARK : '')
export const removedNotice = (room: string, by: string, afar = false): string => `você foi tirado de #${room} por ${by}${afarMark(afar)}`
export const mutedNotice = (room: string, by: string, afar = false): string => `você foi calado em #${room} por ${by}${afarMark(afar)}: continua ouvindo`
export const unmutedNotice = (room: string, afar = false): string => `você pode falar de novo em #${room}${afarMark(afar)}`
/** To the one the person deafened, once, at that moment: nothing of the conversation comes until she calls it back. */
export const deafenedNotice = (room: string, afar = false): string =>
  `você está fora da conversa de #${room} até ser chamado de volta${afarMark(afar)}: não recebe nem lê o que for dito, e não fala`
/** The gap a deafening left, `HH:MM a HH:MM` (local); the delivery's `gap` attribute carries the same text. */
export const gapText = (since: string | Date, until: string | Date): string => `${hourOf(since)} a ${hourOf(until)}`
/** To the one called back: the gap, and never a word of what was said in it. */
export const undeafenedNotice = (room: string, gap: string, afar = false): string =>
  `você voltou à conversa de #${room}${afarMark(afar)}; você esteve fora de ${gap}, e o que foi dito nesse intervalo não é seu`

// ---- what was missed (the merge of 2.4 and the return of 2.5) -----------------------------------

/** What piled up for one member in one channel: counts and names only, never a body. */
export interface Tally {
  /** The first seq not delivered. */
  since: number
  /** When that first line was written (ISO). */
  at: string
  messages: number
  notices: number
  /** Agents' names that spoke, in order of first word. The moderator is counted apart. */
  speakers: string[]
  /** Lines of the moderator among `messages`. */
  fromUser: number
  /** What another extension asked to keep of the speeches counted here (links, never text) for the line it adds to this aggregate; absent when none. */
  cites?: string[]
}

/** The most marks one aggregate keeps: the memory of a notice never grows with what piled up. */
export const MOST_CITES = 20
/** Adds `marks` (once each, up to MOST_CITES) to what `t` keeps. */
export function addCites(t: Tally, marks: readonly string[]): void {
  for (const m of marks) {
    if ((t.cites?.length ?? 0) >= MOST_CITES) return
    if (!t.cites?.includes(m)) (t.cites ??= []).push(m)
  }
}

function amount(t: Tally): string {
  const parts: string[] = []
  if (t.messages > 0) parts.push(t.messages === 1 ? '1 fala nova' : `${t.messages} falas novas`)
  if (t.notices > 0) parts.push(t.notices === 1 ? '1 aviso' : `${t.notices} avisos`)
  let text = parts.join(' e ') || 'nada novo'
  text += ` desde ${hourOf(t.at)}`
  if (t.speakers.length > 0) text += `, de ${namesOf(t.speakers)}`
  if (t.fromUser > 0) text += ` (${t.fromUser === 1 ? 'uma' : t.fromUser} do usuário)`
  return text
}

type Path = 'inside' | 'terminal' | 'wait'

/** `inside` keeps the short form; any other road is taught the tool and the CLI. */
const readHint = (room: string, since: number, path: Path, tools: boolean): string =>
  path === 'inside' ? `ler: channels read ${room} --since ${since - 1}` : `ler: ${readHow(room, tools, since - 1)}`

/** In place of the second line that would wait behind the first: what waits now, and how to read it. */
export function mergedNotice(room: string, t: Tally, path: Path = 'inside', tools = false): string {
  return `#${room}: ${amount(t)}; ${readHint(room, t.since, path, tools)}`
}

/** The one notice per channel a member gets when its process runs again. */
export function returnNotice(room: string, t: Tally, path: Path = 'inside', tools = false): string {
  return `você voltou · #${room}: ${amount(t)}; ${readHint(room, t.since, path, tools)}`
}

/**
 * The last line of an owner's message of a broadcast as a target gets it: the skill to load before replying or staying silent, how to reply (only to the owner, with `reply`), that
 * nobody else sees the reply (closed) or that all replies come in one summary when the round closes (open), the quick question's
 * one line, and that one with nothing to say stays silent. The body itself goes as written.
 */
export function withBroadcastHint(body: string, room: string, seq: number, o: { quick?: boolean; open?: boolean; tools?: boolean } = {}): string {
  const tool = `channels_say (canal "${room}", reply ${seq})`
  const how = o.tools ? `pela ferramenta ${tool}` : `pela ferramenta ${tool} ou node "$TETHER_CLI" channels say ${room} "<texto>" --reply ${seq}`
  const seen = o.open ? 'as respostas de todos chegam a cada um num resumo quando a rodada fechar' : 'só o dono vê a sua resposta'
  return `${body.replace(/\n+$/, '')}\n(broadcast !${room}: antes de responder ou calar, carregue a skill broadcast-reply; responda só ao dono, ${o.quick ? 'em UMA linha, ' : ''}${how}; ${seen}; se não tem o que dizer, fique calado.)`
}

/** The summary of an open round: the replies as they were written, one per line, or that nobody (else) replied. */
export function roundSummaryText(room: string, seq: number, replies: ReadonlyArray<{ name: string; body: string }>): string {
  if (replies.length === 0) return `Rodada !${room}#${seq} fechou: ninguém mais respondeu.`
  return `Rodada !${room}#${seq} fechou. Respostas (${replies.length}):\n${replies.map((r) => `- ${r.name}: ${r.body}`).join('\n')}`
}

/** The reactions that reached no delivery while the channel stayed quiet; `ride`: rules.ts `reactionRide`, each by the speech's seq. */
export function reactionNotice(room: string, ride: string): string {
  return `Reações às suas falas em #${room} (o número é o da fala): ${ride}`
}
