// The board's filter: a cut of the issues, as pure rules over the issues' `Summary`. One test and one phrase for each condition;
// all the conditions hold together, and inside one condition any of the marked will do. No zod, no DOM, no disk, no clock (`now`
// comes in): the screen and the daemon run the very same code. The real stage of the summary decides the moment, never a rule of
// the screen's own. `dir` (the project: the folder of the owner's slot, which the board derives through `Env`, the issue never says it)
// is a condition like the others. `desk` (the mesa) is held and said here, but it is NOT tested here: it depends on the place of the
// screen ("esta mesa" is the place's), so `passes` lets it through and the screen applies desk-rules.ts `passesDesk` on what it shows.
import type { Summary } from '../issues/schema.ts'
import { toHere, ownerHere } from '../issues/away-rules.ts'
import { agentRef, agentWord, deskWord, DIR_OFF, farName, type ManyDesks } from './away-refs.ts'
import { HERE, NONE } from './desk-rules.ts'
import { PAUSE_MANY, STAGE_MANY, TAG_WORD } from '../issues/words.ts'

export type Stage = Summary['stage']
/** The columns, in the order a person reads them. */
export const STAGES = ['planning', 'impeded', 'doing', 'presenting', 'closed'] as const
/** What "em aberto" means. */
export const OPEN_STAGES = ['planning', 'impeded', 'doing', 'presenting'] as const
/**
 * The two rests an issue can be in besides its stage (the issues' pauses). A rest is a moment of the filter too: `suspended` lets
 * the suspended ones in whatever their stage (they stay in their column), `hibernated` lets the hibernated in (the issues' list
 * leaves them out unless asked). A stage alone never lets a hibernated one in.
 */
export const RESTS = ['suspended', 'hibernated'] as const
export type Rest = (typeof RESTS)[number]
export type Moment = Stage | Rest

export type MeFilter = 'any' | 'q' | 'd'
export type AgentRole = 'any' | 'owner' | 'to' | 'opened'
export interface AgentFilter { role: AgentRole; not: boolean; /** Slot ids. */ v: string[] }
export type TagHow = 'any' | 'all' | 'none'
export interface TagsFilter { how: TagHow; v: string[] }
export type DateKind = '0' | '7' | '30' | '>7' | '>30' | 'range'
export interface DateFilter { by: 'changed' | 'opened'; k: DateKind; /** yyyy-mm-dd */ a?: string; b?: string }

export interface Filter {
  me?: MeFilter
  agent?: AgentFilter
  tags?: TagsFilter
  /** The moments let in: stages, and the rests as new optional values (an old record has only stages and loads as it was). */
  mom?: Moment[]
  date?: DateFilter
  text?: string
  /** The mesa: the desk of the place (`here`), no desk (`none`), or desk ids; any will do. Tested by the screen (desk-rules.ts), not by `passes`. */
  desk?: string[]
  /** The project: the folders (as the daemon says them, the slot's own) of the issue's owner; any of them will do. */
  dir?: string[]
}

export type Cond = 'me' | 'agent' | 'tags' | 'dir' | 'desk' | 'date' | 'mom' | 'text'
/** The conditions the rules know, in the order the sentence says them. */
const ORDER: readonly Cond[] = ['me', 'agent', 'tags', 'dir', 'desk', 'date', 'mom', 'text']

/** What the rules cannot read in a summary and the board derives: where a slot works. Absent: nobody's folder is known. */
export interface Env { folderOf?(slot: string): string | undefined }

/** The name of a project: the last segment of its folder (of one of another machine, only that came). */
export function dirName(path: string): string {
  const away = farName(path)
  if (away !== undefined) return away
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || path
}

export const emptyFilter = (): Filter => ({})
/** The filter of a new board: "em aberto". */
export const defaultFilter = (): Filter => ({ mom: [...OPEN_STAGES] })
/** The stages are exactly the open ones: "em aberto". */
const isOpenSet = (stages: readonly Stage[]): boolean => stages.length === OPEN_STAGES.length && OPEN_STAGES.every((s) => stages.includes(s))
/**
 * The filter of a record written before `impeded`, when such an issue read as `planning` or `doing`: one that showed both takes `impeded`
 * in, whatever else it shows; any other stays as it is.
 */
export function withImpeded(f: Filter): Filter {
  const mom = f.mom
  if (!mom?.includes('planning') || !mom.includes('doing')) return f
  return { ...f, mom: [...STAGES.filter((s) => s === 'impeded' || mom.includes(s)), ...momRests(f)] }
}
/** The filter of a new board at birth: "desta mesa" alone when it is born in a desk (not "em aberto" too), "em aberto" outside one. Only birth reads it: a stored board never changes. */
export const newBoardFilter = (inDesk: boolean): Filter => (inDesk ? { desk: [HERE] } : defaultFilter())

/** The desk of the place is the only condition (what a board born in a desk holds). */
export const onlyThisDesk = (f: Filter): boolean => {
  const held = conds(f)
  return held.length === 1 && held[0] === 'desk' && f.desk?.length === 1 && f.desk[0] === HERE
}

/** Lower case, no accents, no edge space: what the word search compares. */
export const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
export const wordsOf = (text: string): string[] => fold(text).split(/\s+/).filter((w) => w !== '')

const hasCond = (f: Filter, k: Cond): boolean => {
  switch (k) {
    case 'me': return f.me !== undefined
    case 'agent': return f.agent !== undefined && f.agent.v.length > 0
    case 'tags': return f.tags !== undefined && f.tags.v.length > 0
    case 'dir': return f.dir !== undefined && f.dir.length > 0
    case 'desk': return f.desk !== undefined && f.desk.length > 0
    case 'mom': return f.mom !== undefined && f.mom.length > 0
    case 'date': return f.date !== undefined && (f.date.k !== 'range' || !!(f.date.a || f.date.b))
    case 'text': return f.text !== undefined && f.text.trim() !== ''
  }
}

/** The conditions the filter holds, in the order of the sentence. */
export const conds = (f: Filter): Cond[] => ORDER.filter((k) => hasCond(f, k))

/** The stages the `mom` names itself: all of them when it has none (a `mom` of rests alone names none). */
export const momStages = (f: Filter): Stage[] => (f.mom && f.mom.length > 0 ? STAGES.filter((s) => f.mom!.includes(s)) : [...STAGES])
/** The rests the `mom` names. */
export const momRests = (f: Filter): Rest[] => RESTS.filter((r) => f.mom?.includes(r))
/** The columns the filter reads: the stages it names, and the open ones when it asks for a rest (a suspended issue stays in its column). */
export const stagesOf = (f: Filter): Stage[] => {
  const named = momStages(f)
  return momRests(f).length === 0 ? named : STAGES.filter((s) => named.includes(s) || (OPEN_STAGES as readonly Stage[]).includes(s))
}

const pad2 = (n: number): string => String(n).padStart(2, '0')
const dayKey = (d: Date): string => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
const midnight = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
/** Whole calendar days from `at` to `now`, on the local calendar. */
export const daysAgo = (at: string, now: number): number => Math.round((midnight(new Date(now)) - midnight(new Date(at))) / 86_400_000)

const haystack = (s: Summary): string => fold([s.number > 0 ? `issue#${s.number}` : '', s.title, s.now ?? '', s.ownerName ?? '', ...s.tags].join('\n'))

type Test<K extends Cond> = (s: Summary, v: NonNullable<Filter[K]>, now: number, env: Env | undefined) => boolean
const TEST: { [K in Cond]: Test<K> } = {
  me: (s, v) => (v === 'q' ? s.questions > 0 : v === 'd' ? s.delivered > 0 && s.to === 'user' : s.withYou > 0),
  agent: (s, v) => {
    // An agent here and one of another machine may have the same id: each only matches on its own side.
    const on = s.awayOn
    const owner = { id: s.owner, here: ownerHere(s) !== undefined, on: on?.owner }, to = { id: s.to, here: toHere(s) !== undefined, on: on?.to }
    // A summary that names no machine says nothing of where its opener is: away for sure only when it is the owner, and the owner is.
    const opened = { id: s.openedBy, here: on ? on.openedBy === undefined : s.openedBy !== s.owner || owner.here, on: on?.openedBy }
    const who = v.role === 'any' ? [owner, to, opened] : [v.role === 'owner' ? owner : v.role === 'to' ? to : opened]
    const hit = v.v.some((a) => { const away = agentRef(a); return who.some((w) => (away ? !w.here && w.id === away.id && (w.on ?? away.machine) === away.machine : w.here && w.id === a)) })
    return v.not ? !hit : hit
  },
  tags: (s, v) => (v.how === 'all' ? v.v.every((t) => s.tags.includes(t)) : v.how === 'none' ? !v.v.some((t) => s.tags.includes(t)) : v.v.some((t) => s.tags.includes(t))),
  // A folder of another machine is only a name here: with nothing else in it, the condition is off.
  dir: (s, v, _now, env) => { if (v.every((d) => farName(d) !== undefined)) return true; const owner = ownerHere(s), d = owner ? env?.folderOf?.(owner) : undefined; return d !== undefined && v.includes(d) },
  desk: () => true, // the place's, never the rules': desk-rules.ts
  // A hibernated issue comes in only when it is asked for; a suspended one comes in by its stage or by its rest (it keeps its column).
  mom: (s, v) => (s.stage !== 'closed' && s.rest === 'hibernated' ? v.includes('hibernated') : v.includes(s.stage) || (s.stage !== 'closed' && s.rest === 'suspended' && v.includes('suspended'))),
  date: (s, v, now) => {
    const at = v.by === 'opened' ? s.created : s.updated
    if (v.k === 'range') { const day = dayKey(new Date(at)); return (!v.a || day >= v.a) && (!v.b || day <= v.b) }
    const d = daysAgo(at, now)
    return v.k === '0' ? d === 0 : v.k[0] === '>' ? d > Number(v.k.slice(1)) : d <= Number(v.k)
  },
  text: (s, v) => { const h = haystack(s); return wordsOf(v).every((w) => h.includes(w)) },
}

/** Whether one summary passes the filter; `skip` leaves one condition out (to count what each choice would add). */
export function passes(f: Filter, s: Summary, now: number, skip?: Cond, env?: Env): boolean {
  // A hibernated issue is out of every board that does not name `hibernated` (the issues' own default list leaves it out too).
  if (s.stage !== 'closed' && s.rest === 'hibernated' && !f.mom?.includes('hibernated')) return false
  for (const k of ORDER) {
    if (k === skip || !hasCond(f, k)) continue
    if (!(TEST[k] as Test<Cond>)(s, f[k] as never, now, env)) return false
  }
  return true
}

// ---- the sentence -------------------------------------------------------------------------------

const alt = (xs: readonly string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ou ${xs.at(-1)}`)
const both = (xs: readonly string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} e ${xs.at(-1)}`)
const MONTHS = 'jan fev mar abr mai jun jul ago set out nov dez'.split(' ')
const isoBr = (s: string | undefined): string => (s ? `${Number(s.slice(8))} ${MONTHS[Number(s.slice(5, 7)) - 1] ?? ''}` : '')
const DATE_SAY: Record<string, string> = { '0': 'hoje', '7': 'nos últimos 7 dias', '30': 'nos últimos 30 dias', '>7': 'há mais de 7 dias', '>30': 'há mais de 30 dias' }

type Say<K extends Cond> = (v: NonNullable<Filter[K]>, name: (slot: string) => string, deskName: (id: string) => string, many: ManyDesks | undefined) => string
const SAY: { [K in Cond]: Say<K> } = {
  me: (v) => ({ any: 'que esperam por você', q: 'com pergunta para você', d: 'com entrega para você' })[v],
  agent: (v, name) => {
    const n = alt(v.v.map((a) => agentWord(a, name)))
    return v.not
      ? { any: 'sem ', owner: 'não dirigidas por ', to: 'que não são para ', opened: 'não abertas por ' }[v.role] + n
      : { any: 'com ', owner: 'dirigidas por ', to: 'para ', opened: 'abertas por ' }[v.role] + n
  },
  tags: (v) => `${v.how === 'none' ? 'sem ' : 'com '}${v.v.length > 1 ? `as ${TAG_WORD.many} ` : `a ${TAG_WORD.one} `}${(v.how === 'all' ? both : alt)(v.v)}`,
  dir: (v) => `${v.length > 1 ? 'dos projetos ' : 'do projeto '}${alt(v.map(dirName))}${v.every((d) => farName(d) !== undefined) ? ` (${DIR_OFF})` : ''}`,
  desk: (v, _name, deskName, many) => alt(v.map((d) => (d === HERE ? 'desta mesa' : d === NONE ? 'sem mesa' : `da mesa ${deskWord(d, deskName, many)}`))),
  date: (v) => (v.k === 'range'
    ? `${v.by === 'opened' ? 'abertas ' : 'mexidas '}${v.a && v.b ? `de ${isoBr(v.a)} a ${isoBr(v.b)}` : v.a ? `desde ${isoBr(v.a)}` : `até ${isoBr(v.b)}`}`
    : `${v.by === 'opened' ? 'abertas ' : v.k[0] === '>' ? 'paradas ' : 'mexidas '}${DATE_SAY[v.k]}`),
  mom: (v) => {
    const word = (t: Moment): string => (t === 'suspended' || t === 'hibernated' ? PAUSE_MANY[t] : STAGE_MANY[t])
    const rests = RESTS.filter((r) => v.includes(r))
    const on = STAGES.filter((t) => v.includes(t)), off = STAGES.filter((t) => !v.includes(t))
    if (rests.length > 0) {
      if (on.length === 0) return `em ${alt(rests.map(word))}`
      return isOpenSet(on) ? `em aberto e ${both(rests.map(word))}` : `em ${alt([...on, ...rests].map(word))}`
    }
    return isOpenSet(on) ? 'em aberto' : off.length === 0 ? 'em qualquer momento' : off.length <= 2 ? `menos ${both(off.map(word))}` : `em ${alt(on.map(word))}`
  },
  text: (v) => `com ${both(v.trim().split(/\s+/).map((w) => `“${w}”`))}`,
}

/** The filter as a sentence: "que esperam por você, com a etiqueta x, em aberto". `names` gives the name of a slot id. `many`: which names more than one desk here has. */
export function lineOf(f: Filter, names: (slot: string) => string, deskName: (id: string) => string = (id) => id, many?: ManyDesks): string {
  const parts = conds(f).map((k) => (SAY[k] as Say<Cond>)(f[k] as never, names, deskName, many))
  return parts.join(', ') || 'todas as issues, sem filtro'
}
