// The names, the order and the reserve of the journal of one channel, as the lines of it tell them (travel-names.ts, travel-order.ts). Pure.
import { aboutOf, arrivalKey, hasMark, isLineName, keyOf, numberOf, type JournalLine, type Me } from './travel-names.ts'
import { later, momentOf, nextMoment, type Moment } from './travel-order.ts'

/**
 * What this machine knows of the journal of one channel: fed with every line of it, in the order of the journal, it knows their
 * names, the order the next one takes and which are of a reserved conversation. A position the journal skips is a line that a crash
 * cut: nothing may point at it.
 */
export class Book {
  readonly me: Me
  last = 0
  moment: Moment | undefined
  #seqs = new Map<string, number>()
  #keys = new Map<number, string>()
  #marked = new Map<string, number[]>()
  #holes = new Set<number>()
  #reserved = new Set<number>()
  #reserving = false
  constructor(me: Me) { this.me = me }

  /** Takes in the next line of the journal and gives it back with its order and, when it is of a reserved conversation, saying so. */
  add<T extends JournalLine>(l: T): T {
    for (let s = this.last + 1; s < l.seq; s++) this.#holes.add(s)
    this.last = Math.max(this.last, l.seq)
    const moment = momentOf(l) ?? nextMoment(this.moment, l.at)
    this.moment = later(this.moment, moment)
    if (l.away) {
      const key = arrivalKey(l.away.id, l.away.maquina, l.release && moment)
      if (!this.#seqs.has(key)) {
        this.#seqs.set(key, l.seq)
        if (!l.release && hasMark(l.away.id)) this.#marked.set(l.away.id, [...(this.#marked.get(l.away.id) ?? []), l.seq])
      }
      this.#keys.set(l.seq, key)
    } else if (l.event?.type === 'reserve') this.#reserving = true
    else if (l.event?.type === 'unreserve' || l.event?.type === 'close') this.#reserving = false
    // The journal marks the speeches of a reserved conversation, not its polls, nor an edit (which carries the text).
    const about = aboutOf(l)
    const reserved = l.reserved === true || (!l.away && this.#reserving) || (about !== undefined && this.#reserved.has(about))
    if (reserved) this.#reserved.add(l.seq)
    const { em: _em, era: _era, ...rest } = l
    return {
      ...rest, at: l.at ?? moment.em,
      ...(l.at !== undefined && moment.em !== l.at ? { em: moment.em } : {}), ...(moment.era ? { era: moment.era } : {}), ...(reserved ? { reserved: true } : {}),
    } as unknown as T
  }

  #own(seq: number): string { return `${seq + (this.me.shift ?? 0)}${this.me.machine === this.me.home ? '' : `-${this.me.mark}`}` }
  #ownSeq(name: string): number | undefined {
    const seq = numberOf(name) - (this.me.shift ?? 0)
    return this.has(seq) && !this.#keys.has(seq) && this.#own(seq) === name ? seq : undefined
  }
  has(seq: number): boolean { return seq >= 1 && seq <= this.last && !this.#holes.has(seq) }
  /** The name of a line, as the screens, the agents and the links say it. */
  nameOf(seq: number): string | undefined { return this.has(seq) ? this.#keys.get(seq)?.split('@')[0] ?? this.#own(seq) : undefined }
  /** How a line of this machine points at it. */
  refOf(seq: number): string | undefined {
    if (!this.has(seq)) return undefined
    const key = this.#keys.get(seq)
    const mine = `@${this.me.machine}`
    return key === undefined ? this.#own(seq) : key.endsWith(mine) ? key.slice(0, -mine.length) : key
  }
  /** The position here of what a line of `machine` points at; undefined: it has not arrived. */
  seqOfRef(ref: string, machine: string): number | undefined {
    const [name = '', of = machine] = ref.split('@')
    if (!isLineName(name)) return undefined
    const key = keyOf(name, of)
    return this.#seqs.get(key) ?? (key === name || of === this.me.machine ? this.#ownSeq(name) : undefined)
  }
  /** Whether an arrived line is already in the journal. */
  arrived(key: string): boolean { return this.#seqs.has(key) }
  /** The position of a name someone wrote. `ambiguous`: two machines have the same mark here, and it is not guessed. */
  seqOf(name: string): number | 'ambiguous' | undefined {
    if (!isLineName(name)) return undefined
    if (!hasMark(name)) return this.seqOfRef(name, this.me.machine)
    const own = this.#ownSeq(name)
    const all = [...(this.#marked.get(name) ?? []), ...(own === undefined ? [] : [own])]
    return all.length > 1 ? 'ambiguous' : all[0]
  }
}
