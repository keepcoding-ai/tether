// The quick-open extension's renderer entry: the palette's default mode (text without `>`), the command that opens the
// box in it (Ctrl+P) and the history of opened files, fed by every file the core opens. The mode answers in two parts: the
// active project's files at once, and (`more`) the other projects' files, which the box asks for once the first is drawn.
import type { PaletteSearch } from '../../app/renderer/palette.ts'
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { QuickOpenChannels } from './ipc.ts'
import { manifest } from './manifest.ts'
import { QuickOpen, type QuickOpenScope, type QuickOpenSearch } from './ui.ts'
import { dirName, viewerOf } from '../../app/renderer/chooser-detect.ts'

/** How many recent files the chooser's Arquivos lists. */
const CHOOSER_RECENT_FILES = 12

/** The last segment of a path (a folder's name). */
function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

export { manifest }

export function activate(ui: TetherUi): IDisposable[] {
  const ipc = ui.ipc<QuickOpenChannels>()
  const quickOpen = new QuickOpen({
    scope: () => scopeOf(ui),
    search: (root, query, recent, projects) => ipc.invoke('search', root, query, recent, projects),
    projects: () => ui.workspace.folders().map(f => ({ path: f.path, name: f.name })),
    searchOthers: (root, query, projects) => ipc.invoke('searchOthers', root, query, projects),
    refresh: (root, projects) => ipc.send('refresh', root, projects),
    end: () => ipc.send('end'),
    openFile: (path, opts) => ui.openers.open(path, opts),
    panes: text => ui.panes.byLabel(text),
  })
  // One answer for the box; `more` (first part only) resolves with the whole list drawn by its own state, so two
  // searches never share anything but the closure of their own.
  const present = (s: QuickOpenSearch): PaletteSearch => ({
    pending: s.others.answer ? s.others.answer.pending : s.result.pending,
    render: (list, idBase) => quickOpen.render(list, s, idBase),
    emptyText: () => quickOpen.emptyText(s),
    ...(quickOpen.canMore(s) ? { more: async () => { const m = await quickOpen.more(s); return m ? present(m) : null } } : {}),
  })
  // The history read once and kept until the next open (the chooser asks at every keystroke).
  let recent: string[] | undefined
  return [
    ui.openers.onOpened(path => { quickOpen.remember(path); recent = undefined }),
    // The chooser's Arquivos (/): the files opened lately, each with the viewer it opens in; the core opens them.
    ui.chooser.source('file', {
      items: () => (recent ??= quickOpen.history()).slice(0, CHOOSER_RECENT_FILES).map(path => {
        const viewer = viewerOf(path)
        return { id: path, path, name: baseName(path), hint: dirName(path), icon: viewer.icon, tag: viewer.short, section: { label: 'Arquivos recentes', icon: 'clock-counter-clockwise' }, keywords: ['arquivo', 'file'], button: { verb: 'open' as const, name: baseName(path) } }
      }),
    }),
    ui.palette.registerMode({
      id: 'quick-open',
      command: 'palette.quick-open',
      hint: 'Digite para procurar arquivos pelo nome. Digite > para procurar um comando.',
      placeholder: () => quickOpen.placeholder(),
      searchingText: 'Procurando arquivos…',
      begin: () => quickOpen.begin(),
      end: () => quickOpen.end(),
      search: async text => {
        const s = await quickOpen.search(text)
        return s ? present(s) : null
      },
      open: (path, side) => quickOpen.open(path, side),
      openPane: id => quickOpen.openPane(id),
    }),
    ui.commands.registerCommand('palette.quick-open', () => ui.palette.showMode()),
  ]
}

/**
 * Where Ctrl+P searches (F8 slice 6): the project that contains the focused pane's folder; a pane outside every project
 * searches its own folder; a pane without a folder searches the explorer's current project; none of them: main uses the notes folder.
 */
function scopeOf(ui: TetherUi): QuickOpenScope {
  const cwd = ui.panes.cwdOf(ui.panes.activeId())
  const project = cwd ? ui.workspace.folderOf(cwd) : undefined
  if (project) return { root: project.path, kind: 'project', name: project.name }
  if (cwd) return { root: cwd, kind: 'folder', name: baseName(cwd) }
  const current = ui.workspace.current()
  const found = current ? ui.workspace.folders().find(f => f.path === current) : undefined
  if (found) return { root: found.path, kind: 'project', name: found.name }
  return { root: undefined, kind: 'none', name: '' }
}
