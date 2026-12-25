// What a git of ours that was killed leaves in the sync's repository, and how the next cycle takes it away: the lock files, which
// make every later git fail, and the pack it was writing, which git itself only removes two weeks later, in a gc that may never
// run. Called under <home>/sync.lock, so no other cycle runs. A lock goes only when no git of ours is alive on this repository AND
// its owner is known dead (the mark below), or it is older than any call of ours may last.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { SyncError } from '../provider.ts'
import { isolationPaths, SYNC_BRANCH } from './git-isolation.ts'

const LOCKS = ['index.lock', 'objects/maintenance.lock', 'HEAD.lock', 'packed-refs.lock', `refs/heads/${SYNC_BRANCH}.lock`, `refs/remotes/origin/${SYNC_BRANCH}.lock`]
/** A lock whose owner we know dead is looked at twice, this far apart: one that moved is somebody else's. */
const SETTLE_MS = 2_000

const markPath = (dir: string): string => join(isolationPaths(dir).isoDir, 'git-running')

/** Before a git that writes: the mark stays when it, or this process, is killed. */
export function markRunning(dir: string): void {
  const { isoDir } = isolationPaths(dir)
  if (!existsSync(join(dir, '.git'))) return
  mkdirSync(isoDir, { recursive: true })
  writeFileSync(markPath(dir), String(process.pid))
}
export function markEnded(dir: string): void { rmSync(markPath(dir), { force: true }) }

export interface RecoveryOpts {
  /** The longest a git call of ours may last. */
  ceilingMs: number
  /** The command line of every process of the machine; a rejection leaves everything where it is. */
  commandLines: () => Promise<string[]>
  settleMs?: number
}

const spelled = (s: string): string => process.platform === 'win32' ? s.replaceAll('/', '\\').toLowerCase() : s

/** Rejects while a git of ours is still at work there. */
export async function recoverRepository(dir: string, o: RecoveryOpts): Promise<void> {
  const git = join(dir, '.git')
  const killed = existsSync(markPath(dir))
  const age = async (file: string): Promise<number | undefined> => (await stat(file).catch(() => undefined))?.mtimeMs
  const seen: { file: string; at: number }[] = []
  for (const name of LOCKS) {
    const file = join(git, ...name.split('/'))
    const at = await age(file)
    if (at !== undefined && (killed || Date.now() - at > o.ceilingMs)) seen.push({ file, at })
  }
  if (!killed && seen.length === 0) return
  let lines: string[]
  try { lines = await o.commandLines() } catch { return }
  // Every call of ours names its hooks folder, inside this repository.
  const ours = spelled(isolationPaths(dir).hooksDir)
  if (lines.some((l) => spelled(l).includes(ours))) {
    throw Object.assign(new SyncError('timeout', 'o git de uma sincronização anterior ainda está terminando; a próxima continua de onde ela parar'), { resumable: true })
  }
  if (seen.length > 0) await new Promise((r) => setTimeout(r, o.settleMs ?? SETTLE_MS))
  for (const { file, at } of seen) if (await age(file) === at) await rm(file, { force: true })
  // A gc that git started by itself carries no name of ours, and writes packs too.
  if (!existsSync(join(git, 'gc.pid'))) {
    const packs = join(git, 'objects', 'pack')
    for (const name of await readdir(packs).catch(() => [])) if (name.startsWith('tmp_')) await rm(join(packs, name), { force: true }).catch(() => { /* held: another time */ })
  }
  markEnded(dir)
}
