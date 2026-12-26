// What the screen "O que eu crio viaja" and its notice know: the rows the extensions give, whether each could be read, and what she
// asked of them. Each row is asked, fails and is tried again by itself. No clock runs here: a wait is only for an answer she just gave.
import { TRAVEL_KEY } from '../manifest.ts'
import type { TravelFeed, TravelRowKind, TravelRowView, TravelSource } from './travel-feed.ts'
import { kindKey, noticeOf, sentence, T } from './travels-rules.ts'

export interface TravelsDeps {
  feed: TravelFeed
  /** The one setting, as it is saved. */
  on(): boolean
  /** Saves a setting of the sync; rejects with the words when it was refused. */
  save(key: string, value: boolean): Promise<void>
  /** Whether this machine is connected to the sync; undefined: not known yet. */
  linked(): boolean | undefined
  connect(): void
  /** She was told what turning it off means, and wants it. */
  sureOff(): Promise<boolean>
  wait(ms: number): Promise<void>
}

export interface RowNow {
  kind: TravelRowKind
  source: TravelSource
  view: TravelRowView | undefined
  /** What she asked for and is being done: `carry`, or an act of a thing (`<id> <n>`). */
  busy?: string
  /** What went wrong, in words; `at`: the thing it was about. `again`: asking the row again may mend it. */
  failure?: { text: string; at?: string; again?: true }
}
interface Kept { busy?: string | undefined; failure?: RowNow['failure'] | undefined }

/** tetherd reads settings.json again when the disk tells it, or within five seconds: how long an answer just saved is asked about. */
const SEEN_IN = [150, 350, 1000, 2000, 3000] as const
const words = (e: unknown): string => sentence(e instanceof Error ? e.message : String(e))

export class Travels {
  private readonly d: TravelsDeps
  private readonly kept = new Map<TravelRowKind, Kept>()
  private readonly looking = new Map<TravelSource, Promise<void>>()
  private readonly following = new Map<TravelSource, { dispose(): void }>()
  private readonly listeners = new Set<() => void>()
  private readonly feedSub: { dispose(): void }
  /** The one setting is being changed. */
  turning = false
  turnFailure: string | undefined

  constructor(deps: TravelsDeps) {
    this.d = deps
    this.feedSub = deps.feed.onDidChange(() => { this.follow(); this.changed() })
    this.follow()
  }

  get on(): boolean { return this.d.on() }
  get linked(): boolean | undefined { return this.d.linked() }
  connect(): void { this.d.connect() }

  rows(): RowNow[] {
    return this.d.feed.sources().map((source) => {
      const k = this.kept.get(source.kind)
      return { kind: source.kind, source, view: source.view(this.on), ...(k?.busy !== undefined ? { busy: k.busy } : {}), ...(k?.failure ? { failure: k.failure } : {}) }
    })
  }

  onDidChange(l: () => void): { dispose(): void } { this.listeners.add(l); return { dispose: () => { this.listeners.delete(l) } } }
  /** Something this does not follow by itself changed: the setting, or the connection. */
  changed(): void { for (const l of [...this.listeners]) l() }

  /** Every row asks its own daemon, each alone. Never rejects. */
  async look(kinds?: readonly TravelRowKind[]): Promise<void> {
    await Promise.all(this.d.feed.sources().filter((s) => !kinds || kinds.includes(s.kind)).map((s) => this.read(s)))
  }

  /** Her "levar" of a kind: saved first, for this machine and the others, and only then is its extension asked. */
  async carry(kind: TravelRowKind): Promise<void> {
    const source = this.sourceOf(kind)
    const key = kindKey(kind)
    if (!source || key === undefined || this.kept.get(kind)?.busy !== undefined) return
    this.keep(kind, { busy: 'carry', failure: undefined })
    let failure: RowNow['failure']
    try {
      await this.d.save(key, true)
      failure = await this.seen(source, (v) => v.state !== 'ask')
    } catch (e) { failure = { text: words(e) } }
    this.keep(kind, { busy: undefined, failure })
  }

  /** The one setting. The issues follow it from the next start; the others are asked now. */
  async turn(on: boolean): Promise<void> {
    if (this.turning) return
    this.turning = true
    this.turnFailure = undefined
    this.changed()
    try {
      if (on || await this.d.sureOff()) {
        await this.d.save(TRAVEL_KEY, on)
        await Promise.all(this.d.feed.sources().map(async (s) => {
          if (kindKey(s.kind) === undefined) await this.read(s)
          else this.keep(s.kind, { failure: await this.seen(s, (v) => v.state === 'soon' || v.blocked !== undefined || (v.state !== 'off') === on) })
        }))
      }
    } catch (e) { this.turnFailure = words(e) }
    this.turning = false
    this.changed()
  }

  /** An act over one thing of a row; its refusal is said by the thing. */
  async act(kind: TravelRowKind, wait: string, n: number): Promise<void> {
    const act = this.sourceOf(kind)?.view(this.on)?.waits.find((w) => w.id === wait)?.acts?.[n]
    if (!act || this.kept.get(kind)?.busy !== undefined) return
    this.keep(kind, { busy: `${wait} ${n}`, failure: undefined })
    let failure: RowNow['failure']
    try { await act.run() } catch (e) { failure = { text: words(e), at: wait } }
    this.keep(kind, { busy: undefined, failure })
  }

  dispose(): void {
    this.feedSub.dispose()
    for (const f of this.following.values()) f.dispose()
    this.following.clear()
    this.listeners.clear()
  }

  private sourceOf(kind: TravelRowKind): TravelSource | undefined { return this.d.feed.sources().find((s) => s.kind === kind) }
  private keep(kind: TravelRowKind, k: Kept): void { this.kept.set(kind, { ...this.kept.get(kind), ...k }); this.changed() }

  private read(s: TravelSource): Promise<void> {
    const now = this.looking.get(s)
    if (now) return now
    const p = (async () => {
      let failure: RowNow['failure']
      try { await s.look() } catch (e) { failure = { text: words(e), again: true } }
      this.looking.delete(s)
      this.keep(s.kind, { failure })
    })()
    this.looking.set(s, p)
    return p
  }

  /** Asks until the extension says it read what was just saved. */
  private async seen(s: TravelSource, ok: (v: TravelRowView) => boolean): Promise<RowNow['failure']> {
    // One that was already on its way may have read the settings before.
    await this.looking.get(s)
    for (let n = 0; ; n++) {
      try { await s.look() } catch (e) { return { text: words(e), again: true } }
      const v = s.view(this.on)
      if (v && ok(v)) return undefined
      if (n === SEEN_IN.length) return { text: T.noAnswer, again: true }
      await this.d.wait(SEEN_IN[n]!)
    }
  }

  private follow(): void {
    const now = new Set(this.d.feed.sources())
    for (const [s, sub] of this.following) if (!now.has(s)) { sub.dispose(); this.following.delete(s); this.kept.delete(s.kind) }
    for (const s of now) if (!this.following.has(s)) this.following.set(s, s.onDidChange(() => { this.changed() }))
  }
}

export interface NoticeDeps {
  travels: Travels
  /** What was told, kept from one start to the next. */
  told: { read(): readonly string[]; write(keys: readonly string[]): void }
  /** The screen is in front of her: what it shows needs no notice. */
  watched(): boolean
  show(text: string): void
  /** Runs once, a little later: the rows answer one after the other, and one notice speaks for all. Returns how to give it up. */
  later(run: () => void): () => void
}
/** The most that is remembered as told; the oldest go first. */
const TOLD = 2000

/** The one quiet notice: with the setting on and this machine connected, what is new among what waits for her, once. */
export class TravelNotice {
  private readonly d: NoticeDeps
  private readonly sub: { dispose(): void }
  private cancel: (() => void) | undefined

  constructor(deps: NoticeDeps) {
    this.d = deps
    this.sub = deps.travels.onDidChange(() => { this.cancel ??= deps.later(() => { this.cancel = undefined; this.check() }) })
  }

  private check(): void {
    const { travels, told } = this.d
    if (!travels.on || travels.linked !== true) return
    const before = told.read()
    const { keys, text } = noticeOf(travels.rows(), new Set(before))
    if (keys.length === 0) return
    told.write([...before, ...keys].slice(-TOLD))
    if (text !== undefined && !this.d.watched()) this.d.show(text)
  }

  dispose(): void { this.sub.dispose(); this.cancel?.() }
}
