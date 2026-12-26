// A line of a channel's journal as it travels between the person's machines, and back. Pure; daemon only.
//
// THE FORMAT. It cannot change once a channel travelled: a new version adds fields, and an old one keeps what it does not know.
//
//   registros/<channel>/falas/<machine>/000001.jsonl   what was said there: only that machine writes, only at the end (travel-pieces.ts)
//   registros/<channel>/{gente,partes}/, registro.json  travel-parts.ts
//
//   {"body":"Pode subir.","by":"user","byName":"Guga","em":"2026-12-26T14:02:11.120Z","id":"43-k3x","kind":"message","maquina":"<id>","replyTo":"41"}
//
//   id, maquina     its name (travel-names.ts) and who wrote it. A line is these two; it never says a position.
//   em, era, hora   its place in the order (travel-order.ts); `hora`: the clock of its machine, when over a minute from `em`.
//   by, byName      a pane of `maquina`, `user` or `tether`. `role`: only when it is not the usual one of who speaks.
//   kind, body, to, afar, reserved, quick, mode, detail   as in the journal; an empty `body` is left out.
//   replyTo         a line's name. In `react`, `vote`, `result`, `amend`, `pin`, `round` and `target.spec.from` it is `line`.
//   event, poll, result, target   as in the journal, their panes as the machine of the line says them, their desks by name.
//   files           {file, name, sha256, size, type}: the bytes are `anexos/<file>`. `only`: they stayed on the machine.
//   hidden          a stretch was a secret, and stands replaced here (secret-rules.ts); the whole is only on the machine.
//   raw             the fields of the journal that the version that wrote it did not know, as they were there.
//   kind "release"  {em, id, kind, line, maquina}: `line` is the line `id` once more, with what the person let go.
//
// Reserved: whatever was said while a reserved conversation lasted says so, and so does what speaks of it: the journal marks only the
// speeches. What does not travel: `seq`, the path of a file, `editedAt` and `deletedAt` (reads make them), a line of another machine
// (it already did), and a reaction, vote, edit or pin whose target was lost: it says nothing of anything.
import { diskName } from '../../app/shared/records/names.ts'
import { hideSecrets, secretsIn, type SecretFinding } from '../../app/shared/records/secret-rules.ts'
import { mapTexts } from '../../src/daemon/records/scan.ts'
import type { BroadcastTarget, Line, LineFile, PollPerson, PollResult, TargetFrom } from './rules.ts'
import type { Book } from './travel-book.ts'
import { aboutOf, arrivalKey, hasMark, isLineName, numberOf, paneIn, paneOut, type JournalLine } from './travel-names.ts'
import { compareKeys, later, nextMoment, type OrderKey } from './travel-order.ts'

type Raw = Record<string, unknown>
/** A line that travels. Only what every reader needs is typed: the rest is what the format above says. */
export interface TravelLine extends Raw { id: string; maquina: string; em: string; kind: string; era?: number; hora?: string; line?: TravelLine }

/** What this machine knows of what a line names. */
export interface LinePlace {
  book: Book
  /** The mark of each machine here (`marksOf`). */
  marks: Readonly<Record<string, string>>
  deskName?(id: string): string | undefined
  /** The bytes of a file as they travel; undefined: they do not (a suspect file, or gone from the disk). */
  fileOut?(file: LineFile): { file: string; sha256: string } | undefined
  /** Where the bytes that came are here; undefined: not yet. */
  fileIn?(file: string): string | undefined
  /** Whether the person said this is no secret. `field`: where in the line. */
  released?(field: string, finding: SecretFinding, text: string): boolean
}

const KINDS: ReadonlySet<string> = new Set(['message', 'notice', 'reaction', 'poll', 'vote', 'release'])
const JOURNAL: ReadonlySet<string> = new Set(['seq', 'at', 'kind', 'from', 'body', 'to', 'replyTo', 'event', 'detail', 'react', 'poll', 'vote', 'result', 'amend', 'pin', 'editedAt', 'deletedAt', 'files', 'afar', 'reserved', 'target', 'quick', 'mode', 'round', 'away', 'em', 'era', 'release'])
const TRAVEL: ReadonlySet<string> = new Set(['id', 'maquina', 'em', 'era', 'hora', 'by', 'byName', 'role', 'kind', 'body', 'to', 'replyTo', 'event', 'detail', 'react', 'poll', 'vote', 'result', 'amend', 'pin', 'files', 'afar', 'reserved', 'target', 'quick', 'mode', 'round', 'hidden', 'raw', 'line'])
const SAME = ['kind', 'to', 'detail', 'afar', 'reserved', 'quick', 'mode'] as const
const HOUR_APART_MS = 60_000

const usualRole = (by: string): string => (by === 'user' ? 'moderator' : by === 'tether' ? 'system' : 'member')
const unknown = (v: Raw, known: ReadonlySet<string>): Raw | undefined => {
  const rest = Object.entries(v).filter(([k]) => !known.has(k))
  return rest.length > 0 ? Object.fromEntries(rest) : undefined
}
const given = (v: Raw): Raw => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined))
const listOf = <T>(v: T | readonly T[] | undefined): readonly T[] => (v === undefined ? [] : Array.isArray(v) ? v as readonly T[] : [v as T])

/** Every pane that a line names, but who speaks. */
function mapPanes(l: Raw, by: (id: string) => string): Raw {
  const person = <T extends PollPerson>(p: T): T => ({ ...p, id: by(p.id) })
  const people = <T extends PollPerson>(ps: readonly T[] | undefined): T[] | undefined => ps?.map(person)
  const { event, poll, result, target } = l as Partial<Pick<Line, 'event' | 'poll' | 'target'>> & { result?: PollResult }
  const spec = target?.spec
  // A filter names panes by id or by name: only an id (rules.ts USER) is told apart.
  const named = (xs: readonly string[] | undefined): string[] | undefined => xs?.map((x) => (/^[0-9a-f]{8}(?:@|$)/.test(x) ? by(x) : x))
  return given({
    ...l,
    event: event && given({ ...event, who: event.who === undefined ? undefined : by(event.who), by: event.by === undefined ? undefined : by(event.by) }),
    poll: poll && given({ ...poll, to: people(poll.to) }),
    result: result && given({ ...result, closer: result.closer && person(result.closer), missing: people(result.missing), tally: result.tally?.map((t) => ({ ...t, voters: people(t.voters) })) }),
    target: target && given({ ...target, ids: target.ids?.map(by), spec: spec && given({ ...spec, names: named(spec.names), except: named(spec.except), plus: named(spec.plus) }) }),
  })
}

/**
 * The text of a line as every machine reads it. The tether's own lines ("Guga editou a fala #43") have the position of a line in the
 * journal that wrote them, and here its name: for the line that travels, and for the reads of this machine. One that came has it already.
 */
export function bodyOf(l: JournalLine, book: Book): string {
  const name = (seq: number): string => book.nameOf(seq) ?? String(seq)
  const one = (_: string, before: string, n: string): string => `${before}${name(Number(n))}`
  if (l.away || l.from?.id !== 'tether') return l.body
  switch (l.event?.type) {
    case 'edit': case 'delete': case 'pin': case 'unpin': return l.body.replace(/( a fala #)(\d+)$/, one)
    case 'share': return l.body.replace(/( falas? #)(\d+)(?: a #(\d+))?$/, (_, before: string, lo: string, hi?: string) => `${before}${name(Number(lo))}${hi ? ` a #${name(Number(hi))}` : ''}`)
    case 'poll-close': case 'round-close': return l.body.replace(/^([^#\n]*#)(\d+)/, one)
    default: return l.body
  }
}

/** The name of the bytes in `anexos/`; the name of a file that holds a secret stays out of it. */
export const travelFileName = (uuid: string, name: string): string => (secretsIn(name).length > 0 ? uuid : diskName(uuid, name))

/** The line that travels, of one that `Book.add` gave back; undefined: it does not (see the header). */
export function lineOut(l: JournalLine, place: LinePlace): TravelLine | undefined {
  const { book } = place
  if (l.away || l.release) return undefined
  const about = aboutOf(l)
  if (about !== undefined && !book.has(about)) return undefined
  const ref = (seq: number | undefined): string | undefined => (seq === undefined ? undefined : book.refOf(seq))
  const pointed = (v: Raw | undefined, key = 'seq'): Raw | undefined => {
    if (!v) return undefined
    const { [key]: seq, ...rest } = v
    const line = ref(seq as number)
    return line === undefined ? undefined : { ...rest, line }
  }
  const spec = l.target?.spec
  const from = spec && listOf<TargetFrom>(spec.from).flatMap((f) => pointed({ ...f }) ?? [])
  const target = l.target && given({ ...l.target, spec: spec && given({ ...spec, desks: spec.desks?.map((d) => place.deskName?.(d) ?? (/^desk-\d+$/.test(d) ? `${d}@${book.me.machine}` : d)), from: from?.length ? from : undefined }) })
  const by = l.from?.id
  const head = given({
    id: book.refOf(l.seq), maquina: book.me.machine, em: l.em ?? l.at, era: l.era || undefined,
    hora: Math.abs(Date.parse(l.at) - Date.parse(l.em ?? l.at)) > HOUR_APART_MS ? l.at : undefined,
    by, role: by !== undefined && l.from.role !== usualRole(by) ? l.from.role : undefined, replyTo: ref(l.replyTo),
  })
  const texts = mapPanes({
    ...Object.fromEntries(SAME.map((k) => [k, l[k]])),
    byName: l.from?.name, body: l.body ? bodyOf(l, book) : undefined,
    event: l.event, poll: l.poll, react: pointed(l.react && { ...l.react }), vote: pointed(l.vote && { ...l.vote }, 'poll'), result: pointed(l.result && { ...l.result }, 'poll'),
    amend: pointed(l.amend && { ...l.amend }), pin: pointed(l.pin && { ...l.pin }), round: pointed(l.round && { ...l.round }), target,
    files: l.files?.map((f) => { const { path: _path, ...rest } = f; return { ...rest, ...(place.fileOut?.(f) ?? { only: true }) } }),
    raw: unknown(l as unknown as Raw, JOURNAL),
  }, (id) => paneOut(id, place.marks))
  let hidden = false
  const safe = mapTexts(texts, (text, field) => {
    const found = secretsIn(text).filter((f) => !place.released?.(field, f, text))
    hidden ||= found.length > 0
    return hideSecrets(text, found)
  }) as Raw
  return { ...safe, ...head, ...(hidden ? { hidden: true } : {}) } as TravelLine
}

/** The line that lets go of what one had hidden: `place.released` says of what. `now`: the clock. Undefined: that line does not travel. */
export function releaseOut(l: JournalLine, place: LinePlace, now: string): TravelLine | undefined {
  const line = lineOut(l, place)
  if (!line) return undefined
  const { era, em } = nextMoment(place.book.moment, now)
  place.book.moment = later(place.book.moment, { era, em })
  return { id: line.id, maquina: line.maquina, kind: 'release', em, ...(era ? { era } : {}), line }
}

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
const isMoment = (v: unknown): v is string => typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v))

/** The text of a line: the same value, the same text. */
export function lineText(l: TravelLine): string {
  const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted)
    : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v)
  return JSON.stringify(sorted(l))
}
/** A line as it came; undefined: cut short, or not a line. One of a kind this version does not know is one. */
export function readLine(text: string): TravelLine | undefined {
  let v: TravelLine
  try { v = JSON.parse(text) as TravelLine } catch { return undefined }
  return isLine(v) ? v : undefined
}
function isLine(v: TravelLine | null | undefined): v is TravelLine {
  if (typeof v !== 'object' || v === null || !isLineName(v.id) || typeof v.maquina !== 'string' || v.maquina === '' || !isMoment(v.em) || typeof v.kind !== 'string') return false
  if ((v.hora !== undefined && !isMoment(v.hora)) || (v.era !== undefined && !(Number.isSafeInteger(v.era) && v.era >= 0))) return false
  return v.kind !== 'release' || (v.line?.kind !== 'release' && isLine(v.line))
}

/** What a line waits for: lines, files, or a version that knows its kind. */
export interface Waits { lines: string[]; files: string[]; kind?: string }

/** The line of the journal, at `seq`, of one that came; or what it waits for. A target is never guessed. */
export function lineIn(w: TravelLine, seq: number, place: LinePlace): { line: JournalLine } | { waits: Waits } {
  const { book, marks } = place
  const waits: Waits = { lines: [], files: [] }
  if (!KINDS.has(w.kind)) return { waits: { ...waits, kind: w.kind } }
  const position = (ref: unknown): number => {
    const at = book.seqOfRef(String(ref), w.maquina)
    if (at === undefined) waits.lines.push(String(ref))
    return at ?? 0
  }
  const pointed = (v: unknown, key = 'seq'): Raw | undefined => {
    if (typeof v !== 'object' || v === null) return undefined
    const { line, ...rest } = v as Raw
    return { [key]: position(line), ...rest }
  }
  const pane = (id: string): string => paneIn(id, w.maquina, book.me.machine, marks)
  const at = w.hora ?? w.em
  const order = { ...(at !== w.em ? { em: w.em } : {}), ...(w.era ? { era: w.era } : {}) }
  const away = given({ id: w.id, maquina: w.maquina, hidden: w.hidden, more: unknown(w, TRAVEL), raw: w.raw }) as unknown as NonNullable<JournalLine['away']>
  if (w.kind === 'release') {
    const target = position(w.id)
    const inner = lineIn(w.line!, target, place)
    if ('waits' in inner) return { waits: { ...inner.waits, lines: [...new Set([...waits.lines, ...inner.waits.lines])] } }
    if (waits.lines.length > 0) return { waits }
    const from = { id: 'tether', name: 'tether', role: 'system' } as const
    return { line: { seq, at, kind: 'notice', from, body: '', ...order, away, release: { seq: target, line: inner.line } } }
  }
  const by = typeof w.by === 'string' ? w.by : 'tether'
  const spec = (w.target as { spec?: BroadcastTarget } | undefined)?.spec
  const target = w.target && { ...w.target as Raw, ...(spec ? { spec: given({ ...spec, from: spec.from && listOf<unknown>(spec.from).map((f) => pointed(f)) }) } : {}) }
  const line = {
    seq, at,
    ...mapPanes({
      ...Object.fromEntries(SAME.map((k) => [k, w[k]])),
      from: { id: pane(by), name: typeof w.byName === 'string' ? w.byName : by, role: w.role ?? usualRole(by) }, body: w.body ?? '',
      replyTo: w.replyTo === undefined ? undefined : position(w.replyTo),
      event: w.event, poll: w.poll, react: pointed(w.react), vote: pointed(w.vote, 'poll'), result: pointed(w.result, 'poll'), amend: pointed(w.amend), pin: pointed(w.pin), round: pointed(w.round), target,
      files: (w.files as Raw[] | undefined)?.map((f) => {
        const { file, sha256: _sha256, ...rest } = f
        const path = typeof file === 'string' ? place.fileIn?.(file) : ''
        if (path === undefined) waits.files.push(file as string)
        return { ...rest, path: path ?? '' }
      }),
    }, pane),
    ...order, away,
  } as unknown as JournalLine
  return waits.lines.length + waits.files.length > 0 ? { waits: { ...waits, lines: [...new Set(waits.lines)] } } : { line }
}

export interface Held { line: TravelLine; waits: Waits }

/**
 * What the lines that came, with those that waited (`espera.json`), add to the journal: in the order of the channel, each at the next
 * position of `place.book`, which takes them in; and those that still wait. A line that is already there, or that is of nobody (only
 * the machine of birth writes a name without a mark), is left out. In that order a target always comes before what speaks of it.
 */
export function takeIn(came: readonly TravelLine[], held: readonly Held[], place: LinePlace): { lines: JournalLine[]; held: Held[] } {
  const { book } = place
  const key = (w: TravelLine): string => arrivalKey(w.id, w.maquina, w.kind === 'release' ? w : undefined)
  const all = new Map<string, TravelLine>()
  for (const w of [...held.map((h) => h.line), ...came]) if (!all.has(key(w)) && !book.arrived(key(w)) && (hasMark(w.id) || w.maquina === book.me.home)) all.set(key(w), w)
  const order = (w: TravelLine): OrderKey => ({ era: w.era ?? 0, em: w.em, machine: w.maquina, n: numberOf(w.id) })
  const lines: JournalLine[] = []
  const still: Held[] = []
  for (const w of [...all.values()].map((l) => ({ l, k: order(l) })).sort((a, b) => compareKeys(a.k, b.k)).map((x) => x.l)) {
    const got = lineIn(w, book.last + 1, place)
    if ('waits' in got) still.push({ line: w, waits: got.waits })
    else lines.push(book.add(got.line))
  }
  return { lines, held: still }
}

/** The highest number this machine already sent (its own pieces, read back): what the journal has after it did not go yet. */
export const sentUpTo = (own: Iterable<TravelLine>): number => { let n = 0; for (const l of own) n = Math.max(n, numberOf(l.id)); return n }
