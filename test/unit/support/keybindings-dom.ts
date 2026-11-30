// The real shortcuts screen (extensions/keybindings-screen/renderer.ts) on the stand-in page (channel-dom.ts): its page is
// made by the type it registers, as the core makes it. The key table, the commands and the file are stand-ins in memory:
// what the screen applies is kept in `applied`, what it would write is only counted, and nothing reads or writes a real
// keybindings.json. What is typed in tests is never put in a message.
import type { PaneWork, PaneWorkDeclaration } from '../../../app/renderer/pane-work.ts'
import type { KbCommandInfo } from '../../../app/renderer/keybindings-rules.ts'
import { KeyTable, type Chord, type Keybinding, type Where } from '../../../app/renderer/shortcuts.ts'
import { FakeElement, loadView, page } from './channel-dom.ts'

export interface Screen extends Partial<PaneWork> {
  readonly element: FakeElement
  init(p: unknown): void
  focus(): void
  refresh(): void
  recordSelected(): void
  snapshot(): { dialog: { command: string; keys: string; where: Where[]; conflict: string; terminal: string; note?: string } | undefined }
  dispose(): void
}

interface PaneType { work?: PaneWorkDeclaration; create(): Screen; has(id: string): boolean; focus?(id: string): void }
interface ScreenModule { activate(ui: unknown): Array<{ dispose(): void }> }

let mod: ScreenModule

const VOID = new Set(['input', 'br'])

/** Only what the screen writes with `innerHTML`: tags with plain attributes, closed ones, and `input` and `br` with no end. */
function parse(into: FakeElement, html: string): void {
  into.replaceChildren()
  let at = into
  for (const [, end, tag, attrs = '', text] of html.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/g)) {
    if (text !== undefined) { if (text.trim()) at.append(text) } else if (end) at = at.parentElement ?? into
    else {
      const e = new FakeElement(tag!)
      for (const [, name, value = ''] of attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
        if (name === 'class') e.className = value
        else if (name === 'hidden') e.hidden = true
        else e.setAttribute(name!, value)
      }
      at.append(e)
      if (!VOID.has(tag!)) at = e
    }
  }
}

export async function loadKeybindings(): Promise<void> {
  mod = await loadView<ScreenModule>('extensions/keybindings-screen/renderer.ts')
  Object.defineProperty(FakeElement.prototype, 'innerHTML', { configurable: true, set(this: FakeElement, html: string) { parse(this, html) } })
  teach(FakeElement.prototype as unknown as Teachable)
}

interface Teachable {
  querySelectorAll(selectors: string): FakeElement[]
  matches(selectors: string): boolean
  is(compound: string): boolean
  addEventListener(type: string, fn: (ev: Record<string, unknown>) => void): void
}

/**
 * What a browser does and the stand-in page does not, so the screen runs on it as it is: an attribute value with no quotes
 * in a selector (`[data-x=ok]`) and a handler set as a property (`el.onclick = fn`, `el.onkeydown = fn`).
 */
function teach(proto: Teachable): void {
  const quote = (selectors: string): string => selectors.replace(/\[([\w-]+)=([^\]"]+)\]/g, '[$1="$2"]')
  const all = proto.querySelectorAll
  const matches = proto.matches
  proto.querySelectorAll = function (this: FakeElement, selectors: string) { return all.call(this, quote(selectors)) }
  proto.matches = function (this: FakeElement, selectors: string) { return matches.call(this, quote(selectors)) }
  // A tag with a digit in it (`h3`): the stand-in reads only its letters.
  const is = proto.is
  proto.is = function (this: FakeElement, compound: string) {
    const tag = /^[a-zA-Z][a-zA-Z0-9]*/.exec(compound)?.[0]
    return tag && /\d/.test(tag) ? this.tagName === tag.toUpperCase() && is.call(this, compound.slice(tag.length)) : is.call(this, compound)
  }
  for (const type of ['click', 'keydown']) {
    const key = Symbol(`on${type}`)
    Object.defineProperty(proto, `on${type}`, {
      configurable: true,
      get(this: Record<symbol, unknown>) { return this[key] },
      set(this: FakeElement & Record<symbol, unknown>, fn: ((ev: Record<string, unknown>) => void) | null) {
        if (this[key] === undefined) this.addEventListener(type, ev => { (this[key] as ((ev: Record<string, unknown>) => void) | null)?.(ev) })
        this[key] = fn
      },
    })
  }
}

export const ctrlAlt = (code: string): Chord => ({ ctrl: true, alt: true, code })
export const bind =(command: string, code: string, where: Where[] = ['window']): Keybinding => ({ keys: [ctrlAlt(code)], command, where, source: 'default' })

/** A key pressed in a field, as `chordOfEvent` reads it. */
export function keyEvent(code: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { key: code.replace(/^Key|^Digit/, ''), code, ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, repeat: false, ...over }
}
export const plain = (key: string, over: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ key, code: key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, ...over })

export const ALPHA = 'cmd.alpha'
export const BETA = 'cmd.beta'
export const GAMMA = 'cmd.gamma'

export class KeysHouse {
  commands: KbCommandInfo[] = [
    { id: ALPHA, title: 'Comando Alfa', group: 'App' },
    { id: BETA, title: 'Comando Beta', group: 'App' },
    { id: GAMMA, title: 'Comando Gama', group: 'App' },
  ]
  /** The table in force: Alfa has two keys, Beta one, Gama none. */
  bindings: Keybinding[] = [bind(ALPHA, 'Digit1'), bind(ALPHA, 'Digit2'), bind(BETA, 'Digit3')]
  /** Every table the screen applied. */
  applied: Keybinding[][] = []
  /** How many times it would have written the file. */
  writes = 0
  writeFails = false
  /** The table does not take what the screen applies. */
  applyThrows = false
  type!: PaneType
  readonly commandRuns = new Map<string, () => void>()
  private fileListeners = new Set<() => void>()
  private readonly alive = new Set<Screen>()
  private handles: Array<{ dispose(): void }> = []
  private count = 0
  /** The pane that is active: the last one made. */
  lastId: string | undefined

  start(): void {
    const none = { dispose() {} }
    this.handles = mod.activate({
      ipc: () => ({ invoke: (name: string) => { if (name === 'write') this.writes++; return Promise.resolve(this.writeFails ? { ok: false, message: 'falhou' } : { ok: true }) } }),
      keybindings: {
        commands: () => this.commands,
        table: () => new KeyTable(this.bindings),
        apply: (next: Keybinding[]) => { if (this.applyThrows) throw new Error('not taken'); this.applied.push(next); this.bindings = next },
        defaults: () => [],
        file: () => ({ path: '', warnings: [] }),
        fixed: () => [],
        onDidChangeFile: (l: () => void) => { this.fileListeners.add(l); return { dispose: () => { this.fileListeners.delete(l) } } },
      },
      panes: {
        register: (t: PaneType) => { this.type = t; return none }, close() {}, peekedScreen: () => undefined, peekScreen: () => undefined,
        activeId: () => this.lastId, focus() {}, showTabMenu() {}, move() {},
      },
      menus: { context() {} },
      openers: { open: () => Promise.resolve() },
      commands: { registerCommand: (id: string, fn: () => void) => { this.commandRuns.set(id, fn); return none } },
      test: { expose() {} },
    })
  }

  /** The table changes with nobody told: another screen applied it and the file's echo has not come. */
  change(next: Keybinding[]): void { this.bindings = next }

  /** The file was read again. */
  fileChanged(): void { for (const l of [...this.fileListeners]) l() }

  /** A screen made and shown, as the core makes it (synchronous: a move builds the destination in one stretch). */
  make(id = `keybindings:${++this.count}`): Screen {
    const screen = this.type.create()
    this.alive.add(screen)
    page.body.append(screen.element)
    this.lastId = id
    screen.init({ params: {}, title: 'Atalhos', api: { id, isActive: false, onDidActiveChange: () => ({ dispose() {} }) } })
    return screen
  }

  async open(): Promise<Screen> {
    const screen = this.make()
    await settle()
    return screen
  }

  gone(screen: Screen): void {
    this.alive.delete(screen)
    screen.dispose()
    screen.element.remove()
  }

  end(): void {
    for (const s of [...this.alive]) this.gone(s)
    for (const h of this.handles) h.dispose()
  }

  get lastApplied(): Keybinding[] | undefined { return this.applied.at(-1) }
}

export async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise(resolve => { setImmediate(resolve) })
}

/** The rows of a command, in the order they are listed. */
export const rowsOf = (s: Screen, command: string): FakeElement[] => s.element.querySelectorAll(`tr.r[data-command="${command}"]`)

/** Clicks "Gravar atalho" (or "Adicionar") of the n-th row of a command. */
export function openDialog(s: Screen, command: string, how: 'edit' | 'add' = 'edit', n = 0): void {
  rowsOf(s, command)[n]!.querySelector(`button[data-a="${how}"]`)!.click()
}

export const veil = (s: Screen): FakeElement => s.element.querySelector('.kb-veil')!
export const cap = (s: Screen): FakeElement | null => veil(s).querySelector('.cap')
export const okButton = (s: Screen): FakeElement | null => veil(s).querySelector('[data-x="ok"]')
export const cancelButton = (s: Screen): FakeElement | null => veil(s).querySelector('[data-x="c"]')
export const list = (s: Screen): FakeElement => s.element.querySelector('.kb-list')!
export const dialogOpen = (s: Screen): boolean => !veil(s).hidden

/** Types a key into the open dialog's field. */
export function press(s: Screen, code: string, over: Record<string, unknown> = {}): void { cap(s)!.fire('keydown', keyEvent(code, over)) }
export function pressPlain(el: FakeElement, key: string, over: Record<string, unknown> = {}): void { el.fire('keydown', plain(key, over)) }
export function whereButton(s: Screen, where: Where): FakeElement { return veil(s).querySelector(`.where button[data-w="${where}"]`)! }

export { page }
