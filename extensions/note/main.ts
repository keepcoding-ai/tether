// The note extension's Electron-main side (F9 slice 1): the files of the note tabs and the HTML preview's isolation,
// on the bus `ext:note:*` (extensions/note/ipc.ts) instead of the core's bespoke `note:*` / `htmlpreview:*` channels.
// The renderer owns the editor and the debounce; this side owns the disk (atomic writes, the folder watcher, the two
// OS file dialogs, the repositories whose ".gitignore" question was declined) and the webview guard of the previews.
// The implementations stay in app/main/note-files.ts and app/main/html-preview-main.ts (the keybindings screen
// shares the watcher class until it becomes an extension, F9 slice 3).
import { dialog } from 'electron'
import { join } from 'node:path'
import type { TetherMain } from '../../app/main/ext-api.ts'
import { mainExecutor } from '../../app/main/main-executor.ts'
import { addTetherToGitignore, isDestinationId, NoteWatchers, notesDirFor, personalNotesDir, prepareNote, readNote, renameNote, writeNote, type NoteDestinationId } from '../../app/main/note-files.ts'
import { guardHtmlPreviews, HtmlPreviews, openHtmlInBrowser } from '../../app/main/html-preview-main.ts'
import { NOTE_EXTENSION } from '../../app/shared/notes.ts'
import { isImagePath } from '../../app/shared/preview.ts'
import { readImage } from '../../app/main/image-files.ts'
import { canonicalDir } from '../../src/core/paths-sync.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { NoteChannels } from './ipc.ts'
import { writeBeside } from './beside.ts'
import type { NotesTravel } from './travel-rules.ts'
import { FolderWatch } from './watch-folder.ts'

export { manifest } from './manifest.ts'

declare const __TETHER_TEST_EXTENSIONS__: boolean | undefined

const isPath = (p: unknown): p is string => typeof p === 'string' && p.trim() !== ''

export function activate(main: TetherMain): IDisposable[] {
  const ipc = main.ipc<NoteChannels>()
  const watchers = new NoteWatchers(path => ipc.send('changed', path))
  const htmlPreviews = new HtmlPreviews({
    report: r => ipc.send('htmlReport', r),
    loaded: l => ipc.send('htmlLoaded', l),
    gone: partition => ipc.send('htmlGone', partition),
    key: k => ipc.send('htmlKey', k),
  })
  if (typeof __TETHER_TEST_EXTENSIONS__ !== 'undefined' && __TETHER_TEST_EXTENSIONS__) {
    // Test builds only: the e2e tells the previews' proxy which names exist (none leaves the machine) and reads its refusals.
    ;(globalThis as { __htmlPreviews?: unknown }).__htmlPreviews = {
      setTestNet: (net: Parameters<HtmlPreviews['setTestNet']>[0]) => htmlPreviews.setTestNet(net),
      egressBlocked: () => htmlPreviews.egressBlocked(),
    }
  }
  // While "Minhas notas" travels, tetherd hears of every change there (its state says whether, and which folder).
  const travelling = new FolderWatch(() => { main.daemon.request('travel-touched').catch(() => { /* tetherd away: it looks at the folder when it starts */ }) })
  let asking = false
  let again = false
  const followTravel = async (): Promise<void> => {
    if (asking) { again = true; return }
    asking = true
    try {
      do {
        again = false
        const s = await main.daemon.request<NotesTravel>('travel')
        travelling.follow(s.state === 'on' && !s.elsewhere ? s.folder : undefined, s.gone?.why === 'folder')
      } while (again)
    } catch { /* tetherd away, or one that has no such request: asked again on the next connection */ } finally { asking = false }
  }
  const declined = (): string[] => {
    const list = main.state.get<unknown>('gitignoreDeclined')
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
  }
  const personal = (): string => personalNotesDir(main.settings.get<string>('personalFolder'))
  /**
   * The destination the chooser starts on: `last`, what the habits of the desk (else the overall ones) remember; a remembered
   * "Outro" folder that is gone falls back to the project's, with a warning. The habits live in the service: the renderer reads them and hands the answer.
   */
  const lastDestination = async (last: { id?: unknown; folder?: unknown } | undefined): Promise<{ id: NoteDestinationId; folder?: string; warning?: string }> => {
    const id = isDestinationId(last?.id) ? last.id : 'project'
    if (id !== 'other') return { id }
    const folder = typeof last?.folder === 'string' ? last.folder : ''
    let exists = false
    try { exists = !!folder && (await mainExecutor().run('stat', [folder])).isDirectory } catch { /* missing folder or unreachable drive */ }
    return exists ? { id, folder } : { id: 'project', warning: 'A pasta usada da última vez não foi encontrada.' }
  }
  /** One at a time: a free name is looked for and then written, and two notes of one title must not take the same. */
  let creating: Promise<unknown> = Promise.resolve()
  return [
    // A new note's file. The destination is remembered by the renderer once the file exists (the habits of the desk).
    ipc.handle('prepare', async (paneCwd, destination) => {
      const cwd = isPath(paneCwd) ? canonicalDir(paneCwd) : undefined
      if (!isDestinationId(destination)) return await prepareNote(cwd, { declined: declined() })
      const prepared = destination === 'home' ? await prepareNote(undefined, { dir: personal() })
        : destination === 'other' ? await prepareNote(undefined, { dir: cwd ?? personal() })
        : await prepareNote(cwd, { declined: declined() })
      return prepared
    }),
    ipc.handle('create', async note => {
      const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
      const [title, body] = [text(note?.title), text(note?.text)]
      const mine = creating.then(() => prepareNote(undefined, { dir: personal(), ...(title !== undefined ? { title } : {}), ...(body !== undefined ? { text: body } : {}) }))
      creating = mine.catch(() => undefined)
      return (await mine).path
    }),
    ipc.handle('destination', last => lastDestination(typeof last === 'object' && last !== null ? last : undefined)),
    // The destination this extension kept before the habits did (once handed over, dropped).
    ipc.handle('legacyDestination', () => {
      const old = main.state.get<{ id?: unknown; folder?: unknown }>('lastDestination')
      if (!old || !isDestinationId(old.id)) return null
      return old.id === 'other' ? (typeof old.folder === 'string' && old.folder ? { id: 'other', folder: old.folder } : null) : { id: old.id }
    }),
    ipc.handle('dropLegacyDestination', () => { main.state.update('lastDestination', undefined) }),
    ipc.handle('personalFolder', () => personal()),
    ipc.handle('read', path => isPath(path) ? readNote(path) : { ok: false, missing: false, message: 'Caminho inválido.' }),
    ipc.handle('readImage', path => isPath(path) && isImagePath(path) ? readImage(path) : { ok: false, missing: false, message: 'Só abro arquivos de imagem.' }),
    ipc.handle('write', (path, text) => isPath(path) && typeof text === 'string' ? writeNote(path, text) : { ok: false, message: 'Caminho inválido.' }),
    ipc.handle('writeBeside', (path, text) => isPath(path) && typeof text === 'string' ? writeBeside(path, text) : { ok: false, message: 'Caminho inválido.' }),
    ipc.on('flush', (path, text) => { if (isPath(path) && typeof text === 'string') void writeNote(path, text) }),
    // The watches follow in the renderer (the note's `setPath`, a preview's retarget): each holder moves its own.
    ipc.handle('rename', (from, to) => isPath(from) && isPath(to) ? renameNote(from, to) : { ok: false, message: 'Caminho inválido.' }),
    ipc.on('watch', path => { if (isPath(path)) watchers.watch(path) }),
    ipc.on('unwatch', path => { if (isPath(path)) watchers.unwatch(path) }),
    ipc.handle('pickOpen', async initialDir => {
      const win = main.window.current()
      if (!win) return null
      const r = await dialog.showOpenDialog(win, {
        title: 'Abrir nota',
        properties: ['openFile'],
        filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }, { name: 'Todos os arquivos', extensions: ['*'] }],
        ...(isPath(initialDir) ? { defaultPath: initialDir } : {}),
      })
      const picked = r.filePaths[0]
      return r.canceled || !picked ? null : picked
    }),
    ipc.handle('pickSaveAs', async currentPath => {
      const win = main.window.current()
      if (!win) return null
      const r = await dialog.showSaveDialog(win, {
        title: 'Salvar nota como',
        filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'Todos os arquivos', extensions: ['*'] }],
        defaultPath: isPath(currentPath) ? currentPath : join(notesDirFor(undefined), `nota${NOTE_EXTENSION}`),
      })
      return r.canceled || !r.filePath ? null : r.filePath
    }),
    ipc.handle('gitignore', async (repoRoot, add) => {
      if (!isPath(repoRoot)) return
      if (add === true) { await addTetherToGitignore(repoRoot); return }
      const list = declined()
      if (!list.includes(repoRoot)) main.state.update('gitignoreDeclined', [...list, repoRoot])
    }),
    ipc.handle('openInBrowser', path => openHtmlInBrowser(path)),
    ipc.handle('htmlOpen', (partition, path, fragment) => htmlPreviews.open(partition, path, fragment)),
    ipc.on('htmlClose', partition => htmlPreviews.close(partition)),
    // Every app window's webviews become isolated previews (nothing else may be a webview).
    main.webviews.guard(host => guardHtmlPreviews(host, htmlPreviews)),
    main.daemon.onConnected(() => { void followTravel() }),
    main.daemon.onEvent('travel', () => { void followTravel() }),
    { dispose: () => { void htmlPreviews.dispose(); watchers.close(); travelling.dispose() } },
  ]
}
