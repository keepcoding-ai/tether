// Main's side of apply (src/update/apply.ts): the IPC the window calls and what apply needs from the app. Only the app's own window reaches it: an agent never applies an update. Electron comes from outside.
import type { IpcMain } from 'electron'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { ApplyError, holders, Updater, type UpdaterDeps } from '../../src/update/apply.ts'
import { removeOldVersions } from '../../src/update/cleanup.ts'
import { requestHandoff } from '../../src/update/handoff.ts'
import { installedVersion } from '../../src/update/health.ts'
import { readCurrent } from '../../src/update/layout.ts'
import { readUpdateState, updateStatePath, type ApplyMode, type UpdateApply } from '../../src/update/state.ts'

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
  /** The apply record or current.json changed: what the window shows is due again. */
  changed?(): void
  /** The launcher could not write in the install (layout.ts UNWRITABLE_ENV). */
  unwritable?: boolean
  /** Tests. */
  confirmPollMs?: number
  commandLines?: () => Promise<string[]>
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
    busy: async () => holders(await deps.slots()),
    ...(deps.changed ? { onChange: () => deps.changed!() } : {}),
    holdDaemon: held => deps.holdDaemon(held),
    handoff: deps.handoff ?? (to => requestHandoff({ home, pipe, to })),
    relaunch: () => deps.restart(),
    ...(deps.stage ? { stage: deps.stage } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    log,
    ...(deps.unwritable ? { unwritable: true } : {}),
  }))
  const fromWindow = (sender: unknown): boolean => sender !== undefined && sender === deps.window()
  const refused = (code: string, message: string): UpdateApplyReply => ({ ok: false, code, message })

  // Resolve when it ends: "quando pararem" may take long, and the window hears of each step meanwhile.
  const ask = (channel: string, run: (u: Updater, mode: ApplyMode) => Promise<UpdateApply>): void => {
    deps.ipc.handle(channel, async (event, mode?: unknown): Promise<UpdateApplyReply> => {
      if (!fromWindow(event.sender)) return refused('not-asked', 'só a pessoa pede a atualização')
      const found = await updater
      if (!found) return refused('not-installed', 'esta instalação não se atualiza sozinha')
      try {
        return { ok: true, apply: await run(found, mode === 'now' ? 'now' : 'when-idle') }
      } catch (e) {
        log(`atualizações: ${(e as Error).message}`)
        return refused(e instanceof ApplyError ? e.code : 'unknown', (e as Error).message)
      }
    })
  }
  ask('update:apply', (u, mode) => u.apply({ by: 'person', mode }))
  ask('update:rollback', (u, mode) => u.rollback({ by: 'person', mode }))
  deps.ipc.handle('update:cancel', async event => fromWindow(event.sender) && ((await updater)?.cancel() ?? false))
  deps.ipc.handle('update:apply-state', async () => (await readUpdateState(updateStatePath(home)))?.apply)

  /** Once this version is confirmed, the old ones go (cleanup.ts). False: an update holds the lock, ask again. */
  const cleanUp = async (root: string, version: string): Promise<boolean> => {
    try {
      return await removeOldVersions({ root, running: [version], panes: deps.slots, log, ...(deps.commandLines ? { commandLines: deps.commandLines } : {}) }) !== undefined
    } catch (e) {
      log(`atualizações: não consegui remover versões antigas: ${(e as Error).message}`)
      return true
    }
  }

  /** The launcher confirms a version after the app proved itself: waits for it, once, says so and cleans up. */
  const awaitConfirmation = async (): Promise<void> => {
    const at = await installedVersion(deps.execPath)
    if (!at) return
    let said = false
    for (let left = 120; left > 0; left--) {
      const state = await readCurrent(at.root).catch(() => undefined)
      if (state?.confirmed === at.version) {
        if (!said) deps.changed?.()
        said = true
        // At a normal start the version is confirmed before tetherd answers: with no list of panes, nothing would be removed.
        if (await deps.slots().then(() => true, () => false) && await cleanUp(at.root, at.version)) return
      }
      await new Promise<void>(done => { setTimeout(done, deps.confirmPollMs ?? 1_000).unref() })
    }
  }

  return {
    /** At start: closes what ended in a relaunch, or goes on with what was interrupted. */
    async resume() {
      void awaitConfirmation()
      try {
        const record = await (await updater)?.resume()
        if (record) log(`atualizações: ${record.from} para ${record.version}: ${record.step}${record.error ? ` (${record.error.message})` : ''}`)
      } catch (e) {
        log(`atualizações: não consegui retomar a atualização: ${(e as Error).message}`)
      }
      deps.changed?.()
    },
  }
}
