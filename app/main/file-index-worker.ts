// Quick Open's file index in a worker thread (built into app/dist/file-index-worker.cjs): listing a big root and
// scoring tens of thousands of paths per keystroke must never block Electron's main process (window, IPC, tray).
// Protocol (app/main/quick-open-main.ts is the other side): { id, op: 'search', root, query, recent, max } →
// { id, result } (or { id, stale: true } when a newer search replaced it); { op: 'refresh', root } (the box opened) and { op: 'close', root } (it closed) have no reply.
// The other projects' index answers the same way, in a second thread started from this file (a thread serves one of the two):
// { id, op: 'others', root, query, projects, max } (`root` is the active one), { op: 'others-open', root, projects }, { op: 'others-close' }.
// `workerData.repo` is where `@vscode/ripgrep` resolves from.
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import type { ProjectRef, QuickOpenResult } from '../shared/quick-open.ts'
import { FileIndex, type FileIndexOptions, findRipgrep, MAX_RESULTS } from './file-index.ts'
import { ProjectIndex } from './file-index-projects.ts'

export type WorkerSearch =
  | { op: 'search'; root: string; query: string; recent: string[]; max?: number }
  | { op: 'others'; root: string; query: string; projects: ProjectRef[]; max?: number }
export type WorkerNote =
  | { op: 'refresh'; root: string }
  | { op: 'close'; root: string }
  | { op: 'others-open'; root: string; projects: ProjectRef[] }
  | { op: 'others-close' }
export type WorkerRequest = (WorkerSearch & { id: number }) | WorkerNote

const repo = (workerData as { repo?: string } | undefined)?.repo
// The repo main passes first; else the worker's own folder (app/dist, up to the repo's node_modules), never the cwd.
// Scoring shards next to this file (app/dist in the bundle): up to 4, leaving a core for the rest; one core scores here.
const shardCount = Math.max(1, Math.min(4, availableParallelism() - 1))
const dir: string = typeof __dirname === 'string' ? __dirname : import.meta.dirname
const opts: FileIndexOptions = {
  rg: findRipgrep(repo) ?? findRipgrep() ?? null,
  ...(shardCount >= 2 ? { shards: { path: join(dir, 'file-index-shard-worker.cjs'), size: shardCount } } : {}),
}
const index = new FileIndex(opts)
const others = new ProjectIndex(opts)
let latest = 0

parentPort?.on('message', (msg: WorkerRequest) => {
  if (msg.op === 'refresh') { index.refresh(msg.root); return }
  if (msg.op === 'close') { index.close(msg.root); return }
  if (msg.op === 'others-open') { others.open(msg.projects, msg.root); return }
  if (msg.op === 'others-close') { others.close(); return }
  // Deferred a tick: requests already queued behind this one are read first, and only the newest runs.
  latest = msg.id
  ;(msg.op === 'others' ? others : index).noteLatest(msg.id)
  setImmediate(() => void answer(msg))
})

function run(msg: WorkerSearch & { id: number }): Promise<QuickOpenResult | null> {
  return msg.op === 'others'
    ? others.search(msg.projects, msg.root, msg.query, msg.max ?? MAX_RESULTS, msg.id)
    : index.searchAsync(msg.root, msg.query, msg.recent, msg.max ?? MAX_RESULTS, msg.id)
}

async function answer(msg: WorkerSearch & { id: number }): Promise<void> {
  if (msg.id !== latest) { parentPort!.postMessage({ id: msg.id, stale: true }); return }
  try {
    const result = await run(msg)
    parentPort!.postMessage(result ? { id: msg.id, result } : { id: msg.id, stale: true })
  } catch (err) {
    parentPort!.postMessage({ id: msg.id, error: (err as Error).message })
  }
}
