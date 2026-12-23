// Electron main's side of the fault registry: its own uncaught errors and rejections, the window's reports over
// `faults:record`, and the registry itself (<home>/faults). Renderer and child processes that go away come from
// crash-report.ts, activation and worker errors from where they happen, all through app/shared/fault-sink.ts.
import { ipcMain } from 'electron'
import { captureFault, watchProcessErrors } from '../shared/fault-sink.ts'
import { faultFromPage, PAGE_FAULT_CHANNEL, pageLimiter } from '../shared/fault-page.ts'
import { extensionCatalog } from '../shared/ext-catalog.ts'
import { EXTERNAL_EXT_SCHEME } from '../shared/external-ext.ts'
import { faultsDir, installFaultCapture, profileSecrets, type FaultCapture } from '../../src/core/faults-capture.ts'
import { createFaultStore } from '../../src/core/faults-store.ts'
import { readProfiles } from '../../src/core/profile-sync.ts'

/** How long the profiles' values are reused: a burst of errors reads the file once. */
const SECRETS_TTL_MS = 10_000

export function installMainFaults(home: string): FaultCapture {
  let cached: { at: number; values: string[] } | undefined
  const secrets = (): string[] => {
    if (!cached || Date.now() - cached.at >= SECRETS_TTL_MS) {
      let values = cached?.values ?? []
      try { values = profileSecrets(readProfiles(home).profiles) } catch { /* the redaction rules still apply */ }
      cached = { at: Date.now(), values }
    }
    return cached.values
  }
  const options = { dir: faultsDir(home), secrets }
  const store = createFaultStore(options)
  const capture = installFaultCapture(options, store)
  watchProcessErrors(process, 'main')
  const allow = pageLimiter()
  ipcMain.on(PAGE_FAULT_CHANNEL, (_e, payload: unknown) => {
    if (!allow()) return
    const known = extensionCatalog().map(m => m.id)
    const input = faultFromPage(payload, known, known.map(id => ({ id, at: `${EXTERNAL_EXT_SCHEME}://${id}/` })))
    if (input) captureFault(input)
  })
  // The whole folder is read on each call: what tetherd recorded is listed next to main's.
  ipcMain.handle('faults:list', () => store.list())
  return capture
}
