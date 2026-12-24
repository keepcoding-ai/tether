// The process a removal runs in, started by tetherd for one job and gone with it (daemon/clean-run.ts): the engine's disk calls hold
// the thread. The job comes whole in stdin and the answer goes to stdout, one JSON per line, each target as soon as it is done: what
// was said before a death counts. An empty line is only a sign of life. It never says anything of its environment.
//
// The disk calls are synchronous, so during a removal no timer runs here: the sign of life is written by the calls themselves.
// It tells work done, not a loop that turns: a disk that stopped answering goes quiet.
import { writeSync } from 'node:fs'
import { runGit } from './git.ts'
import { holders } from './holders.ts'
import { removeAll, type CleanOptions, type Result, type Target } from './remove.ts'
import { realFs, type CleanFs } from './walk.ts'

/** What stdin brings. */
export interface CleanJob { targets: Target[]; options: Pick<CleanOptions, 'home' | 'tetherHome' | 'protected' | 'others'> }
/** A line of stdout that is not empty. */
export interface CleanLine { result: Result }

const BEAT_MS = 1000
let lastSaid = performance.now()
/** Nobody reads any more (tetherd is gone): the target at work is finished, and no other is begun. */
let alone = false

function say(line: string): void {
  lastSaid = performance.now()
  const bytes = Buffer.from(`${line}\n`)
  try { for (let at = 0; at < bytes.length;) at += writeSync(1, bytes, at) } catch { alone = true }
}
const beat = (): void => { if (!alone && performance.now() - lastSaid >= BEAT_MS) say('') }

/** The same calls, each one a sign of life once it answers. */
const telling = (fs: CleanFs): CleanFs => Object.fromEntries(Object.entries(fs).map(([name, call]) => [name, async (...args: unknown[]) => {
  try { return await (call as (...a: unknown[]) => Promise<unknown>)(...args) } finally { beat() }
}])) as unknown as CleanFs

let text = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) text += chunk
const { targets, options } = JSON.parse(text) as CleanJob
for (const target of targets) {
  if (alone) break
  const [result] = await removeAll([target], {
    ...options, fs: telling(realFs),
    git: async (cwd, args) => { try { return await runGit(cwd, args) } finally { beat() } },
    holders: async (path) => { beat(); return holders(path) },
  })
  say(JSON.stringify({ result: result! } satisfies CleanLine))
}
