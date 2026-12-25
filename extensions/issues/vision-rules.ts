// The vision of an issue lives in its description, in the `## Visão` block: that text is the only source, and these are the rules
// to read it, to write it back and to tie the deliverables to its topics. Pure: the daemon, the screen and the board share them.
// No text of the person is ever lost: what is neither the phrase nor a topic comes out as `rest`, a write touches only the lines
// of what changed, and a write that would not read back as asked is refused with the description as it was.
import { cut, IssueError } from './rules.ts'

/** A topic. `implicit`: its id is not written in the text (or repeats an earlier one), so it was given by position. */
export interface VisionTopic { id: string; text: string; implicit: boolean }
/** `phrase` is '' when there is none. `rest` is all the other text of the block, in order, with LF. */
export interface Vision { phrase: string; topics: VisionTopic[]; rest: string }
/** What to write. Left out: stays as it is. Empty: is taken away. A topic without an id is new. */
export interface VisionDraft { phrase?: string; topics?: readonly { id?: string; text: string }[] }

const bad = (why: string): IssueError => new IssueError('bad-arg', `${why}. Nada foi gravado.`)

// ---- lines -----------------------------------------------------------------------------------

interface Line { t: string; eol: string }
/** `fence`: which fenced code block the line belongs to, its marks included; 0 is none. */
interface Scan { lines: Line[]; fence: number[]; open: string | undefined }

const splitLines = (text: string): Line[] => Array.from(text.matchAll(/([^\n]*?)(\r?\n|$)/g), (m) => ({ t: m[1]!, eol: m[2]! })).filter((l) => l.t !== '' || l.eol !== '')
const joinLines = (lines: readonly Line[]): string => lines.map((l) => l.t + l.eol).join('')
const eolOf = (text: string): string | undefined => /\r?\n/.exec(text)?.[0]
const blank = (l: Line | undefined): boolean => l !== undefined && l.t.trim() === ''
const indentOf = (t: string): number => /^[ \t]*/.exec(t)![0].replace(/\t/g, '    ').length

function scan(text: string): Scan {
  const lines = splitLines(text)
  let open: string | undefined
  let count = 0
  const fence = lines.map(({ t }) => {
    if (open !== undefined) {
      const end = /^\s*(`{3,}|~{3,})\s*$/.exec(t)?.[1]
      if (end && end[0] === open[0] && end.length >= open.length) open = undefined
      return count
    }
    // A fence may open right after a list mark; a backtick fence carries no backtick in its info.
    const start = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)*(`{3,}(?=[^`]*$)|~{3,})/.exec(t)?.[1]
    if (!start) return 0
    open = start
    return ++count
  })
  return { lines, fence, open }
}

const TOP_TITLE_RE = /^ {0,3}##?(?:[ \t]|$)/
const VISION_TITLE_RE = /^ {0,3}##[ \t]+[*_]*visao(?:\s*$|\s*[^\s\p{L}\p{N}]|\s+d(?:[oa]s?|e)(?![\p{L}\p{N}]))/iu
const isVisionTitle = (t: string): boolean => VISION_TITLE_RE.test(t.normalize('NFD').replace(/\p{M}/gu, ''))

/** The line after the fenced block that line `i` is in, or just the next line. */
function pass(fence: readonly number[], i: number): number {
  const of = fence[i++]
  if (of) while (fence[i] === of) i++
  return i
}

/** The lines of the block, title included: [from, to). */
function findBlock({ lines, fence }: Scan): { from: number; to: number } | undefined {
  const from = lines.findIndex((l, i) => !fence[i] && isVisionTitle(l.t))
  if (from < 0) return undefined
  const end = lines.findIndex((l, i) => i > from && !fence[i] && TOP_TITLE_RE.test(l.t))
  return { from, to: end < 0 ? lines.length : end }
}

// ---- reading ---------------------------------------------------------------------------------

const BULLET_RE = /^( {0,3}[-*+][ \t]+)(?=\S)/
const ANY_BULLET_RE = /^[ \t]*[-*+][ \t]+\S/
const LONE_BULLET_RE = /^ {0,3}[-*+][ \t]*$/
const RULE_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const NUMBER_RE = /^\s*\d{1,9}[.)]\s+\S/
/** A line that starts something other than a paragraph: a title, a quote, a table, a rule, a list. */
const startsBlock = (t: string): boolean => /^ {0,3}(?:#{1,6}(?:\s|$)|>|\|)/.test(t) || RULE_RE.test(t) || ANY_BULLET_RE.test(t) || LONE_BULLET_RE.test(t)

const SEP = String.raw`(?:\s*:|\.(?=[\s*_]|$)|\s*[–—]|\s*-(?=[\s*_]|$))`
const N = String.raw`v0*([1-9]\d{0,5})`
const LABEL_RE = new RegExp(String.raw`^${N}${SEP}\s*`, 'i')
const BOLD_LABEL_RE = new RegExp(String.raw`^(\*{1,3}|_{1,3})${N}(?:\1${SEP}|${SEP}\1)\s*`, 'i')
/** The bold opens at the label and closes further on, so it belongs to the text too. */
const BOLD_ITEM_RE = new RegExp(String.raw`^(\*{1,3}|_{1,3})${N}${SEP}\s*`, 'i')

/** The label of an item: its number, how it is written ('' when it cannot be kept apart from the text) and the text after it. */
function labelOf(body: string): { n: number; raw: string; text: string } | undefined {
  const plain = LABEL_RE.exec(body)
  if (plain) return { n: Number(plain[1]), raw: plain[0], text: body.slice(plain[0].length) }
  const bold = BOLD_LABEL_RE.exec(body)
  if (bold) return { n: Number(bold[2]), raw: bold[0], text: body.slice(bold[0].length) }
  const whole = BOLD_ITEM_RE.exec(body)
  return whole ? { n: Number(whole[2]), raw: '', text: whole[1]! + body.slice(whole[0].length) } : undefined
}

const phraseOf = (text: string): string => text.split('\n').map((l) => l.trim()).filter(Boolean).join(' ')

/** The text of a topic: wrapped lines become one; lines with a shape of their own (a list, a blank, code) stay apart, without the common indent. */
function topicText(text: string): string {
  const [first = '', ...more] = text.trim().split(/\r?\n/).map((l) => l.trimEnd())
  if (![first, ...more].some((l) => l === '' || startsBlock(l.trim()) || NUMBER_RE.test(l) || /^\s*(?:`{3}|~{3})/.test(l))) return [first, ...more].map((l) => l.trim()).join(' ')
  const indent = Math.min(...more.filter(Boolean).map((l) => /^\s*/.exec(l)![0].length))
  return [first, ...more.map((l) => l.slice(indent))].join('\n')
}

/** A piece of the block: lines [from, to), never ending in a blank. */
interface Span { from: number; to: number }
/** A topic with its place: `mark` is its bullet as written, `label` its own label ('' when it has none to keep), `body` the first line after both. */
interface Placed extends VisionTopic, Span { mark: string; label: string; body: string }
interface Parsed { vision: Vision; phrase: Span | undefined; placed: Placed[] }

/** The items of the bulleted list that starts at `at`, and the line after it. */
function listAt({ lines, fence }: Scan, at: number, end: number): { items: Span[]; next: number } {
  const base = indentOf(lines[at]!.t)
  const items: Span[] = []
  let item: Span | undefined
  let next = at
  for (let i = at; i < end;) {
    const { t } = lines[i]!
    if (t.trim() === '') { i++; continue }
    const deep = indentOf(t) >= base + 2 || (indentOf(t) > base && !blank(lines[i - 1]))
    if (BULLET_RE.test(t) && indentOf(t) < base + 2 && !RULE_RE.test(t)) items.push(item = { from: i, to: i + 1 })
    else if (LONE_BULLET_RE.test(t) && !deep) item = undefined
    else if (!deep) break
    // A fence goes whole with the item that opened it.
    i = next = pass(fence, i)
    if (item) item.to = next
  }
  return { items, next }
}

function parse(s: Scan, block: Span): Parsed {
  const { lines, fence } = s
  let phrase: Span | undefined
  const lists: { items: Span[]; near: boolean }[] = []
  // `near`: nothing but the phrase came before. `listed`: a list came before, so a paragraph is no longer the phrase.
  let near = true
  let listed = false
  for (let i = block.from + 1; i < block.to;) {
    const { t } = lines[i]!
    if (t.trim() === '') { i++; continue }
    if (BULLET_RE.test(t) && !RULE_RE.test(t)) {
      const { items, next } = listAt(s, i, block.to)
      lists.push({ items, near })
      near = false
      listed = true
      i = next
    } else if (!phrase && !listed && !fence[i] && !startsBlock(t) && !NUMBER_RE.test(t)) {
      const from = i++
      while (i < block.to && !blank(lines[i]) && !fence[i] && !startsBlock(lines[i]!.t) && !/^\s*1[.)]\s/.test(lines[i]!.t)) i++
      phrase = { from, to: i }
    } else {
      listed ||= NUMBER_RE.test(t) && !fence[i]
      near = false
      i = pass(fence, i)
    }
  }

  const itemOf = (span: Span) => {
    const first = lines[span.from]!.t
    const mark = BULLET_RE.exec(first)![1]!
    const label = labelOf(first.slice(mark.length))
    return { ...span, mark, label, body: label ? label.text : first.slice(mark.length) }
  }
  const read = lists.map((l) => ({ near: l.near, items: l.items.map(itemOf) }))
  const labelled = read.filter((l) => l.items.some((i) => i.label))
  const items = (labelled.length > 0 ? labelled : read.filter((l) => l.near)).flatMap((l) => l.items)
  let top = Math.max(0, ...items.map((i) => i.label?.n ?? 0))
  const seen = new Set<number>()
  const placed = items.map(({ label, ...i }): Placed => {
    const own = label !== undefined && !seen.has(label.n)
    const n = own ? label.n : ++top
    seen.add(n)
    const text = topicText([i.body, ...lines.slice(i.from + 1, i.to).map((l) => l.t)].join('\n'))
    return { ...i, id: `v${n}`, text, implicit: !own, label: own ? label.raw : '' }
  })

  const taken = new Set<number>()
  for (const span of phrase ? [phrase, ...placed] : placed) for (let i = span.from; i < span.to; i++) taken.add(i)
  const chunks: string[] = []
  let chunk: string[] = []
  for (let i = block.from + 1; i <= block.to; i++) {
    if (i < block.to && !taken.has(i)) { chunk.push(lines[i]!.t); continue }
    const text = chunk.join('\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd()
    if (text) chunks.push(text)
    chunk = []
  }
  return {
    vision: { phrase: phrase ? phraseOf(joinLines(lines.slice(phrase.from, phrase.to))) : '', topics: placed.map(({ id, text, implicit }) => ({ id, text, implicit })), rest: chunks.join('\n\n') },
    phrase,
    placed,
  }
}

/** The vision written in a description; undefined when there is no block. Every word of the block is in the phrase, in a topic or in the rest. */
export function readVision(description: string): Vision | undefined {
  const s = scan(description)
  const block = findBlock(s)
  return block && parse(s, block).vision
}

/** The whole block as text, title included, without the blank lines after it. */
export function visionText(description: string): string | undefined {
  const s = scan(description)
  const block = findBlock(s)
  return block && joinLines(s.lines.slice(block.from, block.to)).trimEnd()
}

/** The description without the block: the explicit way to take a vision away. The rest stays byte by byte. */
export function withoutVision(description: string): string {
  const s = scan(description)
  const block = findBlock(s)
  return block ? joinLines([...s.lines.slice(0, block.from), ...s.lines.slice(block.to)]) : description
}

/** The description in three pieces, which put together are it byte by byte. Without a block it is all `after`: a vision written later goes above it. */
export function visionPieces(description: string): { before: string; vision: string; after: string } {
  const s = scan(description)
  const block = findBlock(s)
  if (!block) return { before: '', vision: '', after: description }
  const { lines } = s
  return { before: joinLines(lines.slice(0, block.from)), vision: joinLines(lines.slice(block.from, block.to)), after: joinLines(lines.slice(block.to)) }
}

// ---- writing ---------------------------------------------------------------------------------

/** Puts a block above a description. Text that has no title of its own gets `## Descrição`, or the block would swallow it. */
function putAbove(block: string, description: string): string {
  const eol = eolOf(description) ?? eolOf(block) ?? '\n'
  const { open } = scan(block)
  const head = (open === undefined ? block : `${block}\n${open}`).replace(/\r?\n/g, eol)
  if (description.trim() === '') return head + eol
  const first = splitLines(description).find((l) => !blank(l))!
  return `${head}${eol}${eol}${TOP_TITLE_RE.test(first.t) ? '' : `## Descrição${eol}${eol}`}${description}`
}

/** Swaps the whole description. A new text without a vision keeps the old block, on top; with one, the new text is what counts. */
export function swapDescription(before: string, next: string): string {
  const block = visionText(before)
  return block === undefined || visionText(next) !== undefined ? next : putAbove(block, next)
}

/** Swaps the whole block for another text, which must be one block with its title. The rest of the description stays byte by byte. */
export function swapVisionText(description: string, text: string): string {
  const s = scan(description)
  const block = findBlock(s)
  const eol = eolOf(description) ?? eolOf(text) ?? '\n'
  const clean = text.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd()
  if (block && visionText(description) === clean) return description
  const wanted = clean.replace(/\r?\n/g, eol)
  let after: string
  if (block) {
    const old = joinLines(s.lines.slice(block.from, block.to))
    const tail = old.slice(old.trimEnd().length)
    after = joinLines(s.lines.slice(0, block.from)) + wanted + tail + joinLines(s.lines.slice(block.to))
  } else after = putAbove(wanted, description)
  if (visionText(after) !== wanted || (block && withoutVision(after) !== withoutVision(description))) {
    throw bad('o texto da visão precisa ser um bloco só: começar pelo título "## Visão", sem outro título de nível 1 ou 2 e sem bloco de código aberto')
  }
  return after
}

/** Equal but for how many blank lines part the paragraphs. */
const oneGap = (text: string): string => text.replace(/\n(?:[ \t]*\n)+/g, '\n\n')

/** Takes lines away without leaving two blank gaps, and without gluing what was apart. */
function takeOut(lines: Line[], { from, to }: Span, eol: string): void {
  lines.splice(from, to - from)
  const prev = lines[from - 1]
  if (blank(prev)) while (blank(lines[from])) lines.splice(from, 1)
  else if (prev && lines[from] && !blank(lines[from]) && !TOP_TITLE_RE.test(prev.t) && !BULLET_RE.test(lines[from]!.t)) lines.splice(from, 0, { t: '', eol })
}

/** Puts lines at `at`, apart from their neighbours when `apart`. */
function putIn(lines: Line[], at: number, texts: readonly string[], eol: string, apart: boolean): void {
  const fresh = texts.map((t): Line => ({ t, eol }))
  if (apart && at > 0 && !blank(lines[at - 1])) fresh.unshift({ t: '', eol })
  if (apart && lines[at] && !blank(lines[at])) fresh.push({ t: '', eol })
  const prev = lines[at - 1]
  if (prev && prev.eol === '') { prev.eol = eol; fresh.at(-1)!.eol = '' }
  lines.splice(at, 0, ...fresh)
}

/** The lines of a topic. Unchanged text keeps its lines as they are, and only gains the label it lacks. */
function topicLines(id: string, text: string, was: Placed | undefined, lines: readonly Line[], mark: string): string[] {
  if (was && was.text === text) {
    const raw = lines.slice(was.from, was.to).map((l) => l.t)
    return was.implicit ? [`${was.mark}${id}: ${was.body}`, ...raw.slice(1)] : raw
  }
  const [first, ...more] = text.split('\n')
  const label = was?.label ? (was.body === '' ? `${was.label.trimEnd()} ` : was.label) : `${id}: `
  const pad = ' '.repeat(indentOf(was?.mark ?? mark) + 2)
  return [`${was?.mark ?? mark}${label}${first}`, ...more.map((l) => (l === '' ? '' : pad + l))]
}

/**
 * Writes the phrase and the topics into the description, and gives the new description. Only what changed is touched: the same
 * content gives back the same text. Implicit topics get their label only when the list changes. A removed topic renumbers nobody,
 * and a new one gets a number above every label of the text and every id in `used` (the topics the deliverables name).
 */
export function writeVision(description: string, draft: VisionDraft, used: Iterable<string> = []): string {
  const s = scan(description)
  const block = findBlock(s)
  const was: Parsed = block ? parse(s, block) : { vision: { phrase: '', topics: [], rest: '' }, phrase: undefined, placed: [] }
  const phrase = draft.phrase === undefined ? was.vision.phrase : phraseOf(draft.phrase)
  const old = new Map(was.placed.map((t) => [t.id, t]))
  let top = Math.max(0, ...[...old.keys(), ...used].map((id) => Number(/^v(\d+)$/i.exec(id)?.[1] ?? 0)))
  const given = new Set<string>()
  const topics = (draft.topics ?? was.vision.topics).map(({ id, text }) => {
    if (id !== undefined && !old.has(id)) throw bad(`o tópico ${id} não existe na visão desta issue; um tópico novo vai sem id`)
    if (id !== undefined && given.has(id)) throw bad(`o tópico ${id} veio duas vezes`)
    if (id !== undefined) given.add(id)
    const clean = topicText(text)
    if (clean === '' && (id === undefined || old.get(id)!.text !== '')) throw bad(`${id === undefined ? 'um tópico novo' : `o tópico ${id}`} veio sem texto; para tirar um tópico, deixe-o fora da lista`)
    return { id: id ?? `v${++top}`, text: clean }
  })

  const samePhrase = phrase === was.vision.phrase
  const sameTopics = topics.length === was.placed.length && topics.every((t, i) => t.id === was.placed[i]!.id && t.text === was.placed[i]!.text)
  if (samePhrase && sameTopics) return description

  let after: string
  if (!block) {
    const list = topics.flatMap((t) => topicLines(t.id, t.text, undefined, [], '- ')).join('\n')
    after = putAbove(['## Visão', phrase, list].filter(Boolean).join('\n\n'), description)
  } else {
    const eol = eolOf(description) ?? '\n'
    const lines = s.lines.map((l) => ({ ...l }))
    const swap = (span: Span, texts: readonly string[]): void => {
      const last = lines[span.to - 1]!.eol
      // A line that stays as it was keeps its own line end.
      const fresh = texts.map((t, i): Line => ({ t, eol: lines[span.from + i]?.t === t && span.from + i < span.to ? lines[span.from + i]!.eol : eol }))
      fresh.at(-1)!.eol = last
      if (fresh.length > 1) for (const l of fresh.slice(0, -1)) l.eol ||= eol
      lines.splice(span.from, span.to - span.from, ...fresh)
    }
    // From the bottom up, so the places above stay right.
    if (!sameTopics) {
      const kept = topics.filter((t) => old.has(t.id))
      const slots = was.placed.filter((p) => kept.some((t) => t.id === p.id))
      const mark = was.placed[0]?.mark ?? '- '
      const loose = was.placed.length > 1 && was.placed.slice(1).every((p) => blank(s.lines[p.from - 1]))
      const write = (t: { id: string; text: string }): string[] => topicLines(t.id, t.text, old.get(t.id), s.lines, mark)
      /** The new topics that follow each kept one; index 0 holds those that come before all of them. */
      const runs: (typeof topics)[] = [[]]
      for (const t of topics) if (old.has(t.id)) runs.push([]); else runs.at(-1)!.push(t)
      const linesOf = (run: typeof topics): string[] => run.flatMap((t, i) => [...(loose && i > 0 ? [''] : []), ...write(t)])
      const insertAfter = (at: number, run: typeof topics): void => { if (run.length > 0) putIn(lines, at, [...(loose ? [''] : []), ...linesOf(run)], eol, false) }
      for (const p of [...was.placed].reverse()) {
        const i = slots.indexOf(p)
        const firstOfAll = p === was.placed[0]
        if (i >= 0) {
          insertAfter(p.to, runs[i + 1]!)
          swap(p, write(kept[i]!))
          if (i === 0 && runs[0]!.length > 0) putIn(lines, p.from, [...linesOf(runs[0]!), ...(loose ? [''] : [])], eol, false)
        } else if (slots.length === 0 && firstOfAll && topics.length > 0) swap(p, linesOf(topics))
        else takeOut(lines, p, eol)
      }
      if (was.placed.length === 0) {
        let at = was.phrase?.to ?? block.from + 1
        if (!was.phrase) while (at < block.to && blank(lines[at])) at++
        putIn(lines, at, linesOf(topics), eol, true)
      }
    }
    if (!samePhrase) {
      if (!was.phrase) {
        let at = block.from + 1
        while (blank(lines[at])) at++
        putIn(lines, at, [phrase], eol, true)
      } else if (phrase) swap(was.phrase, [phrase])
      else takeOut(lines, was.phrase, eol)
    }
    after = joinLines(lines)
  }

  // The proof: what was written is what will be read, and nothing around it moved. Taking away the phrase or every topic may
  // promote the text that was next to it, so then only the rest of the description is compared.
  const now = readVision(after)
  const took = (phrase === '' && was.vision.phrase !== '') || (topics.length === 0 && was.placed.length > 0)
  const asked = (phrase === '' || now?.phrase === phrase) && (topics.length === 0 || (now?.topics.length === topics.length && topics.every((t, i) => now.topics[i]!.id === t.id && now.topics[i]!.text === t.text)))
  const around = block ? (took || oneGap(now?.rest ?? '') === oneGap(was.vision.rest)) && withoutVision(after) === withoutVision(description) : now?.rest === '' && withoutVision(after).endsWith(description.trim() === '' ? '' : description)
  if (!asked || !around) throw bad(`a visão não seria lida de volta como foi escrita (${cut(phrase || topics[0]?.text || '', 60)}); tire do começo do texto marcas como "- ", "#", ">" ou "1.", e feche os blocos de código`)
  return after
}

// ---- deliverables ----------------------------------------------------------------------------

/** What the `why` of a deliverable says: the topics it serves and the reason. */
export interface WhyLink { topics: string[]; reason: string }

const WHY_LINK_RE = /^\s*(v\d+(?:\s*(?:[,;]|\se\s)\s*v\d+)*)\s*(?:$|[|:,;–—]|\.(?=\s|$)|-\s)\s*/i
/** A reason that would be read as something else is written after a bar of its own. */
const needsBar = (reason: string): boolean => reason.startsWith('|') || WHY_LINK_RE.test(reason)

/** Reads the topics at the start of a `why`. Without them there, the whole text is the reason. */
export function readWhy(why: string | undefined): WhyLink {
  const text = (why ?? '').trim()
  const m = WHY_LINK_RE.exec(text)
  if (m) return { topics: [...new Set(Array.from(m[1]!.matchAll(/\d+/g), ([n]) => `v${Number(n)}`))], reason: text.slice(m[0].length).trim() }
  const barred = /^\|\s+([\s\S]*)$/.exec(text)?.[1]
  return { topics: [], reason: barred !== undefined && needsBar(barred) ? barred : text }
}

/** Writes a `why` that `readWhy` reads back the same: `v1, v2 | reason`. */
export function writeWhy({ topics, reason }: WhyLink): string {
  const text = reason.trim()
  if (topics.length === 0) return needsBar(text) ? `| ${text}` : text
  return topics.join(', ') + (text ? ` | ${text}` : '')
}

/** The deliverables of each topic, the topics with none, and the deliverables that serve no topic of the vision. */
export interface VisionCoverage { topics: { id: string; deliverables: string[] }[]; uncovered: string[]; outside: string[] }

/** Crosses the vision with the deliverables. A topic that is gone does not count; without topics, nothing is outside. */
export function coverVision(vision: Vision | undefined, deliverables: readonly { id: string; why?: string | undefined }[]): VisionCoverage {
  const by = new Map((vision?.topics ?? []).map((t): [string, string[]] => [t.id, []]))
  const outside: string[] = []
  if (by.size > 0) {
    for (const d of deliverables) {
      const live = readWhy(d.why).topics.filter((id) => by.has(id))
      for (const id of live) by.get(id)!.push(d.id)
      if (live.length === 0) outside.push(d.id)
    }
  }
  const topics = [...by].map(([id, ids]) => ({ id, deliverables: ids }))
  return { topics, uncovered: topics.filter((t) => t.deliverables.length === 0).map((t) => t.id), outside }
}
