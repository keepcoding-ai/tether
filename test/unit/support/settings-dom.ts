// The real settings screen (extensions/settings-screen/renderer.ts) on the stand-in page (channel-dom.ts): its page is made by
// the type it registers, as the core makes it. The configuration is a stand-in in memory: the list is answered at once unless
// the test says otherwise, and every write or reset waits until the test answers it. No file, no service.
import type { SettingEntry, SettingsList, SettingWriteResult } from '../../../app/shared/api.ts'
import type { SettingSchema, SettingValue } from '../../../app/shared/vscode-configuration-registry.ts'
import type { PaneWork, PaneWorkDeclaration } from '../../../app/renderer/pane-work.ts'
import { FakeElement, loadView, page } from './channel-dom.ts'

export interface Screen extends Partial<PaneWork> {
  readonly element: FakeElement
  init(p: unknown): void
  refresh(): Promise<void>
  dispose(): void
}

interface PaneType { work?: PaneWorkDeclaration; create(): Screen; has(id: string): boolean }
interface ScreenModule { activate(ui: unknown): Array<{ dispose(): void }> }

let mod: ScreenModule

/** Only what the screen writes with `innerHTML`: tags with plain attributes, closed ones, and `input` with no end. */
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
      if (tag !== 'input') at = e
    }
  }
}

export async function loadSettings(): Promise<void> {
  mod = await loadView<ScreenModule>('extensions/settings-screen/renderer.ts')
  Object.defineProperty(FakeElement.prototype, 'innerHTML', { configurable: true, set(this: FakeElement, html: string) { parse(this, html) } })
  // The screen tells its controls apart by their class; on the stand-in page they are all one.
  for (const [name, tag] of [['HTMLInputElement', 'INPUT'], ['HTMLButtonElement', 'BUTTON']] as const) {
    const value = class { static [Symbol.hasInstance](e: unknown): boolean { return e instanceof FakeElement && e.tagName === tag } }
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
}

export const entry = (key: string, schema: SettingSchema, value: SettingValue = schema.default): SettingEntry =>
  ({ key, node: 'core', nodeTitle: 'Aparência', schema, value, configured: false })

export const SIZE = 'test.size'
export const NAME = 'test.name'
export const FLAG = 'test.flag'
export const MODE = 'test.mode'

export const sizeSchema = (over: object = {}): SettingSchema => ({ type: 'integer', default: 10, min: 5, max: 100, title: 'Tamanho', ...over })

/** A write or a reset with no answer yet. */
export interface Call { name: 'set' | 'reset'; key: string; value?: SettingValue; ok(): Promise<void>; refuse(message?: string): Promise<void>; fail(message?: string): Promise<void> }

export class SettingsHouse {
  entries: SettingEntry[] = [
    entry(SIZE, sizeSchema()),
    entry(NAME, { type: 'string', default: 'nada', title: 'Nome' }),
    entry(FLAG, { type: 'boolean', default: false, title: 'Chave' }),
    entry(MODE, { type: 'string', default: 'a', enum: ['a', 'b'], title: 'Modo' }),
  ]
  errors: SettingsList['errors'] = []
  calls: Call[] = []
  /** The lists wait for `answerLists`; each has what was true when it was asked. */
  loading = false
  broken = false
  /** A write that works tells everybody before its answer, as main does; otherwise only when the test calls `changed`. */
  tells = true
  type!: PaneType
  readonly hooks = new Map<string, (...args: never[]) => unknown>()
  private lists: Array<() => void> = []
  private listener: () => void = () => {}
  private readonly alive = new Set<Screen>()
  private handles: Array<{ dispose(): void }> = []
  private count = 0

  start(): void {
    const none = { dispose() {} }
    this.handles = mod.activate({
      configuration: {
        all: () => this.all(),
        set: (key: string, value: SettingValue) => this.call('set', key, value),
        reset: (key: string) => this.call('reset', key),
        openFile() {}, onReveal: () => none,
        onDidChange: (l: () => void) => { this.listener = l; return none },
      },
      panes: { register: (t: PaneType) => { this.type = t; return none }, close() {} },
      commands: { registerCommand: () => none },
      test: { expose: (name: string, fn: (...args: never[]) => unknown) => { this.hooks.set(name, fn) } },
    })
  }

  private all(): Promise<SettingsList> {
    if (this.broken) return Promise.reject(new Error('no list'))
    const list = structuredClone({ entries: this.entries, errors: this.errors })
    return this.loading ? new Promise(resolve => { this.lists.push(() => { resolve(list) }) }) : Promise.resolve(list)
  }

  private call(name: Call['name'], key: string, value?: SettingValue): Promise<SettingWriteResult> {
    return new Promise((resolve, reject) => {
      this.calls.push({
        name, key, ...(value === undefined ? {} : { value }),
        ok: async () => {
          const e = this.entries.find(x => x.key === key)
          if (e && name === 'set') this.put(key, value!)
          else if (e) { e.value = e.schema.default; e.configured = false }
          if (this.tells) this.listener()
          resolve({ ok: true })
          await settle()
        },
        refuse: async (message = 'Recusado.') => { resolve({ ok: false, message }); await settle() },
        fail: async (message = 'boom') => { reject(new Error(message)); await settle() },
      })
    })
  }

  /** The value in force, with nobody told. */
  put(key: string, value: SettingValue): void {
    const e = this.entries.find(x => x.key === key)!
    e.value = value
    e.configured = true
  }

  get sent(): string[] { return this.calls.map(c => (c.name === 'set' ? `${c.key}=${String(c.value)}` : `${c.key}:reset`)) }

  /** Something changed in the file or in the registry. */
  async changed(): Promise<void> { this.listener(); await settle() }

  async answerLists(): Promise<void> {
    this.loading = false
    for (const l of this.lists.splice(0)) l()
    await settle()
  }

  async open(): Promise<Screen> {
    const screen = this.type.create()
    this.alive.add(screen)
    page.body.append(screen.element)
    screen.init({ params: {}, title: 'Configurações', api: { id: `settings:${++this.count}`, isActive: false, onDidActiveChange: () => ({ dispose() {} }) } })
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
}

export async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise(resolve => { setImmediate(resolve) })
}

const rowOf = (screen: Screen, key: string): FakeElement => {
  const row = screen.element.querySelector(`.st-item[data-key="${key}"]`)
  if (!row) throw new Error(`no row ${key}`)
  return row
}
export const hasRow = (screen: Screen, key: string): boolean => screen.element.querySelector(`.st-item[data-key="${key}"]`) !== null
export const control = (screen: Screen, key: string): FakeElement => rowOf(screen, key).querySelector('.st-ctl')!
export const text = (screen: Screen, key: string): string => control(screen, key).value
export const error = (screen: Screen, key: string): string => rowOf(screen, key).querySelector('.st-err')!.textContent
export const reset = (screen: Screen, key: string): void => { rowOf(screen, key).querySelector('.st-reset')!.click() }

export function type(screen: Screen, key: string, value: string): FakeElement {
  const c = control(screen, key)
  c.focus()
  c.value = value
  c.fire('input')
  return c
}

export { page }
