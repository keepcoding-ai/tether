// "O que impede" as data: one block per impeded step, in the order the summary picks by (`holdsOf`), and the one of an issue that stopped
// with nothing on the record. No DOM, no clock (the moment comes in), no requests. hold-blocks.ts draws it, sections.ts places it and
// the plan says, under each held step, the words that lead to its block (`marks`).
import { cameWords, CHECK_MINUTES, dueWords, gb, hearsEvent, holdOf, holdsOf, impededBy, isLate, NO_REASON, NO_REASON_SHORT, SILENT_AT } from '../hold-view.ts'
import type { PlanView } from '../plan-walk.ts'
import { USER } from '../rules.ts'
import type { Hold, IssueDocument, Question, ResourceCheck, Stage, Summary } from '../schema.ts'
import { IMPEDE, issueNo } from '../words.ts'
import { nameOf, whenText } from './view-rules.ts'

/** The key of the block of an issue that stopped with no impediment on the record. */
export const STOPPED = '~stopped'

export interface Named { id: string; name: string }

/** One line of a block. `key` never changes for the same line of the same block, so an open field in it outlives a redraw. */
export type HoldLine =
  | { key: 'step'; label: string; id: string; text: string }
  /** `you`: the person, with the rest of the sentence; `agent`: whose turn it is; neither: nobody. */
  | { key: 'who'; label: string; you?: string; agent?: Named; note?: string }
  /** `before` and `after` stand around the link to the awaited issue; with none, `before` is all of it. */
  | { key: 'until'; label: string; before: string; issue?: { id: string; number: number }; after?: string; note?: string }
  | { key: 'due'; label: string; text: string; late: boolean; /** The deadline on the record; absent: there is none to change. */ review?: string; note?: string }

export interface HoldBlock {
  /** The step's id, or `STOPPED`. */
  key: string
  /** The item its signs (discuss, copy the link) are about; none when no step is known. */
  step?: string
  /** It waits for the person. */
  mine: boolean
  /** The question drawn in it, with its own row: its text is then the title. */
  question?: string
  title: string
  text?: string
  /** The deadline passed, or the owner lets the calls pass: what it says, and the agent to talk to. */
  late?: { text: string; owner?: Named }
  lines: HoldLine[]
}

/** What the plan says under a held step, leading to its block. `word`: the state word in place of the step's own. */
export interface HoldMark { text: string; word?: string }

export interface HoldView {
  blocks: HoldBlock[]
  /** The questions drawn in the blocks, in order: they are nowhere else on the screen. */
  questions: string[]
  /** How many wait for the person. */
  mine: number
  /** "desde hoje, 13:02". */
  since: string
  marks: ReadonlyMap<string, HoldMark>
  /** The nearest deadline still to come. */
  next?: number
  /** When the tether will have looked again at what a block waits for: from then on a new reading has another hour to say. */
  look?: number
  /** Something here has no reason written, and the document does not say when the owner is asked about it: a new reading does. */
  unasked?: true
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

const GOES: Readonly<Record<Stage, string>> = {
  planning: 'Ela ainda está em planejamento', impeded: 'Agora ela também está impedida', doing: 'Agora ela está andando', presenting: 'Agora ela está em apresentação', closed: 'Ela já fechou',
}
/** How the awaited issue goes: "Agora ela está andando, com 2 de 3 passos feitos." */
export function awaitedWords(s: Summary): string {
  const { planned, doing, blocked, done } = s.counts
  const all = planned + doing + blocked + done
  const goes = s.pause && s.stage !== 'closed' ? `Agora ela está ${s.pause.kind === 'suspended' ? 'suspensa' : 'hibernada'}` : GOES[s.stage]
  return `${goes}${all > 0 && s.stage !== 'closed' ? `, com ${done} de ${plural(all, 'passo feito', 'passos feitos')}` : ''}.`
}

/** "houver 6 GB livres": what a wait needs, after "Destrava quando". */
function untilOf(wait: Hold['wait'], to: string): Pick<Extract<HoldLine, { key: 'until' }>, 'before' | 'issue' | 'after'> {
  if (wait.issue !== undefined && wait.number !== undefined) return { before: 'a ', issue: { id: wait.issue, number: wait.number }, after: ' fechar' }
  if (wait.question !== undefined) return { before: `${to} responder` }
  if (wait.resource === 'internet') return { before: 'a internet voltar' }
  if (wait.resource !== undefined) return { before: `houver ${wait.free} GB livres${wait.resource === 'disk' ? ' no disco' : ''}` }
  return { before: 'chegar a data marcada' }
}

function markOf(wait: Hold['wait'] | undefined, reason: string, q: Question | undefined, s: Summary): HoldMark {
  if (!wait) return { text: reason === NO_REASON ? 'sem motivo escrito' : IMPEDE.see.toLowerCase() }
  if (q?.state === 'open') return { text: s.to === USER ? 'espera a sua resposta' : `espera a resposta de ${nameOf(s.to, s.toName)}` }
  if (q) return { text: `${nameOf(q.resolvedBy, q.resolvedByName) || 'alguém'} respondeu` }
  if (wait.number !== undefined) return { text: `espera a ${issueNo(wait.number)}` }
  return { text: wait.resource !== undefined ? 'espera a máquina' : wait.date ? 'espera a data marcada' : IMPEDE.see.toLowerCase() }
}

/** "hoje, 12:00", "ontem, 12:00", "em 9 dez, 12:00": a past moment after a verb; `glue` between the day and the hour. */
function on(at: string, now: number, glue = ', '): string {
  const words = whenText(at, now).replace(', ', glue)
  return /^\d/.test(words) ? `em ${words}` : words
}
/** "amanhã às 13:02", "em 30 dez às 09:00": a moment still to come, after a verb. */
function ahead(at: string, now: number): string {
  const words = dueWords(at, now).text.replace(', ', ' às ')
  return /^\d/.test(words) ? `em ${words}` : words
}

/** A check ends a little after it is due: the network is given some seconds to answer. */
const CHECK_LAG_MS = 6000
/** "O tether confere a cada 2 minutos. A última vez foi às 14:28, com 3 GB livres."; before the first check, the first sentence alone. */
function checkWords(check: ResourceCheck | undefined, now: number): string {
  const every = `O tether confere a cada ${CHECK_MINUTES} minutos.`
  if (!check) return every
  const found = check.resource === 'internet' ? (check.up ? 'com internet' : 'sem internet') : `com ${gb(check.free ?? 0)} GB livres`
  return `${every} A última vez foi ${on(check.at, now, ' às ').replace(/^hoje /, '')}, ${found}.`
}

/** What the tether says of a stop nobody explained once the hour to ask the owner came: that it will, or that it did and how many times. */
function askWords({ at, calls }: { at: string; calls: number }, who: string, now: number): string {
  if (calls === 0) return `O tether vai perguntar a ${who}.`
  if (calls === 1) return `O tether perguntou a ${who} ${on(at, now, ' às ')}, e ainda não houve resposta.`
  return `O tether já perguntou a ${who} ${calls} vezes, a última ${on(at, now, ' às ')}, e ainda não houve resposta.`
}

/** The notice over a block: the deadline that passed and what the tether did about it. `calls`: how many times it called `who`, 0 when there was no call, or nobody to call. */
function lateWords(review: string, late: boolean, calls: number, who: string, now: number): string {
  const due = `O prazo venceu ${on(review, now, ' às ')}`
  if (calls === 0) return `${due}, e o impedimento ainda não foi revisto.`
  const called = calls === 1 ? `O tether acordou ${who} para rever, e ainda não houve resposta.` : `O tether já chamou ${who} ${calls} vezes, e ainda não houve resposta.`
  return late ? `${due}. ${called}` : called
}

const stopWords = (at: string, now: number): string => `O trabalho parou ${on(at, now, ' às ')}, e ninguém escreveu o que houve.`

/**
 * What impedes the issue. Undefined: nothing to show here (nothing is impeded; or what says it is a question that holds no step, a
 * delivery to check or the pause, each of which has its own place). `awaited`: the summary of an issue one of these waits for, when known.
 */
export function holdViewOf(doc: IssueDocument, walk: PlanView, now: number, awaited: (id: string) => Summary | undefined = () => undefined): HoldView | undefined {
  const s = doc.summary
  if (s.closedAt !== undefined) return undefined
  const owner: Named | undefined = s.owner === undefined ? undefined : { id: s.owner, name: nameOf(s.owner, s.ownerName) }
  /** The line of who must act now: the owner, unless it is the person (or nobody). */
  const ownerLine = (note: string): HoldLine => ({
    key: 'who', label: IMPEDE.who, ...(owner === undefined ? {} : owner.id === USER ? { you: '' } : { agent: owner }), ...(owner === undefined ? {} : { note }),
  })
  const who = owner === undefined ? 'o dono' : owner.name
  /** The agent the tether calls: a paused issue calls nobody. */
  const called = owner !== undefined && owner.id !== USER && !s.pause
  const ask = called && doc.ask?.rev === doc.rev ? doc.ask : undefined
  const asking: Pick<HoldView, 'unasked'> = called && !ask ? { unasked: true } : {}
  const askAt = ask?.calls === 0 ? Date.parse(ask.at) : 0
  /** How a block with no reason is solved, and what the tether does for it: until the hour to ask comes, that hour has a line of its own. */
  const solved: HoldLine[] = [
    { key: 'until', label: IMPEDE.solved, before: `${who} responder ao tether`, ...(ask && askAt <= now ? { note: askWords(ask, who, now) } : {}) },
    ...(askAt > now ? [{ key: 'due' as const, label: IMPEDE.due, text: dueWords(ask!.at, now).text, late: false, note: `Nessa hora o tether pergunta a ${who} o que houve.` }] : []),
  ]

  const holds = holdsOf(walk, doc.questions, s.to === USER, s.stopped?.calls)
  if (holds.length === 0) {
    if (impededBy(s, now)?.from !== 'nothing') return undefined
    const leaves = walk.nodes.filter((n) => n.kids === 0)
    // The step the work comes back to: the first one still to do.
    const next = leaves.find((n) => n.state === 'planned')?.item
    const at = leaves.reduce((last, n) => { const t = n.item.updated ?? n.item.at; return t > last ? t : last }, '') || s.updated
    return {
      blocks: [{
        key: STOPPED, ...(next ? { step: next.id } : {}), mine: owner?.id === USER, title: NO_REASON_SHORT, text: stopWords(at, now),
        lines: [
          ...(next ? [{ key: 'step' as const, label: IMPEDE.stopped, id: next.id, text: next.text }] : []),
          ownerLine('Escreve o que impede e como sair disso, ou volta a trabalhar.'),
          ...solved,
        ],
      }],
      ...asking, ...(askAt > now ? { next: askAt } : {}),
      questions: [], mine: owner?.id === USER ? 1 : 0, since: `desde ${whenText(at, now)}`,
      marks: new Map(next ? [[next.id, { text: 'sem motivo escrito', word: IMPEDE.stoppedHere }]] : []),
    }
  }

  const drawn = new Set<string>()
  const marks = new Map<string, HoldMark>()
  let since = '', nearest = Infinity, look = Infinity, bare = false
  const blocks = holds.map((h): HoldBlock => {
    const { item } = walk.nodes[walk.at.get(h.item)!]!
    const { hold } = holdOf(item)!
    const q = hold?.wait.question === undefined ? undefined : doc.questions.find((x) => x.id === hold.wait.question)
    const began = hold?.at ?? item.updated ?? item.at
    if (since === '' || began < since) since = began
    marks.set(item.id, markOf(hold?.wait, h.reason, q, s))
    const step: HoldLine = { key: 'step', label: IMPEDE.step, id: item.id, text: item.text }
    if (!hold) {
      const none = h.reason === NO_REASON
      bare = true
      if (askAt > now) nearest = Math.min(nearest, askAt)
      return {
        key: item.id, step: item.id, mine: owner?.id === USER, title: none ? NO_REASON_SHORT : h.reason, ...(none ? { text: stopWords(began, now) } : {}),
        lines: [step, ownerLine(none ? 'Escreve o que impede e como sair disso, ou volta a trabalhar.' : 'Escreve como sair disso, ou volta a trabalhar.'), ...solved],
      }
    }
    const open = q?.state === 'open', late = isLate(h, now)
    const due = Date.parse(hold.review)
    if (due > now && due < nearest) nearest = due
    const mine = h.turn === 'you'
    const said = q && !open ? (q.resolvedBy === USER ? 'Lê a sua resposta e põe a issue para andar.' : 'Lê a resposta e põe a issue para andar.') : undefined
    const whoLine: HoldLine = mine ? { key: 'who', label: IMPEDE.who, you: IMPEDE.withAnswer }
      : open ? { key: 'who', label: IMPEDE.who, agent: { id: s.to, name: nameOf(s.to, s.toName) }, ...(hold.plan ? { note: hold.plan } : {}) }
      : ownerLine(said ?? hold.plan ?? 'Muda o impedimento ou volta a trabalhar.')
    const waits = hold.wait.issue === undefined ? undefined : awaited(hold.wait.issue)
    const { resource } = hold.wait
    // A paused issue is looked at for nothing, and one whose resource was found is not looked at any more.
    const looked = resource !== undefined && !s.pause && hearsEvent(hold)
    const check = resource === undefined ? undefined : doc.checks?.find((c) => c.resource === resource)
    if (looked) look = Math.min(look, Date.parse(check?.at ?? hold.at) + CHECK_MINUTES * MINUTE + CHECK_LAG_MS)
    const untilNote = waits ? awaitedWords(waits) : looked ? checkWords(check, now) : resource !== undefined && h.came ? `${cameWords(h)}.` : undefined
    const calls = !called || mine ? 0 : h.calls ?? 0
    // One question may hold several steps: its row is in the first block, and the others say their own reason.
    const own = q !== undefined && !drawn.has(q.id)
    if (own) drawn.add(q.id)
    return {
      key: item.id, step: item.id, mine, ...(own ? { question: q.id } : {}), title: own ? q.text : h.reason, ...(own && h.reason !== q.text ? { text: h.reason } : {}),
      ...(late || calls >= SILENT_AT ? { late: { text: lateWords(hold.review, late, calls, who, now), ...(owner && owner.id !== USER ? { owner } : {}) } } : {}),
      lines: [
        step, whoLine,
        ...(said === undefined ? [{ key: 'until' as const, label: IMPEDE.until, ...untilOf(hold.wait, mine ? 'você' : nameOf(s.to, s.toName)), ...(untilNote ? { note: untilNote } : {}) }] : []),
        {
          key: 'due', label: IMPEDE.due, review: hold.review, late: due <= now, text: due <= now ? `venceu ${on(hold.review, now)}` : dueWords(hold.review, now).text,
          ...(due <= now || said !== undefined ? {} : { note: called ? `Se nada mudar até lá, o tether acorda ${who} para rever.` : `Se nada mudar até lá, é a vez de ${who} rever.` }),
        },
      ],
    }
  })
  return {
    blocks, questions: [...drawn], mine: s.pause ? 0 : blocks.filter((b) => b.mine).length, since: `desde ${whenText(since, now)}`, marks,
    ...(nearest === Infinity ? {} : { next: nearest }), ...(look === Infinity ? {} : { look }), ...(bare ? asking : {}),
  }
}

/** The issues these blocks wait for. */
export const awaitedIn = (view: HoldView | undefined): { id: string; number: number }[] => (view?.blocks ?? []).flatMap((b) => b.lines.flatMap((l) => (l.key === 'until' && l.issue ? [l.issue] : [])))

// ---- the menu of the deadline ------------------------------------------------------------------

export interface DueChoice { id: 'hour' | 'evening' | 'tomorrow' | 'monday'; label: string; at: string; /** It is the deadline on the record. */ current: boolean }

const MINUTE = 60_000
export const DUE_MAX_DAYS = 30

/** The deadlines the menu offers: in an hour, today at 18:00, tomorrow at 10:00 and the next Monday at 10:00; one that passed, or that repeats another, is not there. */
export function dueChoices(now: number, review: string): DueChoice[] {
  const d = new Date(now)
  const at = (days: number, hour: number): number => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, hour).getTime()
  const toMonday = (8 - d.getDay()) % 7 || 7
  const all: [DueChoice['id'], number][] = [
    ['hour', Math.floor(now / MINUTE) * MINUTE + 60 * MINUTE], ['evening', at(0, 18)], ['tomorrow', at(1, 10)], ['monday', at(toMonday, 10)],
  ]
  const seen = new Set<number>()
  return all.flatMap(([id, ms]) => {
    if (ms < now + MINUTE || seen.has(ms)) return []
    seen.add(ms)
    const iso = new Date(ms).toISOString()
    const words = id === 'monday' ? `segunda, ${dueWords(iso, now).text}` : dueWords(iso, now).text
    return [{ id, at: iso, label: `${words[0]!.toUpperCase()}${words.slice(1)}`, current: Math.floor(Date.parse(review) / MINUTE) === Math.floor(ms / MINUTE) }]
  })
}

const two = (n: number): string => String(n).padStart(2, '0')
/** A moment as a `datetime-local` field holds it, in this machine's time. */
export function localField(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`
}

/** What the field holds as a moment, or why it does not serve. */
export function readField(value: string, now: number): { at: string } | { refusal: string } {
  const ms = value === '' ? NaN : new Date(value).getTime()
  if (Number.isNaN(ms) || ms < now + MINUTE) return { refusal: IMPEDE.badDue }
  if (ms > now + DUE_MAX_DAYS * 86_400_000) return { refusal: IMPEDE.farDue }
  return { at: new Date(ms).toISOString() }
}
