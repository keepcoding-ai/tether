// Removes the version folders of a versioned install (layout.ts) that nothing needs any more, once the current version is
// confirmed. Kept: current, previous, pending, the running one, one newer than current that did not fail (downloaded and
// waiting to be applied), one that a process runs from (tether-ptyd of an older version outlives updates) and one that a live
// pane was born in (its hooks and PATH point there): that one goes in a later cleanup, after the pane ended. A live pane that
// does not say where it was born keeps every folder. A folder first
// leaves versions/ by a rename, which Windows refuses while it is held, so a version is never left half removed; what cannot
// be removed stays for the next time. current.json is not touched: `bad` keeps marking a version whose folder is gone.
// The downloads in staging/ and staging/trash go the same way: those of the current version at once, any other after a week.
import { execFile } from 'node:child_process'
import { mkdir, readdir, rename, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type { SlotState } from '../daemon/protocol.ts'
import { errorCode } from '../exec/atomic-write-async.ts'
import { readCurrent, stagingDir, trashDir, versionDir, versionsDir, type Current } from './layout.ts'
import { compareVersions, isVersion } from './manifest.ts'
import { acquireUpdateLock, diskFs, StageError } from './stage.ts'

/** What marks, in staging/trash, a version folder to be deleted. */
const REMOVED = 'removed-'
/** How long the partial download of a version other than the current one is kept. */
export const PARTIAL_TTL_MS = 7 * 24 * 60 * 60 * 1000
/** A download (<v>.part) or a half-unpacked folder (<v>.tmp), in staging or set aside with a suffix. */
const PARTIAL = /^(\d+\.\d+\.\d+)\.(?:part|tmp)(?:\.|$)/

/** The executable and command line of each running process; rejects when they cannot be listed. */
export function processCommandLines(): Promise<string[]> {
  const [exe, args] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { $_.ExecutablePath; $_.CommandLine }']]
    : ['ps', ['-A', '-o', 'command=']]
  return new Promise((resolve, reject) => {
    execFile(exe as string, args as string[], { windowsHide: true, timeout: 30_000, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout.split(/\r?\n/).filter(Boolean))
    })
  })
}

const norm = (s: string): string => process.platform === 'win32' ? s.replaceAll('/', '\\').toLowerCase() : s

export interface CleanupOptions {
  root: string
  /** The versions running now, as far as the caller knows. */
  running: readonly string[]
  commandLines?: () => Promise<string[]>
  /** tetherd's `list`; when it rejects, nothing is removed. */
  panes?: () => Promise<readonly Pick<SlotState, 'status' | 'pid' | 'bornVersion'>[]>
  log?: (message: string) => void
  now?: () => number
}

function needed(version: string, state: Current, running: readonly string[]): boolean {
  if ([state.current, state.previous, state.pending, ...running].includes(version)) return true
  return compareVersions(version, state.current) > 0 && !state.bad.includes(version)
}

async function names(folder: string): Promise<string[]> {
  try { return await readdir(folder) } catch (e) {
    if (errorCode(e) === 'ENOENT') return []
    throw e
  }
}

/** Takes the unneeded versions out of versions/; the caller holds the update lock. */
async function setAside({ root, running, commandLines = processCommandLines, panes = async () => [], log = () => {} }: CleanupOptions): Promise<string[]> {
  const state = await readCurrent(root)
  if (!state || state.confirmed !== state.current) return []
  let old = (await names(versionsDir(root))).filter(v => isVersion(v) && !needed(v, state, running))
  if (old.length === 0) return []
  try {
    const live = (await panes()).filter(p => p.pid !== undefined || p.status === 'running' || p.status === 'starting')
    if (live.some(p => p.bornVersion === undefined)) {
      log('atualizações: há um painel vivo sem versão de origem registrada, nenhuma foi removida')
      return []
    }
    const born = new Set(live.map(p => p.bornVersion))
    for (const version of old.filter(v => born.has(v))) log(`atualizações: a ${version} fica: há um painel vivo que nasceu nela`)
    old = old.filter(v => !born.has(v))
  } catch (e) {
    log(`atualizações: não sei quais painéis estão vivos, nenhuma versão foi removida: ${(e as Error).message}`)
    return []
  }
  let lines: string[]
  try { lines = (await commandLines()).map(norm) } catch (e) {
    log(`atualizações: não sei quais versões estão em uso, nenhuma foi removida: ${(e as Error).message}`)
    return []
  }
  await mkdir(trashDir(root), { recursive: true })
  const gone: string[] = []
  for (const version of old) {
    const folder = versionDir(root, version)
    if (lines.some(line => line.includes(norm(folder + sep)))) {
      log(`atualizações: a ${version} fica: há um processo rodando dela`)
      continue
    }
    try {
      await rename(folder, join(trashDir(root), `${REMOVED}${version}.${Date.now()}-${process.pid}`))
      gone.push(version)
    } catch (e) {
      log(`atualizações: a ${version} fica para a próxima: ${(e as Error).message}`)
    }
  }
  return gone
}

/** Marks the partial downloads that are due as removed; the caller holds the update lock. */
async function setAsidePartials({ root, now = Date.now, log = () => {} }: CleanupOptions): Promise<void> {
  const state = await readCurrent(root)
  if (!state || state.confirmed !== state.current) return
  for (const folder of [stagingDir(root), trashDir(root)]) {
    for (const name of await names(folder)) {
      const version = PARTIAL.exec(name)?.[1]
      if (version === undefined) continue
      const path = join(folder, name)
      try {
        if (version !== state.current && now() - (await stat(path)).mtimeMs <= PARTIAL_TTL_MS) continue
        await mkdir(trashDir(root), { recursive: true })
        await rename(path, join(trashDir(root), `${REMOVED}${name}.${now()}-${process.pid}`))
      } catch (e) {
        log(`atualizações: ${name} fica para a próxima: ${(e as Error).message}`)
      }
    }
  }
}

/** The versions removed from versions/; undefined when an update holds the lock (try again later). */
export async function removeOldVersions(options: CleanupOptions): Promise<string[] | undefined> {
  const { root, log = () => {} } = options
  let release: () => Promise<void>
  try { release = await acquireUpdateLock(root) } catch (e) {
    if (e instanceof StageError && e.code === 'locked') return undefined
    throw e
  }
  let gone: string[]
  try {
    gone = await setAside(options)
    await setAsidePartials(options)
  } finally { await release() }
  // Outside the lock: deleting takes long, and nothing else looks at these. Also what an earlier try could not delete.
  const { rm } = diskFs().promises // Electron's own fs takes app.asar for a folder
  for (const name of (await names(trashDir(root))).filter(n => n.startsWith(REMOVED))) {
    try { await rm(join(trashDir(root), name), { recursive: true, force: true, maxRetries: 3 }) } catch (e) {
      log(`atualizações: não consegui apagar ${name}, fica para a próxima: ${(e as Error).message}`)
    }
  }
  if (gone.length) log(`atualizações: versões antigas removidas: ${gone.join(', ')}`)
  return gone
}
