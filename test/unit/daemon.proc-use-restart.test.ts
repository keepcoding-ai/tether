// A use declared by a panel survives a hard kill of tetherd (e2e proc.test.ts (m)), with a REAL tetherd process in a home of
// its own (no Electron): the use is on disk at the reply and the new tetherd keeps it. A kill runs no shutdown path.
// Run: node --import ./test/svg-hook.mjs --test test/unit/daemon.proc-use-restart.test.ts
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { procUsesPath } from '../../src/core/paths.ts'
import { killOwned } from '../kill.ts'
import { pidAlive, SuiteDaemon } from '../e2e/daemon-driver.ts'

const root = mkdtempSync(join(tmpdir(), 'tether-use-'))
const home = join(root, 'home')
mkdirSync(home)
const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\tether-use-${process.pid}-${Date.now()}` : join(home, 'd.sock')
let suite = new SuiteDaemon(home, pipe)
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

before(async () => { await suite.connect() })
after(async () => {
  try {
    await suite.client.request({ t: 'proc-host-stop', force: true } as never).catch(() => undefined)
    await suite.shutdown()
  } finally {
    for (let i = 0; i < 5; i++) { try { rmSync(root, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})

test('the use of a panel is on disk at the reply and outlives a hard kill of tetherd', async () => {
  const slotId = (await suite.client.request({ t: 'create', kind: 'shell', cwd: root, name: 'painel-a' })).slot!.slotId
  await suite.client.request({ t: 'proc-start', name: 'svc', recipe: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: root }, by: { slotId } })
  const used = await suite.client.request({ t: 'proc-use', name: 'svc', duration: '10m', purpose: 'curto', by: { slotId } })
  assert.equal(used.proc!.uses?.length, 1, 'declared')
  assert.ok(existsSync(procUsesPath(home, 'svc')), 'the uses file is on disk at the reply')

  const owned = suite.owned!
  assert.equal(await killOwned(owned, { tree: false }), 'killed')
  for (let i = 0; i < 100 && pidAlive(owned.pid); i++) await sleep(100)
  suite.client.close()
  suite = new SuiteDaemon(home, pipe)
  await suite.connect()
  const again = (await suite.client.request({ t: 'proc-info', name: 'svc' })).proc!
  const log = readFileSync(join(home, 'tetherd.log'), 'utf8').split('\n').filter((l) => l.includes(slotId)).join('\n')
  assert.equal(again.uses?.length, 1, `the use of slot ${slotId} outlived tetherd; log of the slot:\n${log}`)
  assert.equal(again.uses![0]!.purpose, 'curto')
})
