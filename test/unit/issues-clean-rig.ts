// The bench of the tests of `issues clean`: a real record, the real child process and real folders, all inside one mkdtemp of the
// run, the only place where these tests remove anything.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, promises as fs, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { after } from 'node:test'
import type { VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { createCleaner, type CleanerOptions } from '../../extensions/issues/daemon/clean-run.ts'
import { createNotifier } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { registerIssueVerbs } from '../../extensions/issues/daemon/verbs.ts'

export const win = process.platform === 'win32'
export const box = await fs.mkdtemp(join(realpathSync.native(tmpdir()), 'tether-clean-verb-'))
export const MAIN = pathToFileURL(fileURLToPath(new URL('../../extensions/issues/clean/main.ts', import.meta.url))).href
const children: ChildProcess[] = []
/** Ends a child by the handle this run holds. */
export const end = (c: ChildProcess): Promise<void> => new Promise((r) => { if (c.exitCode !== null || c.signalCode !== null) return r(); c.once('exit', () => r()); c.kill() })
after(async () => { await Promise.all(children.map(end)); await fs.rm(box, { recursive: true, force: true, maxRetries: 5 }) })

export const slash = (p: string): string => p.replace(/\\/g, '/')
export const there = (p: string): boolean => existsSync(p)
export const data = (r: VerbResult): Record<string, any> => r.data as Record<string, any>
export const slot = (slotId: string, name: string, more: Partial<SlotState> = {}): SlotState => ({ slotId, name, kind: 'claude', cwd: join(box, 'panes', slotId), status: 'running', ...more }) as SlotState

/** A node child that has said it is ready. */
export async function child(code: string, cwd = box): Promise<ChildProcess> {
  const c = spawn(process.execPath, ['-e', `${code};console.log('ready');setInterval(()=>{},1000)`], { cwd, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  children.push(c)
  await new Promise<void>((yes, no) => { c.stdout!.once('data', () => yes()); c.once('error', no); c.once('exit', () => no(new Error('the child left'))) })
  return c
}

let n = 0
/** Issue #1 of ana (a1), with p1 over p2 and p3; bia (b1) is another agent. */
export async function bench(o: Partial<Pick<CleanerOptions, 'script' | 'answerMs' | 'quietMs'>> = {}) {
  const home = join(box, `tether${n}`)
  const ground = join(box, `ground${n++}`)
  await fs.mkdir(ground, { recursive: true })
  let r = 0
  const store = openIssuesStore({ io: fsIo, home, random: () => (r++).toString(36).padStart(7, '0'), flushMs: 60_000 })
  const slots = [slot('a1', 'ana'), slot('b1', 'bia')]
  const logs: string[] = []
  const told: { slot: string; body: string }[] = []
  const notifier = createNotifier({ deliver: async (slotId, m) => { told.push({ slot: slotId, body: m.body }); return { id: 'r', slotId, state: 'typed', at: '' } as never }, pending: () => [], cancel: () => false }, (m) => logs.push(m))
  const ctx: ops.IssuesCtx = {
    store, slots: { get: (id) => slots.find((s) => s.slotId === id), list: () => slots }, notifier,
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort),
    cleaner: createCleaner({ home: join(box, 'person'), tetherHome: home, log: (m) => logs.push(m), ...o }),
  }
  const verbs = new Map<string, VerbContribution>()
  registerIssueVerbs({ verbs: { register: (v) => { verbs.set(v.name, v); return { dispose: () => {} } }, instructions: () => ({ dispose: () => {} }) }, log: (m) => logs.push(m) }, Promise.resolve(ctx))
  const as = (id: string) => (name: string, args: Record<string, unknown> = {}): Promise<VerbResult> =>
    verbs.get(name)!.run({ slotId: id, state: slots.find((s) => s.slotId === id)!, via: 'mcp', proven: true }, { issue: 1, ...args }) as Promise<VerbResult>
  const ana = as('a1')
  await verbs.get('create')!.run({ slotId: 'a1', state: slots[0]!, via: 'mcp', proven: true }, { title: 'A', plan: 'Marco\n  a\n  b' })
  /** A folder with something in it, linked to the issue. */
  const folder = async (name: string, until = 'p1', link = ana): Promise<{ path: string; id: string }> => {
    const path = join(ground, name)
    await fs.mkdir(join(path, 'sub'), { recursive: true })
    await fs.writeFile(join(path, 'sub', 'f.txt'), 'f')
    await fs.writeFile(join(path, 'a.txt'), name)
    return { path, id: await use(path, 'pasta', until, link) }
  }
  const use = async (path: string, kind = 'pasta', until = 'p1', link = ana): Promise<string> => {
    const a = await link('resource', { add: { what: path.split(/[\\/]/).pop()!, kind, where: slash(path), until } })
    if (a.isError) throw new Error(a.text)
    return data(a).items[0] as string
  }
  const states = async (): Promise<Record<string, string>> => Object.fromEntries((await ops.readDocument(ctx, 1)).used!.map((u) => [u.id, u.state]))
  const used = async (id: string) => (await ops.readDocument(ctx, 1)).used!.find((u) => u.id === id)!
  return { ctx, store, slots, logs, told, notifier, verbs, as, ana, bia: as('b1'), ground, folder, use, states, used }
}

/** A script that stands in for the entry, doing `before` and then being it: over the same engine. */
export async function wrapped(name: string, before: string): Promise<string> {
  const path = join(box, `${name}.mjs`)
  await fs.writeFile(path, `import fs from 'node:fs'\nimport { syncBuiltinESMExports } from 'node:module'\n${before}\nsyncBuiltinESMExports()\nawait import(${JSON.stringify(MAIN)})\n`)
  return path
}
