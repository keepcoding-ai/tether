// Staging a version from a zip made here: unpack and rename, what a killed or failed run leaves and how the next one takes it,
// the lock, the free-disk check and the record in state.json. No request leaves the process; the unpack is the system's tar.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'
import { UpdateChecker } from '../../src/update/checker.ts'
import { currentPath, lockPath, partPath, trashDir, unpackDir, versionDir, writeCurrent } from '../../src/update/layout.ts'
import { acquireUpdateLock, discardIncompleteStaging, StageError, stageUpdate, zipEntries, type StageOptions } from '../../src/update/stage.ts'
import { readUpdateState, updateStatePath, writeUpdateState } from '../../src/update/state.ts'

const NOW = '2026-12-23T12:00:00.000Z'
const VERSION = '0.2.0'
const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

/** A zip as the distributable's: files at the top, deflated; a name ending in / is a folder. */
function zipOf(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text)
    const folder = name.endsWith('/')
    const packed = folder ? data : deflateRawSync(data)
    const nameBytes = Buffer.from(name)
    const fields = Buffer.alloc(26) // version, flags, method, time, date, crc, sizes, name length, extra length
    fields.writeUInt16LE(20, 0)
    fields.writeUInt16LE(folder ? 0 : 8, 4)
    fields.writeUInt16LE(0x21, 8)
    fields.writeUInt32LE(crc32(data), 10)
    fields.writeUInt32LE(packed.length, 14)
    fields.writeUInt32LE(data.length, 18)
    fields.writeUInt16LE(nameBytes.length, 22)
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), fields, nameBytes, packed])
    const tail = Buffer.alloc(14) // comment length, disk, attributes, local header offset
    tail.writeUInt32LE(offset, 10)
    central.push(Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), fields, tail, nameBytes]))
    locals.push(local)
    offset += local.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(central.length, 8)
  end.writeUInt16LE(central.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

const FILES = { 'tether.exe': 'the program', 'resources/': '', 'resources/app.asar': 'x'.repeat(5000), 'resources/empty': '' }
const ZIP = zipOf(FILES)

const STATE = {
  v: 1 as const, channel: 'stable', url: 'https://example.invalid/stable.json', current: '0.1.0', lastSequence: 3,
  result: { kind: 'available' as const, version: VERSION },
}

async function setup(over: Partial<StageOptions> = {}, zip = ZIP, folder = 'tether-stage-') {
  const root = mkdtempSync(join(tmpdir(), folder))
  roots.push(root)
  const home = join(root, 'home')
  const statePath = updateStatePath(home)
  await writeUpdateState(statePath, STATE)
  await writeCurrent(root, { current: '0.1.0', bad: [] })
  const requests: string[] = []
  const options: StageOptions = {
    root, statePath, version: VERSION, now: () => new Date(NOW),
    asset: { name: 'tether.zip', url: 'http://localhost/tether.zip', size: zip.length, sha256: createHash('sha256').update(zip).digest('hex') },
    fetch: async url => { requests.push(String(url)); return new Response(new Uint8Array(zip)) },
    ...over,
  }
  const current = readFileSync(currentPath(root), 'utf8')
  const unchanged = (): void => { assert.equal(readFileSync(currentPath(root), 'utf8'), current) }
  const trashed = (): string[] => readdirSync(trashDir(root))
  return { root, home, statePath, options, requests, unchanged, trashed }
}

const code = (expected: string) => (e: unknown): boolean => (e as { code?: unknown }).code === expected
/** A pid that no process has now. */
const deadPid = (): number => spawnSync(process.execPath, ['-e', '']).pid!

describe('update staging', () => {
  test('the zip becomes versions/<v>, state.json says ready and current.json does not change', async () => {
    const t = await setup()
    const folder = await stageUpdate(t.options)
    assert.equal(folder, versionDir(t.root, VERSION))
    assert.equal(readFileSync(join(folder, 'tether.exe'), 'utf8'), 'the program')
    assert.equal(readFileSync(join(folder, 'resources', 'app.asar'), 'utf8'), FILES['resources/app.asar'])
    assert.equal(existsSync(unpackDir(t.root, VERSION)), false)
    assert.equal(existsSync(lockPath(t.root)), false)
    assert.deepEqual(await readUpdateState(t.statePath), { ...STATE, staging: { version: VERSION, step: 'ready', at: NOW } })
    t.unchanged()
    await stageUpdate(t.options)
    assert.equal(t.requests.length, 1, 'a staged version is not downloaded again')
  })

  test('a root with spaces and accents unpacks too', async () => {
    const t = await setup({}, ZIP, 'tether João da Silva ')
    assert.equal(readFileSync(join(await stageUpdate(t.options), 'tether.exe'), 'utf8'), 'the program')
  })

  test('killed while unpacking: the next run sets the leftover aside, takes the lock over and finishes', async () => {
    const t = await setup()
    const { root, statePath, version, asset } = t.options
    const script = `
      import { readFileSync, writeFileSync } from 'node:fs'
      const { stageUpdate } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../../src/update/stage.ts')).href)})
      const zip = Buffer.from(${JSON.stringify(ZIP.toString('base64'))}, 'base64')
      await stageUpdate({
        ...${JSON.stringify({ root, statePath, version, asset })},
        fetch: async () => new Response(new Uint8Array(zip)),
        extract: async (_zip, into) => {
          writeFileSync(into + '/tether.exe', 'half')
          process.stdout.write('unpacking')
          await new Promise(() => setInterval(() => {}, 1000))
        },
      })`
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] })
    const exited = new Promise(resolve => child.once('exit', resolve))
    await Promise.race([new Promise(resolve => child.stdout.once('data', resolve)), exited.then(() => assert.fail('the child ended early'))])
    await assert.rejects(stageUpdate(t.options), code('locked'), 'while it lives, the lock holds')
    child.kill('SIGKILL')
    await exited
    assert.ok(existsSync(unpackDir(root, VERSION)) && existsSync(lockPath(root)), 'the leftovers of the kill')
    assert.equal(existsSync(versionDir(root, VERSION)), false)
    assert.equal((await readUpdateState(statePath))?.staging?.step, 'unpacking')
    t.unchanged()

    await stageUpdate(t.options)
    assert.equal(readFileSync(join(versionDir(root, VERSION), 'tether.exe'), 'utf8'), 'the program')
    assert.equal(existsSync(unpackDir(root, VERSION)), false)
    const aside = t.trashed().find(n => n.startsWith(`${VERSION}.tmp.`))!
    assert.equal(readFileSync(join(trashDir(root), aside, 'tether.exe'), 'utf8'), 'half')
    assert.equal(existsSync(lockPath(root)), false)
    assert.equal(t.requests.length, 0, 'the complete .part of the killed run is used')
    t.unchanged()
  })

  test('at start, half-unpacked folders are set aside and downloads stay', async () => {
    const t = await setup()
    mkdirSync(unpackDir(t.root, '0.1.5'), { recursive: true })
    writeFileSync(partPath(t.root, '0.1.5'), 'partial')
    await discardIncompleteStaging(t.root)
    assert.equal(existsSync(unpackDir(t.root, '0.1.5')), false)
    assert.ok(existsSync(partPath(t.root, '0.1.5')))
    assert.ok(t.trashed().some(n => n.startsWith('0.1.5.tmp.')))
    await stageUpdate(t.options)
    assert.ok(t.trashed().some(n => n.startsWith('0.1.5.part.')), 'staging another version sets it aside')
    t.unchanged()
  })

  test('one update at a time; a dead holder is taken over by one claimant only', async () => {
    const t = await setup()
    const release = await acquireUpdateLock(t.root)
    await assert.rejects(acquireUpdateLock(t.root), code('locked'))
    await assert.rejects(stageUpdate(t.options), code('locked'))
    assert.equal((await readUpdateState(t.statePath))?.staging, undefined)
    mkdirSync(unpackDir(t.root, VERSION), { recursive: true })
    await discardIncompleteStaging(t.root)
    assert.ok(existsSync(unpackDir(t.root, VERSION)), 'the holder is still unpacking')
    await release()
    assert.equal(existsSync(lockPath(t.root)), false)

    writeFileSync(lockPath(t.root), JSON.stringify({ pid: deadPid(), token: 'dead', at: Date.now() }))
    const taken = await Promise.allSettled([acquireUpdateLock(t.root), acquireUpdateLock(t.root), acquireUpdateLock(t.root)])
    assert.equal(taken.filter(r => r.status === 'fulfilled').length, 1)
    for (const r of taken) if (r.status === 'rejected') assert.ok(code('locked')(r.reason), String(r.reason))
  })

  test('a lock from before the machine restarted, or left half written, is stale', async () => {
    const t = await setup()
    writeFileSync(lockPath(t.root), JSON.stringify({ pid: process.pid, token: 'old', at: 0 }))
    await (await acquireUpdateLock(t.root))()
    writeFileSync(lockPath(t.root), '')
    await assert.rejects(acquireUpdateLock(t.root), code('locked'), 'it may be being written')
  })

  test('not enough disk: nothing is asked for and the error says how much is missing', async () => {
    const t = await setup({ freeBytes: async () => 1024 * 1024 })
    await assert.rejects(stageUpdate(t.options), (e: unknown) => e instanceof StageError && e.code === 'disk' && e.missingMB === 200 && /faltam 200 MB/.test(e.message))
    assert.equal(t.requests.length, 0)
    const staging = (await readUpdateState(t.statePath))?.staging
    assert.equal(staging?.step, 'failed')
    assert.equal(staging?.error?.code, 'disk')
    t.unchanged()
  })

  test('an unpacked tree that differs from the zip never becomes a version', async () => {
    const t = await setup({
      extract: async (_zip, into) => {
        mkdirSync(join(into, 'resources'), { recursive: true })
        for (const [name, text] of Object.entries(FILES)) if (!name.endsWith('/')) writeFileSync(join(into, name), name === 'tether.exe' ? 'THE program' : text)
      },
    })
    await assert.rejects(stageUpdate(t.options), (e: unknown) => code('unpack')(e) && /tether\.exe está corrompido/.test((e as Error).message))
    assert.equal(existsSync(versionDir(t.root, VERSION)), false)
    assert.equal(existsSync(unpackDir(t.root, VERSION)), false)
    assert.ok(t.trashed().some(n => n.startsWith(`${VERSION}.tmp.`)))
    assert.equal((await readUpdateState(t.statePath))?.staging?.error?.code, 'unpack')
    t.unchanged()
  })

  test('a name leaving the folder is refused before anything is unpacked', async () => {
    for (const name of ['../out', 'a/../../out', '/out', 'C:/out', '..\\out']) {
      const t = await setup({}, zipOf({ [name]: 'x' }))
      await assert.rejects(stageUpdate(t.options), code('unpack'), name)
      assert.equal(existsSync(unpackDir(t.root, VERSION)), false)
    }
    const t = await setup()
    writeFileSync(join(t.root, 'z'), 'not a zip at all, but long enough to be looked into')
    await assert.rejects(zipEntries(join(t.root, 'z')), code('unpack'))
  })

  test('a version marked bad on this machine is not staged', async () => {
    const t = await setup()
    await writeCurrent(t.root, { current: '0.1.0', bad: [VERSION] })
    await assert.rejects(stageUpdate(t.options), code('bad'))
    assert.equal(t.requests.length, 0)
  })

  test('the checker keeps the staging record, and the fields the previous version reads stay', async () => {
    const t = await setup()
    await stageUpdate(t.options)
    const checker = new UpdateChecker({
      home: t.home, current: '0.1.0', channel: () => 'stable', url: () => STATE.url, publicKeys: ['k'], fromSource: false,
      fetch: async () => { throw new Error('offline') }, now: () => new Date(NOW),
    })
    const state = await checker.checkNow()
    assert.equal(state?.staging?.step, 'ready')
    assert.deepEqual(await readUpdateState(t.statePath), state)
    assert.equal(state?.v, 1)
    assert.equal(state?.lastSequence, 3)
  })
})
