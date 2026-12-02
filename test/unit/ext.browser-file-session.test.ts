// The file tabs' sessions (file-session.ts), with no Electron: a session is made only after the page is checked and allowed, one
// partition serves a (folder, owner) pair every time it opens, and "only this time" is the named agent's alone.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileSessions } from '../../extensions/browser/file-session.ts'
import { Refused } from '../../app/main/local-page/refusal.ts'

const fakeSession = (): never => ({
  protocol: { handle() {}, unhandle() {} },
  webRequest: { onBeforeRequest() {}, onErrorOccurred() {} },
  setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, setDisplayMediaRequestHandler() {},
  setSpellCheckerEnabled() {}, on() {}, async setProxy() {}, async closeAllConnections() {}, async clearStorageData() {},
}) as never

function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'file-session-')))
  const dir = join(base, 'proj', 'site')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'page.html'), '<p>x</p>')
  const made = new Map<string, number>()
  const sessions = new Map<string, never>()
  const files = new FileSessions({
    log: () => {},
    fromPartition: partition => {
      made.set(partition, (made.get(partition) ?? 0) + 1)
      if (!sessions.has(partition)) sessions.set(partition, fakeSession())
      return sessions.get(partition)!
    },
  })
  return { base, dir, files, made, done: () => { files.dispose(); rmSync(base, { recursive: true, force: true }) } }
}

describe('browser: file sessions', () => {
  test('a refused page makes no session: 300 holds released before open() leave none behind', async () => {
    const t = setup()
    try {
      for (let i = 0; i < 300; i++) {
        const folder = await t.files.acquire(t.dir, 'profile:p1', 'slot-a')
        folder.release() // the page was missing, or the person said no
      }
      assert.equal(t.files.made, 0)
      assert.equal(t.made.size, 0)
      assert.equal(t.files.size, 0)
    } finally { t.done() }
  })

  test('a folder asked while the first hold is open makes its session only at open()', async () => {
    const t = setup()
    try {
      const folder = await t.files.acquire(t.dir, 'profile:p1', 'slot-a')
      assert.equal(t.files.made, 0)
      await folder.open()
      assert.equal(t.files.made, 1)
      await folder.open() // a second tab of the pair
      assert.equal(t.files.made, 1)
      folder.release()
    } finally { t.done() }
  })

  test('"only this time" holds for the named agent, not for another agent of the same profile', async () => {
    const t = setup()
    try {
      const a = await t.files.acquire(t.dir, 'profile:p1', 'slot-a')
      a.allow()
      const b = await t.files.acquire(t.dir, 'profile:p1', 'slot-b')
      assert.equal(a.allowed, true)
      assert.equal(b.allowed, false)
      const a2 = await t.files.acquire(t.dir, 'profile:p1', 'slot-a') // a popup of A's folder
      assert.equal(a2.allowed, true)
      assert.notEqual(a.partition, b.partition)
      a.release(); a2.release(); b.release()
      const again = await t.files.acquire(t.dir, 'profile:p1', 'slot-a') // all its tabs closed: asks again
      assert.equal(again.allowed, false)
      again.release()
    } finally { t.done() }
  })

  test('the partition of a pair is the same every time, so the session is reused; the last tab revokes the folder', async () => {
    const t = setup()
    try {
      const first = await t.files.acquire(t.dir, 'profile:p1', 'slot-a')
      await first.open()
      const partition = first.partition
      first.release()
      assert.equal(first.revoked, true)
      assert.equal(t.files.size, 0)
      const second = await t.files.acquire(t.dir, 'profile:p1', 'slot-a')
      assert.equal(second.partition, partition)
      await second.open()
      assert.equal(second.revoked, false)
      assert.deepEqual([...t.made.keys()], [partition])
      second.release()
      const other = await t.files.acquire(t.dir, 'person', '')
      assert.notEqual(other.partition, partition)
      other.release()
    } finally { t.done() }
  })

  test('open() on a revoked hold refuses', async () => {
    const t = setup()
    try {
      const folder = await t.files.acquire(t.dir, 'person', '')
      folder.release()
      await assert.rejects(folder.open(), (e: unknown) => e instanceof Refused)
      assert.equal(t.files.made, 0)
    } finally { t.done() }
  })
})
