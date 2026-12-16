// `tether://workflow/<id>` in a channel's speech, drawn as the citations' card: "workflow compartilhado", <name>, "N regras" (the channels'
// `provideSpeechBits`, the same path the issue quotes take: speech-quote.ts). Cost follows what is seen: a chip asks for its name only
// once its slot is in view (`env.watch`), through the extension's ONE small name map (workflow-names.ts), which is read once for all the
// chips and not once per chip; a chip out of view marks itself old and pays when it comes back. No timer, no polling, no subscription of
// its own besides the map's "replaced" sign, taken with the first chip and given back with the last.
import type { SpeechBitProvider } from '../../channels/renderer/embed.ts'
import { parseTetherUrl } from '../../../app/shared/tether-url.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { QuoteEnv } from './speech-quote.ts'
import { chipText, GONE_TEXT, rulesWord } from './swf-rules.ts'

const SHARED_WORD = 'workflow compartilhado'
import type { SharedInfo } from './wf-rules.ts'

/** The part of the name map the chips read. */
export interface ChipNames {
  get(id: string): Promise<SharedInfo | 'gone' | 'failed'>
  onDidChange(listener: () => void): IDisposable
}

export interface ChipHost {
  /** Opens (or brings forward) the workflow's tab. */
  open(id: string): void
}

interface Chip {
  readonly slot: HTMLElement
  readonly token: string
  readonly id: string
  visible: boolean
  /** What is drawn is not what the map says now. */
  stale: boolean
  watcher?: IDisposable
  /** The reading this chip waits for: an answer of an older one is dropped. */
  run: number
}

export class WorkflowChips implements SpeechBitProvider {
  private readonly names: ChipNames
  private readonly env: QuoteEnv
  private readonly host: ChipHost
  private readonly chips = new Set<Chip>()
  private sub: IDisposable | undefined
  private disposed = false

  constructor(names: ChipNames, env: QuoteEnv, host: ChipHost) {
    this.names = names
    this.env = env
    this.host = host
  }

  /** How many chips are alive, and whether the map's sign is heard (for the tests). */
  get alive(): number { return this.chips.size }
  get listening(): boolean { return this.sub !== undefined }

  dispose(): void {
    this.disposed = true
    this.sub?.dispose()
    this.sub = undefined
    for (const c of this.chips) c.watcher?.dispose()
    this.chips.clear()
  }

  /** The link is the whole thing: no token of plain text. */
  find(): ReadonlyArray<{ start: number; end: number }> { return [] }

  draw(token: string, slot: HTMLElement): boolean {
    if (this.disposed) return false
    const link = parseTetherUrl(token)
    if (link?.kind !== 'workflow') return false
    const chip: Chip = { slot, token, id: link.id, visible: false, stale: true, run: 0 }
    slot.className = 'is-quote'
    this.paintPlain(chip)
    this.chips.add(chip)
    this.sub ??= this.names.onDidChange(() => { this.replaced() })
    chip.watcher = this.env.watch(slot, (visible) => { this.moved(chip, visible) })
    return true
  }

  // ---- seeing and reading ------------------------------------------------------------------

  private moved(chip: Chip, visible: boolean): void {
    if (!this.env.live(chip.slot)) { this.drop(chip); return }
    chip.visible = visible
    if (visible && chip.stale) this.resolve(chip)
  }

  private drop(chip: Chip): void {
    chip.watcher?.dispose()
    this.chips.delete(chip)
    if (this.chips.size === 0) { this.sub?.dispose(); this.sub = undefined }
  }

  private resolve(chip: Chip): void {
    const run = ++chip.run
    void this.names.get(chip.id).then((answer) => {
      if (this.disposed || chip.run !== run) return
      if (!this.env.live(chip.slot)) { this.drop(chip); return }
      chip.stale = false
      if (answer === 'failed') { chip.stale = true; this.paintPlain(chip); return }
      if (answer === 'gone') this.paintGone(chip)
      else this.paintFound(chip, answer)
    })
  }

  /** The map was replaced: the chips in view ask again, the others wait to be seen. */
  private replaced(): void {
    for (const chip of [...this.chips]) {
      if (!this.env.live(chip.slot)) { this.drop(chip); continue }
      chip.stale = true
      if (chip.visible) this.resolve(chip)
    }
  }

  // ---- drawing -----------------------------------------------------------------------------

  private span(cls: string, ...kids: Array<Node | string>): HTMLElement {
    const s = this.env.make('span')
    s.className = cls
    s.append(...kids)
    return s
  }

  /** The card of the issues' citations (issues.css `.is-cit`): "workflow compartilhado" on top, the name in bold, how many rules at the right. */
  private paintFound(chip: Chip, w: SharedInfo): void {
    const b = this.env.make('button')
    b.className = 'is-cit'
    b.title = `${chipText(w.name, w.rules)}\nAbrir o workflow compartilhado`
    b.dataset.workflow = w.id
    b.append(
      this.span('is-cit-src', this.env.icon('list-checks'), this.span('is-cit-ti', SHARED_WORD)),
      this.span('is-cit-q', w.name),
      this.span('is-cit-st', rulesWord(w.rules)),
    )
    b.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); this.host.open(chip.id) })
    chip.slot.dataset.state = 'found'
    chip.slot.replaceChildren(b)
  }

  /** Gone: a quiet card that opens nothing, never an error box. */
  private paintGone(chip: Chip): void {
    chip.slot.dataset.state = 'missing'
    chip.slot.replaceChildren(this.span('is-cit is-cit-gone', this.span('is-cit-q', GONE_TEXT)))
  }

  /** Before the reading, or when it could not be made: the link as it was written, still a way to open the tab (which says what it knows). */
  private paintPlain(chip: Chip): void {
    const b = this.env.make('button')
    b.className = 'is-quote-btn is-quote-plain'
    b.textContent = chip.token
    b.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); this.host.open(chip.id) })
    chip.slot.dataset.state = 'plain'
    chip.slot.replaceChildren(b)
  }
}
