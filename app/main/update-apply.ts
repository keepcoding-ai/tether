// Main's side of apply (src/update/apply.ts): the IPC the window calls (the UI and the CLI come later) and what apply needs
// from the app. Only the app's own window reaches it: an agent never applies an update. Electron comes from outside.
import type { IpcMain } from 'electron'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { ApplyError, mustWait, Updater, type UpdaterDeps } from '../../src/update/apply.ts'
import { requestHandoff } from '../../src/update/handoff.ts'
import { installedVersion } from '../../src/update/health.ts'
import { readUpdateState, updateStatePath, type UpdateApply } from '../../src/update/state.ts'

export interface UpdateApplyDeps {
  home: string
  pipe: string
  execPath: string
  resourcesPath: string
  ipc: Pick<IpcMain, 'handle'>
  /** The app window's webContents now. */
  window(): unknown
  /** tetherd's `list`; rejects when it does not answer. */
  slots(): Promise<readonly SlotState[]>
  holdDaemon: UpdaterDeps['holdDaemon']
  /** "Reiniciar o app", which goes through the launcher (launcher-links.ts); rejects when the next process did not start. */
  restart(): Promise<void>
  fetch?: typeof globalThis.fetch
  log: (message: string) => void
  /** Tests. */
  handoff?: UpdaterDeps['handoff']
  stage?: UpdaterDeps['stage']
}

export type UpdateApplyReply = { ok: true; apply: UpdateApply } | { ok: false; code: string; message: string }

const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false)

export function wireUpdateApply(deps: UpdateApplyDeps): { resume(): Promise<void> } {
  const { home, pipe, log } = deps
  // Undefined outside a versioned install: there is nothing to apply over.
  const updater = installedVersion(deps.execPath).then(async at => at && new Updater({
    root: at.root,
    home,
    current: at.version,
    nodeAsset: await exists(join(deps.resourcesPath, 'node')),
    busy: async () => mustWait(await deps.slots()),
    holdDaemon: held => deps.holdDaemon(held),
    handoff: deps.handoff ?? (to => requestHandoff({ home, pipe, to })),
    relaunch: () => deps.restart(),
    ...(deps.stage ? { stage: deps.stage } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    log,
  }))
  const fromWindow = (sender: unknown): boolean => sender !== undefined && sender === deps.window()
  const refused = (code: string, message: string): UpdateApplyReply => ({ ok: false, code, message })

  // Resolves when the apply ends: "quando pararem" may take long, and `update:apply-state` says where it is meanwhile.
  deps.ipc.handle('update:apply', async (event, mode?: unknown): Promise<UpdateApplyReply> => {
    if (!fromWindow(event.sender)) return refused('not-asked', 'só a pessoa pede a atualização')
    const found = await updater
    if (!found) return refused('not-installed', 'esta instalação não se atualiza sozinha')
    try {
      return { ok: true, apply: await found.apply({ by: 'person', mode: mode === 'now' ? 'now' : 'when-idle' }) }
    } catch (e) {
      log(`atualizações: ${(e as Error).message}`)
      return refused(e instanceof ApplyError ? e.code : 'unknown', (e as Error).message)
    }
  })
  deps.ipc.handle('update:cancel', async event => fromWindow(event.sender) && ((await updater)?.cancel() ?? false))
  deps.ipc.handle('update:apply-state', async () => (await readUpdateState(updateStatePath(home)))?.apply)

  return {
    /** At start: closes what ended in a relaunch, or goes on with what was interrupted. */
    async resume() {
      try {
        const record = await (await updater)?.resume()
        if (record) log(`atualizações: ${record.from} para ${record.version}: ${record.step}${record.error ? ` (${record.error.message})` : ''}`)
      } catch (e) {
        log(`atualizações: não consegui retomar a atualização: ${(e as Error).message}`)
      }
    },
  }
}
