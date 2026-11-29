// The efforts' record on disk for the sync ports that run in the CLI process: read it as the engine's `EffortsWork` and, with
// no tetherd up, write what an import brings (the daemon's writer is extensions/efforts/daemon/sync.ts). The layout is the
// extension's own (extensions/efforts/daemon/store.ts): <home>/efforts/<id>/{EFFORT.md,decisions.json,activity.jsonl,attachments/}
// and <home>/efforts/labels.json. The attachments are read only as a manifest { name, size, sha256 }.
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readEffort } from '../../../extensions/efforts/frontmatter.ts'
import { isSafeId, type ActivityEntry, type Decision, type Label } from '../../../extensions/efforts/rules.ts'
import { effortFiles, labelsText } from '../../../extensions/efforts/sync-files.ts'
import type { ApplyPlan } from './engine.ts'
import type { AttachmentFact, EffortsWork, EffortWork } from './codecs/efforts.ts'

const EPOCH = '1970-01-01T00:00:00.000Z'
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

export const effortsRoot = (home: string): string => join(home, 'efforts')

function readText(file: string): string | undefined {
  try { return readFileSync(file, 'utf8') } catch { return undefined }
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}

// A manifest is hashed once per (size, mtime): the sync reads the whole record at every run.
const factCache = new Map<string, { size: number; mtimeMs: number; sha256: string }>()

function sha256Of(file: string): string {
  const hash = createHash('sha256')
  const buf = Buffer.alloc(1 << 20)
  const fd = openSync(file, 'r')
  try {
    for (let n = readSync(fd, buf, 0, buf.length, null); n > 0; n = readSync(fd, buf, 0, buf.length, null)) hash.update(buf.subarray(0, n))
  } finally { closeSync(fd) }
  return hash.digest('hex')
}

function readFacts(dir: string): AttachmentFact[] {
  let names: string[]
  try { names = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort() } catch { return [] }
  const out: AttachmentFact[] = []
  for (const name of names) {
    const file = join(dir, name)
    try {
      const st = statSync(file)
      const hit = factCache.get(file)
      const sha256 = hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs ? hit.sha256 : sha256Of(file)
      factCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, sha256 })
      out.push({ name, size: st.size, sha256 })
    } catch { /* gone meanwhile */ }
  }
  return out
}

function readJson(file: string): unknown {
  const text = readText(file)
  if (text === undefined) return undefined
  try { return JSON.parse(text) as unknown } catch { return undefined }
}

/**
 * The whole record. Undefined when labels.json exists but is unreadable: exporting a catalog read as empty would delete the
 * labels from the folder, so the efforts sit this sync out.
 */
export function readEffortsWork(home: string): EffortsWork | undefined {
  const root = effortsRoot(home)
  let labels: Label[] = []
  const rawLabels = readText(join(root, 'labels.json'))
  if (rawLabels !== undefined) {
    let doc: unknown
    try { doc = JSON.parse(rawLabels) } catch { return undefined }
    if (isObject(doc) && Array.isArray(doc.labels)) labels = doc.labels.filter((l): l is Label => isObject(l) && typeof l.id === 'string' && typeof l.text === 'string' && typeof l.fg === 'string' && typeof l.bg === 'string')
  }
  const efforts: Record<string, EffortWork> = {}
  let entries: { name: string; isDirectory(): boolean }[] = []
  try { entries = readdirSync(root, { withFileTypes: true }) } catch { /* no efforts yet */ }
  for (const e of entries) {
    if (!e.isDirectory() || !isSafeId(e.name)) continue
    const text = readText(join(root, e.name, 'EFFORT.md'))
    if (text === undefined) continue
    const { effort, body } = readEffort(text, { id: e.name, now: EPOCH })
    effort.id = e.name
    const decisionsDoc = readJson(join(root, e.name, 'decisions.json'))
    const decisions = isObject(decisionsDoc) && Array.isArray(decisionsDoc.decisions) ? (decisionsDoc.decisions as Decision[]) : []
    const activity: ActivityEntry[] = []
    for (const line of (readText(join(root, e.name, 'activity.jsonl')) ?? '').split('\n')) {
      if (!line) continue
      try { activity.push(JSON.parse(line) as ActivityEntry) } catch { /* a torn line */ }
    }
    efforts[e.name] = { effort, body, decisions, activity, attachments: readFacts(join(root, e.name, 'attachments')) }
  }
  return { efforts, labels }
}

/**
 * Writes what an import brought, straight to disk (no tetherd up). The index is dropped, so the store rebuilds it from the
 * folders when it opens.
 */
export function writeEffortsPlan(home: string, plan: NonNullable<ApplyPlan['efforts']>): void {
  const root = effortsRoot(home)
  mkdirSync(root, { recursive: true })
  for (const [id, w] of Object.entries(plan.efforts)) {
    if (!isSafeId(id)) continue
    const dir = join(root, id)
    mkdirSync(dir, { recursive: true })
    for (const f of effortFiles(w)) writeAtomic(join(dir, f.name), f.text)
  }
  if (plan.labels) writeAtomic(join(root, 'labels.json'), labelsText(plan.labels))
  rmSync(join(root, 'index.json'), { force: true })
}
