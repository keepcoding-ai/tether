// The process' ficha (purpose, owner, needs) driven through the CLI as agents would, against a REAL tetherd and a REAL
// tether-procd in a home of their own: start with the ficha, the owner defaults to who started it, update with
// `proc note`, drop a need, `proc ls --owner`, `proc mine`, and the usage errors.
// Run: node --test --test-concurrency=1 test/e2e/proc-card.test.ts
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

const root = mkdtempSync(join(tmpdir(), 'tether-proc-card-'))
const home = join(root, 'home')
const work = join(root, 'work')
mkdirSync(home); mkdirSync(work)
const tag = randomBytes(4).toString('hex')
const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\tether-proc-card-e2e-${tag}` : join(home, 'd.sock')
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
      for (const n of ['build', 'api']) await tether(['proc', 'stop', n, '--force', 'fim do teste'])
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

test('start with the ficha: it is on the card, in info and in ls', async () => {
  const r = await tether(['proc', 'start', 'build', '--as', 'kai', '--purpose', 'build contínuo do atrium', '--need', 'ana:e2e do checkout', '--need', 'bia:screenshots', '--', ...SLEEPER])
  assert.equal(r.code, 0, r.stderr)
  const p = await proc('build')
  assert.equal(p.card.purpose, 'build contínuo do atrium')
  assert.equal(p.card.owner, 'kai', 'no --owner: whoever started it looks after it')
  assert.deepEqual(p.card.needs?.map(n => `${n.who}:${n.what}`), ['ana:e2e do checkout', 'bia:screenshots'])
  const info = (await tether(['proc', 'info', 'build'])).stdout
  assert.match(info, /para quê:\s+build contínuo do atrium/)
  assert.match(info, /cuida:\s+kai/)
  assert.match(info, /precisam:\s+ana: e2e do checkout/)
  const ls = (await tether(['proc', 'ls'])).stdout
  assert.match(ls, /build\s+rodando[^\n]*kai/)
  assert.match(ls, /build: precisam dele: ana: e2e do checkout; bia: screenshots/)
})

test('another agent starts another process: its own owner, no ficha asked', async () => {
  const r = await tether(['proc', 'start', 'api', '--as', 'ana', '--', ...SLEEPER])
  assert.equal(r.code, 0, r.stderr)
  const p = await proc('api')
  assert.equal(p.card.owner, 'ana')
  assert.equal(p.card.purpose, undefined)
})

test('note: updates a running process, renews a need, drops a need, clears the purpose', async () => {
  let r = await tether(['proc', 'note', 'build', '--as', 'kai', '--purpose', 'build do atrium', '--need', 'ana:e2e do carrinho', '--need', 'caio:deploy', '--done-need', 'bia'])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /ficha de build atualizada/)
  let p = await proc('build')
  assert.equal(p.status, 'running', 'noting never touches the run')
  assert.equal(p.card.purpose, 'build do atrium')
  assert.deepEqual(p.card.needs?.map(n => `${n.who}:${n.what}`), ['ana:e2e do carrinho', 'caio:deploy'])
  r = await tether(['proc', 'note', 'build', '--done-need', 'ana', '--done-need', 'caio', '--purpose', ''])
  assert.equal(r.code, 0, r.stderr)
  p = await proc('build')
  assert.equal(p.card.purpose, undefined)
  assert.equal(p.card.needs, undefined)
  assert.match((await tether(['proc', 'history', 'build'])).stdout, /atualizou a ficha: purpose, needs/)
})

test('ls --owner and mine: each agent sees what it looks after; the owner can be handed over', async () => {
  const owned = async (args: string[]) => ((JSON.parse((await tether([...args, '--json'])).stdout) as ProcState[]).map(s => s.name))
  assert.deepEqual(await owned(['proc', 'ls', '--owner', 'ana']), ['api'])
  assert.deepEqual(await owned(['proc', 'mine', '--as', 'kai']), ['build'])
  assert.deepEqual(await owned(['proc', 'mine', '--as', 'ana']), ['api'])
  const none = await tether(['proc', 'mine', '--as', 'zeca'])
  assert.equal(none.code, 0)
  assert.match(none.stdout, /você não cuida de nenhum processo/)
  const r = await tether(['proc', 'note', 'build', '--owner', 'ana'])
  assert.equal(r.code, 0, r.stderr)
  assert.deepEqual(await owned(['proc', 'mine', '--as', 'ana']), ['api', 'build'])
  assert.deepEqual(await owned(['proc', 'mine', '--as', 'kai']), [])
})

test('usage errors exit 2', async () => {
  for (const args of [
    ['proc', 'note', 'build'],
    ['proc', 'note', 'build', '--need', 'sem-dois-pontos'],
    ['proc', 'note', 'build', '--need', 'ana:'],
    ['proc', 'stop', 'build', '--purpose', 'x'],
    ['proc', 'mine', 'build'],
  ]) {
    const r = await tether(args)
    assert.equal(r.code, 2, `${args.join(' ')}: ${r.stderr}`)
  }
})
