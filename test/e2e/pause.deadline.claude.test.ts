// E2E of the polite pause's deadline side with REAL Claude Code (haiku) in a PRIVATE tetherd (temp home, unique pipe).
// Two claude slots are stuck in ONE long Bash call (`sleep 150`), so neither can answer the request in time:
//  - S stays silent: at the deadline the daemon interrupts it (Esc): stopped-silent, `interruptedAt`, the last words as note.
//  - M asks for more time (the CLI `tether pause more`, run on behalf of the slot: inducing the model to call the tool
//    while it sits in a Bash call is not possible, so the verb is driven directly): the deadline moves out by the
//    granted minutes, M is still live when S is interrupted, and it is interrupted only at the extended deadline.
// Then `pause-resume` types the notes back and both turns restart.
// Run: node --test --test-concurrency=1 test/e2e/pause.deadline.claude.test.ts
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { PauseBatch, PauseEntry } from '../../src/daemon/pause.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { openSlot, SuiteDaemon } from './daemon-driver.ts'
import { aliveProcs, type Proc, type Terminal } from './harness.ts'

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const CLI = resolve(import.meta.dirname, '../../bin/tether.mjs')
const root = mkdtempSync(join(tmpdir(), 'tether-pausedl-'))
const home = join(root, 'home')
const work = join(root, 'work')
mkdirSync(home); mkdirSync(work)
const tag = randomBytes(4).toString('hex')
const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\tether-pausedl-${tag}` : join(home, 'd.sock')
const suite = new SuiteDaemon(home, pipe)
const terminals: Terminal[] = []
const trees: Proc[][] = []

before(async () => { await suite.connect() })

after(async () => {
  for (const t of terminals) if (t.alive) await t.ensureMinUptime()
  try { await suite.shutdown() } finally {
    for (const t of terminals) t.dispose()
    const left = await aliveProcs(trees.flat())
    for (let i = 0; i < 5; i++) { try { rmSync(root, { recursive: true, force: true }); break } catch { await sleep(300) } }
    assert.deepEqual(left.map(p => `${p.pid} ${p.name}`), [], 'orphan processes after the suite')
  }
})

async function states(): Promise<SlotState[]> { return (await suite.client.request({ t: 'list' })).slots! }
async function waitFor<T>(what: string, fn: () => Promise<T | undefined> | T | undefined, timeout = 120_000): Promise<T> {
  const deadline = Date.now() + timeout
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > deadline) throw new Error(`timeout (${timeout} ms) waiting for ${what}\n--- daemon log ---\n${suite.log().slice(-1500)}`)
    await sleep(250)
  }
}
const getBatch = async (): Promise<PauseBatch | null> => (await suite.client.request({ t: 'pause-get' })).pause ?? null
const entryNow = async (id: string): Promise<PauseEntry | undefined> => (await getBatch())?.entries.find(e => e.slotId === id)
const turnOf = async (id: string) => (await states()).find(s => s.slotId === id)?.turn

const DEADLINE_MS = 30_000
const MORE_MIN = 1
const TASK = 'Escreva a palavra "iniciando" e então rode UMA única chamada Bash com exatamente este comando: `sleep 150; echo fim`. '
  + 'Não faça mais nada enquanto ela roda. Quando terminar, responda apenas: pronto.'

test('pause deadline: a silent agent is interrupted at the deadline with its last words as note; a `more` moves the deadline out', { timeout: 600_000 }, async () => {
  const ids: string[] = []
  for (let i = 0; i < 2; i++) {
    const { slot } = await suite.client.request({ t: 'create', kind: 'claude', cwd: work, args: ['--model', 'haiku'] })
    ids.push(slot!.slotId)
    const term = await openSlot(suite.client, slot!.slotId)
    terminals.push(term)
    trees.push(await term.tree())
  }
  const [idS, idM] = ids as [string, string]
  for (const t of terminals) await t.type(TASK)
  for (const id of ids) await waitFor(`turn busy of ${id}`, async () => (await turnOf(id)) === 'busy')
  // both agents are inside the long Bash call
  await waitFor('both agents running the sleep', () => terminals.every(t => /sleep 150/.test(t.screen())) || undefined, 90_000)

  const t0 = Date.now()
  const started = (await suite.client.request({ t: 'pause-start', slotIds: ids, deadlineMs: DEADLINE_MS })).pause!
  const dueS = Date.parse(started.entries.find(e => e.slotId === idS)!.deadlineAt!)
  const dueM0 = Date.parse(started.entries.find(e => e.slotId === idM)!.deadlineAt!)
  assert.ok(Math.abs(dueS - (t0 + DEADLINE_MS)) < 5_000, 'deadline ~30 s ahead')

  // ---- M asks for more time (the CLI on behalf of the slot) ----
  const out = execFileSync(process.execPath, [CLI, 'pause', 'more', String(MORE_MIN), 'preciso de mais um minuto para a tarefa', '--slot', idM],
    { env: { ...process.env, TETHER_HOME: home }, encoding: 'utf8' })
  console.log(`# cli: ${out.trim()}`)
  const extended = await waitFor('M entry carries the extension', async () => { const e = await entryNow(idM); return e?.more ? e : undefined }, 15_000)
  const dueM = Date.parse(extended.deadlineAt!)
  assert.equal(extended.more!.minutes, MORE_MIN)
  assert.equal(dueM - dueM0, MORE_MIN * 60_000, 'the deadline moved out by exactly the granted minutes')
  assert.ok(extended.state === 'preparing' || extended.state === 'delivered', `M is live (${extended.state})`)

  // ---- S: silent, interrupted at its deadline ----
  const s = await waitFor('S interrupted at the deadline', async () => { const e = await entryNow(idS); return e?.state === 'stopped-silent' ? e : undefined }, 90_000)
  assert.ok(s.interruptedAt, 'S carries interruptedAt')
  assert.ok(Date.parse(s.interruptedAt!) >= dueS - 500, `not interrupted before the deadline (${Date.parse(s.interruptedAt!) - dueS} ms)`)
  assert.ok(Date.parse(s.interruptedAt!) <= dueS + 25_000, `interrupted promptly after the deadline (${Date.parse(s.interruptedAt!) - dueS} ms)`)
  console.log(`# S: stopped-silent +${Math.round((Date.parse(s.interruptedAt!) - t0) / 1000)}s note=${JSON.stringify(s.note)}`)
  assert.ok(s.note && s.note.trim().length > 0, `S has a note: the last words (${JSON.stringify(s.note)})`)
  await waitFor('S turn over', async () => (await turnOf(idS)) === undefined, 30_000)

  // M was NOT interrupted with S: its deadline had been postponed
  const mMid = (await entryNow(idM))!
  assert.ok(mMid.state === 'preparing' || mMid.state === 'delivered', `M still live while S was interrupted (${mMid.state})`)
  assert.equal(mMid.interruptedAt, undefined)

  // ---- M: interrupted only at the extended deadline ----
  const m = await waitFor('M interrupted at the extended deadline', async () => { const e = await entryNow(idM); return e?.state === 'stopped-silent' ? e : undefined }, 150_000)
  assert.ok(Date.parse(m.interruptedAt!) >= dueM - 500, `M not interrupted before the extended deadline (${Date.parse(m.interruptedAt!) - dueM} ms)`)
  assert.ok(Date.parse(m.interruptedAt!) <= dueM + 25_000, `M interrupted promptly after the extended deadline (${Date.parse(m.interruptedAt!) - dueM} ms)`)
  assert.ok(Date.parse(m.interruptedAt!) - Date.parse(s.interruptedAt!) > 40_000, 'M outlived S by about the extension')
  console.log(`# M: stopped-silent +${Math.round((Date.parse(m.interruptedAt!) - t0) / 1000)}s (deadline moved +${MORE_MIN} min) note=${JSON.stringify(m.note)}`)
  await waitFor('M turn over', async () => (await turnOf(idM)) === undefined, 30_000)

  // ---- resume: both get their note and work again ----
  const resumed = (await suite.client.request({ t: 'pause-resume' })).pause!
  assert.equal(resumed.state, 'resuming')
  for (const id of ids) await waitFor(`turn busy again of ${id}`, async () => (await turnOf(id)) === 'busy', 90_000)
  console.log('# resume: both slots turn=busy again')
})
