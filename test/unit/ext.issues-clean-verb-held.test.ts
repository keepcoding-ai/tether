// A folder somebody holds, by the verb, with the executor's real workers: whose the process is decides what becomes of the entry, and
// nobody's process is ended by the tether. The holders are children of this test, ended by the handles it has.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setAgentExecutor } from '../../src/agents/agent-exec.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import type { Holder } from '../../extensions/issues/clean/holders.ts'
import { ownersOf, type Probe } from '../../extensions/issues/daemon/clean-holders.ts'
import { heldWords, recordWords, REFUSAL_WORDS, refusalWords, STAGE_WORDS } from '../../extensions/issues/daemon/clean-words.ts'
import { bench, child, data, end, slot, there, win } from './issues-clean-rig.ts'

const ex = createExecutor({ mode: 'worker' })
setAgentExecutor(ex)
after(async () => { await ex.run('stopStartTimeHelper', []); setAgentExecutor(undefined); await ex.close() })
const skip = { skip: !win && 'only Windows refuses to remove what is in use' }

/** A stand-in for a pane's process, with a child of its own that has its feet in `dir` until it is told to end it. */
async function pane(dir: string): Promise<{ pid: number; endChild(): Promise<void>; process: ChildProcess }> {
  const inner = `const g = require('child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { cwd: ${JSON.stringify(dir)}, windowsHide: true, stdio: 'ignore' }); process.stdin.once('data', () => { g.once('exit', () => console.log('ended')); g.kill() })`
  const c = await child(inner)
  return { pid: c.pid!, process: c, endChild: () => new Promise((r) => { c.stdout!.once('data', () => r()); c.stdin!.write('end\n') }) }
}

test('the owner\'s own process: the entry stays, the process is named, and once ended the folder goes', skip, async () => {
  const b = await bench()
  const [f, free] = [await b.folder('presa'), await b.folder('livre')]
  const p = await pane(join(f.path, 'sub'))
  b.slots[0] = slot('a1', 'ana', { pid: p.pid })
  const r = await b.ana('clean', { all: true })
  assert.match(r.text, /limpou 1 de 2/)
  assert.match(r.text, /"presa" .*segue em uso\. Um processo seu a segura: node\.exe \(pid \d+\)\. Saída: encerre o processo e limpe de novo\./)
  assert.deepEqual([there(f.path), there(free.path), (await b.used(f.id)).state], [true, false, 'in-use'])
  assert.equal(data(r).results[f.id].result, 'held')
  await p.endChild()
  assert.match((await b.ana('clean', { ids: [f.id] })).text, /limpou 1 de 1/)
})

test('another agent\'s process: left behind with the reason, and it goes on running', skip, async () => {
  const b = await bench()
  const f = await b.folder('presa')
  const p = await pane(f.path)
  b.slots[1] = slot('b1', 'bia', { pid: p.pid })
  const r = await b.ana('clean', { all: true })
  assert.match(r.text, /limpou 0 de 1/)
  assert.match(r.text, /deixado para trás, em uso por outro agente: bia, com node\.exe \(pid \d+\)/)
  const u = await b.used(f.id)
  assert.equal(u.state, 'left')
  assert.match(u.left!, /^em uso por outro agente: bia, com node\.exe/)
  assert.doesNotThrow(() => process.kill(data(r).results[f.id].holders[0].pid as number, 0), 'still there') // signal 0 only looks
  assert.equal((await b.ana('close')).isError ?? false, false, 'and it does not hold the closing')
  await end(p.process)
})

test('a process of nobody: the entry stays, with the program, its pid and both ways out', skip, async () => {
  const b = await bench()
  const f = await b.folder('presa')
  const c = spawn(process.execPath, ['-e', 'console.log(1);setInterval(()=>{},1000)'], { cwd: f.path, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  await new Promise((r) => c.stdout.once('data', r))
  try {
    const r = await b.ana('clean', { all: true })
    assert.match(r.text, new RegExp(`Quem a segura é node\\.exe \\(pid ${c.pid}\\), que não é de nenhuma guia\\. Saída: se foi você que levantou .*encerre-o e limpe de novo; se não é seu, deixe para trás`))
    assert.equal((await b.used(f.id)).state, 'in-use')
    assert.equal(c.exitCode, null)
  } finally { await end(c) }
})

const holder = (pid: number, startedAt: number): Holder => ({ pid, startedAt, name: 'x.exe', how: 'cwd' })
const probe = (rows: [pid: number, ppid: number, born: number][]): Probe => ({
  table: async () => rows.map(([pid, ppid]) => ({ pid, ppid, bytes: 0 })), bornAt: async (pid) => rows.find((r) => r[0] === pid)?.[2],
})

test('whose a process is: by pid and birth, up the table, and never by a pid given again', async () => {
  const slots = [slot('a1', 'ana', { pid: 100 }), slot('b1', 'bia', { pid: 200, status: 'exited' })]
  const who = async (h: Holder, rows: [number, number, number][]): Promise<string | undefined> => (await ownersOf([h], slots, probe(rows))).get(h.pid)!.pane?.name
  assert.equal(await who(holder(102, 3000), [[100, 1, 1000], [101, 100, 2000], [102, 101, 3000]]), 'ana')
  assert.equal(await who(holder(102, 9000), [[100, 1, 1000], [102, 100, 3000]]), undefined, 'the pid is of another process now')
  assert.equal(await who(holder(102, 0), [[100, 1, 1000], [102, 100, 3000]]), undefined, 'a birth nobody told')
  assert.equal(await who(holder(102, 3000), [[100, 1, 5000], [102, 100, 3000]]), undefined, 'a parent younger than the child took a dead one\'s pid')
  assert.equal(await who(holder(102, 3000), [[102, 101, 3000]]), undefined, 'the parent is gone')
  assert.equal(await who(holder(202, 3000), [[200, 1, 1000], [202, 200, 3000]]), undefined, 'a pane that ended')
  assert.equal(await who(holder(102, 3000), [[102, 103, 3000], [103, 102, 3000]]), undefined, 'a circle ends')
  const self = (await ownersOf([holder(100, 1000)], slots, probe([[100, 1, 1000]]))).get(100)!
  assert.equal(self.pane!.self, true)
  assert.match(heldWords([self], 0, 'a1').reason.way, /saia dessa pasta e limpe de novo/)
})

test('nobody found: it says so, and how many could not be read', () => {
  assert.match(heldWords([], 12, 'a1').reason.why, /não achei quem é, e 12 processos não puderam ser lidos/)
  assert.match(heldWords([], 'all', 'a1').reason.why, /não sei olhar/)
  assert.match(heldWords([], 'failed', 'a1').reason.why, /falhou/)
})

test('git: only the record of that worktree, never over a folder that took its place, and no push', () => {
  assert.match(recordWords({ path: 'C:\\t\\w x', off: false, why: 'git 128' }), /git worktree remove "C:\/t\/w x"/)
  assert.doesNotMatch(recordWords({ path: 'C:\\t\\w', off: false, why: 'path-in-use' }), /git worktree/)
  const w = refusalWords('git-unpushed', {})
  assert.match(w.way, /keep .*state left/)
  assert.doesNotMatch(w.way, /push|limpe de novo/)
})

test('every code of the engine has words, a reason and a way out', () => {
  const codes = (file: string, type: string): string[] => {
    const src = readFileSync(new URL(`../../extensions/issues/clean/${file}.ts`, import.meta.url), 'utf8').replace(/\r/g, '')
    const at = src.indexOf(`export type ${type} =`)
    assert.ok(at >= 0, type)
    return [...src.slice(at, src.slice(at).search(/\n(?! {2})/) + at).matchAll(/'([^']+)'/g)].map((m) => m[1]!)
  }
  const all = [...codes('guards', 'GuardCode'), ...codes('git', 'GitCode'), ...codes('remove', 'RefusalCode')]
  assert.ok(all.length >= 26, all.join())
  assert.deepEqual(Object.keys(REFUSAL_WORDS).sort(), [...all].sort())
  for (const code of all) {
    const w = refusalWords(code as never, {}) // without its facts it still speaks
    assert.ok(w.why.length > 10 && w.way.length > 10, code)
    assert.doesNotMatch(w.why + w.way, /undefined|NaN|\[object/, code)
  }
  assert.deepEqual(Object.keys(STAGE_WORDS).sort(), codes('remove', 'Stage').sort())
  const two = refusalWords('git-changes', { repos: [{ path: 'a', problem: 'git-changes' }, { path: 'b', problem: 'git-stash' }, { path: 'c', problem: 'git-stash' }], count: 3 })
  assert.match(two.why, /^tem mudanças que o git ainda não guardou; o repositório tem trabalho guardado no stash$/)
})
