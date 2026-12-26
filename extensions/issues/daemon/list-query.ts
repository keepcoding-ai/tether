// What both records of the issues answer alike: the filters, the order, the pages and the counts of `list`, and the words of a
// refusal over an attachment. No disk and no memory of its own: whoever holds the summaries gives them.
import { safeAttachmentName } from '../../../app/shared/records/names.ts'
import { canReturn, ISSUE_ID_RE, IssueError } from '../rules.ts'
import type { Stage, Summary } from '../schema.ts'
import { issueNo } from '../words.ts'
import type { ListPage, ListQuery } from './store.ts'

const LIST_DEFAULT = 50
const LIST_MAX = 200

export const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
/** What `text` searches, folded; an issue with no number yet is not found by one. */
export const haystackOf = (s: Summary): string => fold([s.number > 0 ? `${issueNo(s.number)} ${s.number} issue#${s.number}` : '', s.title, ...s.tags, s.ownerName ?? ''].join('\n'))
const pauseAsked = (q: ListQuery): boolean => q.pause !== undefined || q.batch !== undefined || q.canReturn !== undefined
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

type Position = Pick<Summary, 'updated' | 'id'>
/** Newest first; the id breaks ties, so a cursor is exact. */
export const byNewest = (a: Position, b: Position): number => compare(b.updated, a.updated) || compare(a.id, b.id)

function readCursor(cursor: string): Position {
  const [updated, id, ...rest] = cursor.split('|')
  if (!updated || !id || rest.length > 0 || !ISSUE_ID_RE.test(id)) throw new IssueError('bad-arg', `cursor: "${cursor}" não é um cursor de list; use o next da página anterior, ou tire o cursor para começar do início`)
  return { updated, id }
}

export interface Picker {
  /** Counts a summary and keeps it when the filters want it. */
  take(s: Summary, haystack: string): void
  counts: Record<Stage, number>
  openOnly: boolean
  /** The closed ones are needed: they are listed, or a filter decides how many of them count. */
  needsClosed: boolean
  /** The page, once every summary was taken. */
  page(shown: (s: Summary) => Summary): Omit<ListPage, 'broken'>
}

/** One `list`: `closed` says whether an issue is closed, `at` is now. */
export function pick(q: ListQuery, closed: (id: string) => boolean, at: number): Picker {
  const words = fold(q.text ?? '').split(/\s+/).filter((w) => w !== '')
  const tag = q.tag === undefined ? undefined : fold(q.tag)
  const from = q.cursor === undefined ? undefined : readCursor(q.cursor)
  const openOnly = q.open_only === true
  const wanted = (stage: Stage): boolean => !(openOnly && stage === 'closed') && (q.stage?.length ? q.stage.includes(stage) : q.closed === true || stage !== 'closed')
  const counts: Record<Stage, number> = { planning: 0, impeded: 0, doing: 0, presenting: 0, closed: 0 }
  let hibernated = 0
  const asked = pauseAsked(q)
  const hits: Summary[] = []
  const filtered = q.owner !== undefined || q.to !== undefined || q.channel !== undefined || q.desk !== undefined || q.workflow !== undefined || q.with_you === true || tag !== undefined || words.length > 0 || asked || q.number !== undefined
  return {
    counts, openOnly,
    // `open_only` never reads them, filtered or not, and answers no count of them.
    needsClosed: !openOnly && (wanted('closed') || filtered),
    take(s, haystack) {
      if (q.number !== undefined && s.number !== q.number) return
      if (q.owner !== undefined && s.owner !== q.owner) return
      if (q.to !== undefined && s.to !== q.to) return
      if (q.channel !== undefined && s.channel !== q.channel) return
      if (q.desk !== undefined && s.desk !== q.desk) return
      if (q.workflow !== undefined && s.wfFrom?.includes(q.workflow) !== true) return
      if (q.with_you && s.withYou === 0) return
      if (tag !== undefined && !s.tags.some((t) => fold(t) === tag)) return
      if (!words.every((w) => haystack.includes(w))) return
      if (q.pause !== undefined && (q.pause === 'any' ? s.pause === undefined : s.pause?.kind !== q.pause)) return
      if (q.batch !== undefined && s.pause?.batch !== q.batch) return
      if (q.canReturn !== undefined && (s.pause === undefined || canReturn(s.pause, closed, at) !== q.canReturn)) return
      // A hibernated issue is out of sight (list and counts) unless a pause filter or its own number asks for it.
      if (s.pause?.kind === 'hibernated' && !asked && q.with_you !== true && q.number === undefined) { hibernated++; return }
      counts[s.stage]++
      // What waits for the person in a closed one is a choice between versions, which nobody else can tell her.
      if (wanted(s.stage) || (q.with_you && s.stage === 'closed' && !openOnly && !q.stage?.length && s.choices !== undefined)) hits.push(s)
    },
    page(shown) {
      hits.sort(byNewest)
      const rest = from === undefined ? hits : hits.filter((s) => byNewest(from, s) < 0)
      const issues = rest.slice(0, Math.min(Math.max(1, q.limit ?? LIST_DEFAULT), LIST_MAX)).map(shown)
      const last = issues.at(-1)
      return { issues, total: hits.length, counts, ...(last && rest.length > issues.length ? { next: `${last.updated}|${last.id}` } : {}), hibernated }
    },
  }
}

/** What an attachment refusal says: the cause and the next step. */
const ATTACH_WORDS = {
  'bad-name': 'o nome do arquivo não serve (vazio, escondido ou só separadores); passe name com um nome simples, como notas.md',
  'no-source': 'não há arquivo no path dado; confira o caminho (um arquivo desta máquina, não uma pasta) e repita',
  'no-attachment': 'não há anexo com esse nome nesta issue; veja os nomes com `read`',
  'other-file': 'o anexo com esse nome já é outro arquivo, ou foi tirado da issue; nada foi gravado. Veja os anexos com `read`',
} as const

export const attachFail = (code: keyof typeof ATTACH_WORDS): IssueError => new IssueError(code, ATTACH_WORDS[code])

export function wantPlainName(name: string): string {
  const safe = safeAttachmentName(name)
  if (!safe || safe !== name) throw attachFail('bad-name')
  return safe
}
