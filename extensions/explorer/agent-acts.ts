// The explorer's commands as an agent runs them (window functions): the file or folder is named by its path, the pad does not
// open and the tree's selection stays. Main keeps the guards it has for the tree: only inside the open projects, never over
// what exists, and a delete is the system's trash.
import type { RunContext } from '../../app/renderer/commands.ts'
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import type { UiIpc } from '../../app/shared/ext-ipc.ts'
import { optionalText, pathOf, textOf, type AgentInput } from '../command-input.ts'
import { validateFileName } from './file-names.ts'
import type { ExplorerChannels, OpResult } from './ipc.ts'
import { deleteSituation } from './renderer/rules.ts'
import { joinPath, parentPath } from './tree-rules.ts'

const baseOf = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)

/** `reveal` selects the file in the tree and answers whether it is there; undefined while the tree was never drawn. */
export function explorerActs(ui: Pick<TetherUi, 'workspace' | 'folders' | 'files' | 'dialogs' | 'create'>, ipc: Pick<UiIpc<ExplorerChannels>, 'invoke' | 'send'>, reveal: (path: string) => Promise<boolean> | undefined) {
  /** Main knows the projects by the view, which may never have been drawn; `also` is a folder looked at before it is one. */
  const announce = (also: string[] = []): void => { ipc.send('setRoots', [...ui.workspace.folders().map(f => f.path), ...also]) }

  const folderOf = async (input: AgentInput, field: string): Promise<string> => {
    const path = pathOf(input, field)
    announce([path])
    try {
      if ((await ipc.invoke('stat', path)).kind !== 'dir') throw new Error(`there is no folder "${path}"`)
    } finally { announce() }
    return path
  }
  const nameProblem = (path: string, name: string, current?: string): void => {
    const problem = validateFileName(name, { siblings: [], isWindows: path.includes('\\'), ...(current !== undefined ? { current } : {}) })
    if (problem?.severity === 'error') throw new Error(problem.message)
  }
  const done = async (run: Promise<OpResult>): Promise<void> => {
    const r = await run
    if (!r.ok) throw new Error(r.message)
  }
  const create = (kind: 'file' | 'dir') => async (input: AgentInput): Promise<unknown> => {
    const path = pathOf(input, 'path')
    nameProblem(path, baseOf(path))
    announce()
    await done(ipc.invoke('create', path, kind))
    return { created: path }
  }

  return {
    reveal: async (input: AgentInput): Promise<unknown> => {
      const path = pathOf(input, 'path')
      const project = ui.workspace.folderOf(path)
      if (!project) throw new Error(`no open project holds "${path}"`)
      const shown = reveal(path)
      if (!shown) throw new Error('the person has not opened the explorer in this window yet, so there is no tree to select it in')
      if (!(await shown)) throw new Error(`the explorer has no row for "${path}": it does not exist, or its tree leaves it out`)
      return { path, project: project.path }
    },
    'open-folder': async (input: AgentInput): Promise<unknown> => {
      const path = await folderOf(input, 'path')
      ui.workspace.open(path)
      ui.folders.remember(path)
      return { opened: path }
    },
    'new-file': create('file'),
    'new-folder': create('dir'),
    rename: async (input: AgentInput): Promise<unknown> => {
      const path = pathOf(input, 'path')
      const name = textOf(input, 'name')
      nameProblem(path, name, baseOf(path))
      const to = joinPath(parentPath(path), name)
      announce()
      await done(ipc.invoke('rename', path, to))
      ui.files.didRename(path, to)
      return { renamed: to, was: path }
    },
    delete: async (input: AgentInput): Promise<unknown> => {
      const path = pathOf(input, 'path')
      announce()
      const { kind } = await ipc.invoke('stat', path)
      if (kind === 'missing') throw new Error(`there is no file or folder "${path}" in the open projects`)
      if (input.confirmed !== true) {
        // Without "do not ask again": that choice is the person's own deletes'.
        const { remember: _remember, ...asked } = deleteSituation(baseOf(path), path, kind === 'dir')
        if ((await ui.dialogs.ask(asked)).choice !== 'trash') return { path, trashed: false }
      }
      await done(ipc.invoke('trash', path))
      return { path, trashed: true }
    },
    'new-pane': async (input: AgentInput, ctx?: RunContext): Promise<unknown> => {
      const cwd = await folderOf(input, 'folder')
      const profileId = optionalText(input, 'profile')
      const name = optionalText(input, 'name')
      const r = await ui.create.slot({ deskId: textOf(input, 'desk'), kind: textOf(input, 'kind'), cwd, ...(profileId !== undefined ? { profileId } : {}), ...(name !== undefined ? { name } : {}), ...(ctx ? { call: ctx.call } : {}) })
      if ('error' in r) throw new Error(r.error)
      return { pane: r.paneId, desk: r.deskId, folder: cwd }
    },
  }
}
