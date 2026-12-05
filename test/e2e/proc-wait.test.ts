// The wait request ("Espere") driven through the CLI as agents would, against a REAL tetherd and a REAL tether-procd in a
// home of their own: kai asks to wait, ana tries restart/stop/rm and gets the wait, --override passes and is in the
// history, unwait lifts it, an expired --until is no wait.
// Run: node --test --test-concurrency=1 test/e2e/proc-wait.test.ts
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { ProcState } from '../../src/daemon/procs.ts'
import { pidAlive, SuiteDaemon } from './daemon-driver.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const CLI = join(ROOT, 'bin', 'tether.mjs')
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

const root = mkdtempSync(join(tmpdir(), 'tether-proc-wait-'))
const home = join(root, 'home')
const work = join(root, 'work')
mkdirSync(home); mkdirSync(work)
const tag = randomBytes(4).toString('hex')
const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\tether-proc-wait-e2e-${tag}` : join(home, 'd.sock')
const suite = new SuiteDaemon(home, pipe)
const seen = new Set<number>()
const SLEEPER = ['node', '-e', 'setInterval(() => {}, 1000)']

function tether(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, TETHER_HOME: home, TETHER_PIPE: pipe }
  delete env.TETHER_SLOT_ID
  delete env.TETHER_PROCD_PIPE
  return new Promise((res) => {
    execFile(process.execPath, [CLI, ...args], { env, cwd: work, windowsHide: true, encoding: 'utf8', timeout: 60_000 }, (err, stdout, stderr) => {
      res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })
    })
  })
}
async function proc(name: string): Promise<ProcState> {
  const r = await tether(['proc', 'info', name, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const p = (JSON.parse(r.stdout) as { proc: ProcState }).proc
  if (p.pid) seen.add(p.pid)
  return p
}

before(async () => { await suite.connect() })

after(async () => {
  try {
    if (suite.pid && pidAlive(suite.pid)) {
      for (const n of ['build', 'api']) await tether(['proc', 'stop', n, '--override'])
      await tether(['proc', 'host', 'stop', '--force'])
      await suite.shutdown()
    }
    const deadline = Date.now() + 10_000
    while ([...seen].some(pidAlive) && Date.now() < deadline) await sleep(200)
    assert.deepEqual([...seen].filter(pidAlive), [], 'processes left after the suite')
  } finally {
    for (let i = 0; i < 5; i++) { try { rmSync(root, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})

test('agent tries restart, gets the wait; the asker is not refused', async () => {
  let r = await tether(['proc', 'start', 'build', '--as', 'kai', '--need', 'bia:screenshots', '--', ...SLEEPER])
  assert.equal(r.code, 0, r.stderr)
  const pid = (await proc('build')).pid
  r = await tether(['proc', 'wait', 'build', '--as', 'kai', '--reason', 'e2e do checkout em andamento', '--until', '30m'])
  assert.equal(r.code, 0, r.stderr)
  const w = (await proc('build')).card.wait
  assert.equal(w?.who, 'kai')
  assert.equal(w?.reason, 'e2e do checkout em andamento')
  assert.ok(w?.until && Date.parse(w.until) > Date.now())

  for (const sub of ['restart', 'stop']) {
    r = await tether(['proc', sub, 'build', '--as', 'ana'])
    assert.equal(r.code, 3, `${sub}: ${r.stderr}`)
    assert.match(r.stdout, /kai/); assert.match(r.stdout, /e2e do checkout em andamento/); assert.match(r.stdout, /--override/)
  }
  const after = await proc('build')
  assert.equal(after.status, 'running'); assert.equal(after.pid, pid, 'nothing was touched')
  assert.match((await tether(['proc', 'history', 'build'])).stdout, /quis reiniciar, recusado: kai pediu para esperar/)
  assert.match((await tether(['proc', 'ls'])).stdout, /build: espere: kai — e2e do checkout em andamento/)
  assert.match((await tether(['proc', 'info', 'build'])).stdout, /espere: kai — e2e do checkout em andamento/)

  // the asker is not refused by his own wait: a restart by kai goes through
  r = await tether(['proc', 'restart', 'build', '--as', 'kai'])
  assert.equal(r.code, 0, r.stderr)
  assert.notEqual((await proc('build')).pid, pid)
})

test('override passes and is recorded; unwait lifts; an expired --until is no wait', async () => {
  let r = await tether(['proc', 'restart', 'build', '--as', 'ana', '--override'])
  assert.equal(r.code, 0, r.stderr)
  assert.equal((await proc('build')).status, 'running')
  assert.match((await tether(['proc', 'history', 'build'])).stdout, /passou por cima do pedido de espera para reiniciar: espera de kai: e2e do checkout em andamento/)

  r = await tether(['proc', 'unwait', 'build', '--as', 'ana'])
  assert.notEqual(r.code, 0, 'only the asker lifts it')
  r = await tether(['proc', 'unwait', 'build', '--as', 'kai'])
  assert.equal(r.code, 0, r.stderr)
  assert.equal((await proc('build')).card.wait, undefined)
  r = await tether(['proc', 'restart', 'build', '--as', 'ana'])
  assert.equal(r.code, 0, r.stderr)

  // the wait of a past time cannot be asked; a short one expires by itself
  r = await tether(['proc', 'wait', 'build', '--as', 'kai', '--reason', 'curto', '--until', '2s'])
  assert.equal(r.code, 0, r.stderr)
  assert.equal((await tether(['proc', 'restart', 'build', '--as', 'ana'])).code, 3)
  await sleep(2500)
  r = await tether(['proc', 'restart', 'build', '--as', 'ana'])
  assert.equal(r.code, 0, `expired = no wait: ${r.stdout}${r.stderr}`)
})

test('usage: wait needs --reason to ask; plain wait still waits for the ports', async () => {
  assert.equal((await tether(['proc', 'wait', 'build', '--until', '10m'])).code, 2)
  assert.equal((await tether(['proc', 'wait', 'build', '--reason', 'x', '--until', 'lixo'])).code, 2)
  assert.equal((await tether(['proc', 'wait', 'build', '--timeout', '5s'])).code, 0)
})
