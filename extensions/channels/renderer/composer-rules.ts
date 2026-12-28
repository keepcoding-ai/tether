// The keyboard rules of the speaking box (composer.ts), pure: which layer Esc peels, which speech Ctrl+↑ answers, and the "/" commands
// (the list that opens at the very start of the field, how a line is read as a command, a literal "//" or a plain speech).
import { plain } from './mentions.ts'

// ---------- Esc in layers ----------

/**
 * What Esc does in the field: close the open list, else give up editing a speech (the box gets its draft back), else bring back the
 * newest held speech of the delayed send (send-delay.ts; before the reply, so repeated Esc keep bringing them), else give up answering
 * (the text stays), else, with the box empty and someone at work that the view may stop, interrupt them (as Esc in the terminal),
 * else leave the field.
 */
export type EscLayer = 'list' | 'edit' | 'pending' | 'reply' | 'interrupt' | 'blur'

export const escLayer = (s: { listOpen: boolean; replying: boolean; editing?: boolean; pending?: boolean; interrupt?: boolean }): EscLayer =>
  (s.listOpen ? 'list' : s.editing ? 'edit' : s.pending ? 'pending' : s.replying ? 'reply' : s.interrupt ? 'interrupt' : 'blur')

// ---------- Ctrl+↑: answer the last speech of another member ----------

/** The part of a line the pick reads. */
export interface PickLine { seq: number; kind: string; from: { seat: string; role: string } }

/**
 * The most recent speech (a `message`) of someone other than the person: not hers (seat `user` or the moderator's role), not a notice,
 * reaction, poll or vote, and not the tether's own. Undefined when there is none.
 */
export function lastOtherSpeech<L extends PickLine>(lines: readonly L[]): L | undefined {
  let best: L | undefined
  for (const l of lines) {
    if (l.kind !== 'message' || l.from.seat === 'user' || l.from.seat === 'tether' || l.from.role === 'moderator' || l.from.role === 'system') continue
    if (!best || l.seq > best.seq) best = l
  }
  return best
}

// ---------- "/" commands ----------

/** The commands the box knows; `poll` is the box's own form, the others are the channel commands of the app (commands.ts). */
export type SlashId = 'join' | 'remove' | 'mute' | 'unmute' | 'close' | 'rename' | 'poll'

export interface SlashCommand { id: SlashId; name: string; hint: string }

/** In the order the list shows them. */
export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { id: 'join', name: 'entrar', hint: 'chamar agente' },
  { id: 'remove', name: 'tirar', hint: 'tirar agente' },
  { id: 'mute', name: 'silenciar', hint: 'calar agente' },
  { id: 'unmute', name: 'reativar', hint: 'devolver a voz' },
  { id: 'close', name: 'fechar', hint: 'encerrar canal' },
  { id: 'rename', name: 'renomear', hint: 'renomear canal' },
  { id: 'poll', name: 'enquete', hint: 'abrir enquete' },
]

export const SLASH_TEXT = { listLabel: 'Comandos do canal', commandsLabel: 'Comandos do agente', key: '/ comandos' } as const

/** The commands a text may name, given the ids the box can run now. */
const usable = (ids: ReadonlySet<SlashId>): SlashCommand[] => SLASH_COMMANDS.filter(c => ids.has(c.id))

/** The word after a "/" that opens the text, when the caret is still inside it (the list is open only then). `//` opens nothing. */
export function slashTrigger(text: string, caret: number): { term: string } | undefined {
  if (!text.startsWith('/') || text[1] === '/' || caret < 1) return undefined
  const head = text.slice(1, caret)
  return /\s/u.test(head) ? undefined : { term: head }
}

/** The commands the term filters: names that start with it first, then those that hold it. An empty term keeps all. */
export function filterSlash(term: string, ids: ReadonlySet<SlashId>): SlashCommand[] {
  const t = plain(term)
  const all = usable(ids)
  return [...all.filter(c => c.name.startsWith(t)), ...all.filter(c => !c.name.startsWith(t) && c.name.includes(t))]
}

/** The commands of a conversation of two a term asks for: the names that start with it, then the ones that have it (two letters on). */
export function filterCommands<C extends { name: string }>(term: string, commands: readonly C[]): C[] {
  const q = term.toLowerCase()
  const starts = commands.filter(c => c.name.toLowerCase().startsWith(q))
  return q.length < 2 ? starts : [...starts, ...commands.filter(c => !starts.includes(c) && c.name.toLowerCase().includes(q))]
}

/** What a line of the box is: a command with its argument, a literal speech ("//x" sends "/x"), or an ordinary speech. */
export type SlashLine = { kind: 'command'; id: SlashId; arg: string } | { kind: 'literal'; text: string } | { kind: 'none' }

/** The text after the first word of a "/" line (what the command takes as its argument). */
export const slashArg = (text: string): string => text.replace(/^\/\S*\s*/u, '').trim()

/** Reads the text of the field: `//text` is the literal "/text"; `/name arg` a known and usable command; any other line is a speech. */
export function parseSlashLine(text: string, ids: ReadonlySet<SlashId>): SlashLine {
  if (!text.startsWith('/')) return { kind: 'none' }
  if (text.startsWith('//')) return { kind: 'literal', text: text.slice(1) }
  const m = /^\/(\S+)(?:\s+([\s\S]*))?$/u.exec(text.trimEnd())
  if (!m) return { kind: 'none' }
  const name = plain(m[1]!)
  const c = usable(ids).find(x => x.name === name)
  return c ? { kind: 'command', id: c.id, arg: (m[2] ?? '').trim() } : { kind: 'none' }
}

/** Completes the command's name in the text: `/name ` at the start, the rest of the text kept; where the caret goes. */
export function completeSlash(text: string, name: string): { text: string; caret: number } {
  const rest = text.replace(/^\/\S*/u, '').replace(/^\s+/u, '')
  const head = `/${name} `
  return { text: head + rest, caret: head.length }
}

/**
 * The delivery of one speech: `hold` (the delayed send) is asked first and holding never makes the box busy, so the next Enter is
 * accepted at once; only the send to the daemon is busy (`setBusy` true, then false even when it throws; the error goes on to the caller).
 */
export async function holdOrSend(setBusy: (busy: boolean) => void, hold: () => boolean, send: () => Promise<void>): Promise<'held' | 'sent'> {
  if (hold()) return 'held'
  setBusy(true)
  try { await send(); return 'sent' } finally { setBusy(false) }
}
