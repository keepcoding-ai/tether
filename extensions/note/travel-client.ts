// The window's side of the notes that travel (#84): the state tetherd keeps (daemon/travel.ts), the band of each open note, the tabs that
// follow a file the mirror gave another name, and what tetherd cannot see by itself: a rename, and both versions kept in the editor.
// With the notes not travelling it only knows so: one request when tetherd connects.
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import type { NoteBandView } from '../../app/renderer/note-panel.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { EXT_ID, TRAVEL_KEY, TRAVEL_KIND_KEYS } from '../sync/manifest.ts'
import { bandView, type BandActs } from './travel-band.ts'
import { bandOf, travels, type NotesTravel } from './travel-rules.ts'

interface OpenNote { readonly path: string; setPath(path: string): void; setBand(view: NoteBandView | undefined): void; settle(): Promise<boolean>; awaitedChanged(): Promise<void> }
export interface TravelClientDeps {
  notes(): Iterable<OpenNote>
  noteByPath(path: string): OpenNote | undefined
  previewsOf(path: string): { setPath(path: string): void }[]
  writeBeside(path: string, text: string): Promise<{ ok: true; path: string } | { ok: false; message: string }>
}
export interface TravelClient extends IDisposable {
  /** What tetherd last said. */
  state(): NotesTravel | undefined
  onDidChange(l: () => void): IDisposable
  /** Tells tetherd to read the settings again, and counts the notes. Rejects with the words for her. */
  look(): Promise<void>
  /** A request whose answer is the state after it. Rejects with the words for her. */
  say(name: string, args: unknown): Promise<void>
  /** Whether the note at `path` is one of those that travel. */
  has(path: string): boolean
  /** What the file at `path`, which is not there, is: `undefined` when it is not one of those that travel. */
  awaits(path: string): Promise<'removed' | 'waiting'> | undefined
  /** The band of a note that was opened, or has another path. */
  draw(note: OpenNote): void
  keepBeside(path: string, text: string): Promise<{ ok: true } | { ok: false; message: string }>
  renamed(from: string, to: string): void
}

const SETTINGS: readonly string[] = [`extensions.${EXT_ID}.${TRAVEL_KEY}`, `extensions.${EXT_ID}.${TRAVEL_KIND_KEYS.notes}`, 'extensions.note.personalFolder']
const plain = (path: string): string => path.replaceAll('\\', '/').toLowerCase()
const same = (a: string, b: string): boolean => plain(a) === plain(b)

export function followTravel(ui: Pick<TetherUi, 'daemon' | 'configuration' | 'openers'>, d: TravelClientDeps): TravelClient {
  let state: NotesTravel | undefined
  let disposed = false
  const listeners = new Set<() => void>()

  /** By the note that was to go. Kept here: the look that refuses may also draw the band again. */
  const refusals = new Map<string, string>()

  const draw = (note: OpenNote): void => {
    const band = bandOf(state, note.path, same)
    note.setBand(bandView(band, actsOf(note), band?.kind === 'versions' ? refusals.get(band.other.id) : undefined))
  }
  const actsOf = (note: OpenNote): BandActs => ({
    beside: path => ui.openers.open(path, { side: true, source: true, root: state?.folder ?? '' }),
    merged: async (stays, goes) => {
      // What is still in an editor is not in the file that would be taken away, nor in the one that stays.
      for (const n of [note, d.noteByPath(goes.path)]) if (n && !await n.settle()) throw new Error('Uma das duas ainda tem texto por gravar. Tente de novo.')
      try {
        const next = await ui.daemon.request<NotesTravel>('travel-merged', { stays, goes: goes.id, seen: goes.hash })
        refusals.delete(goes.id)
        take(next)
      } catch (e) {
        refusals.set(goes.id, e instanceof Error ? e.message : String(e))
        for (const n of d.notes()) draw(n)
        throw e
      }
    },
    held: (id, answer) => say('travel-held', { id, say: answer }),
  })
  async function say(name: string, args?: unknown): Promise<void> { take(await ui.daemon.request<NotesTravel>(name, args)) }
  function take(next: NotesTravel): void {
    if (disposed) return
    // The notes are counted only when it is asked for: until the next time, the last count holds.
    state = next.total === undefined && state?.total !== undefined && next.state !== 'off' && same(next.folder, state.folder) ? { ...next, total: state.total } : next
    for (const n of d.notes()) { draw(n); void n.awaitedChanged() }
    for (const l of [...listeners]) l()
  }

  let asking = false
  let again = false
  async function ask(name: 'travel' | 'travel-look'): Promise<void> {
    if (asking) { again = true; return }
    asking = true
    try {
      take(await ui.daemon.request<NotesTravel>(name))
      while (again) { again = false; take(await ui.daemon.request<NotesTravel>('travel')) }
    } catch { /* tetherd away, or one with no such request: asked again on the next connection */ } finally { asking = again = false }
  }

  const has = (path: string): boolean => state?.state === 'on' && !state.elsewhere && plain(path).startsWith(`${plain(state.folder).replace(/\/+$/, '')}/`)
  const awaits = (path: string): Promise<'removed' | 'waiting'> | undefined => {
    if (!has(path) || !travels(path.replaceAll('\\', '/').slice(state!.folder.replace(/[\\/]+$/, '').length + 1))) return undefined
    return ui.daemon.request<{ removed: boolean }>('travel-path', { path }).then((r): 'removed' | 'waiting' => (r.removed ? 'removed' : 'waiting'), (): 'waiting' => 'waiting')
  }
  const tell = (name: string, args: unknown): void => { ui.daemon.request(name, args).catch(() => { /* found by the text at the next look */ }) }

  const subs = [
    ui.daemon.onConnected?.(() => { void ask('travel') }),
    ui.daemon.onEvent('travel', () => { void ask('travel') }),
    ui.daemon.onEvent<{ from: string; to: string }>('travel-renamed', ({ from, to }) => {
      const open = [...d.notes()].filter(n => same(n.path, from))
      if (open.length === 0) for (const p of d.previewsOf(from)) p.setPath(to)
      for (const n of open) n.setPath(to)
    }),
    // Saved in settings.json, which tetherd reads but hears no change of.
    ui.configuration.onDidChange(({ keys }) => { if (keys.some(k => SETTINGS.some(s => s === k || s.startsWith(`${k}.`)))) void ask('travel-look') }),
  ]
  return {
    has, awaits, draw,
    state: () => state,
    onDidChange(l) { listeners.add(l); return { dispose: () => { listeners.delete(l) } } },
    async look() {
      await say('travel-look')
      if (state?.state !== 'off') await say('travel', { count: true })
    },
    say,
    async keepBeside(path, text) {
      const r = await d.writeBeside(path, text)
      if (r.ok) tell('travel-both', { note: path, other: r.path })
      return r.ok ? { ok: true } : r
    },
    renamed(from, to) { if (has(from) || has(to)) tell('travel-renamed', { from, to }) },
    dispose() { disposed = true; listeners.clear(); for (const s of subs) s?.dispose() },
  }
}
