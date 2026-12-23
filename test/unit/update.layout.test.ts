// The versioned layout of an install in a temp folder: current.json, the switch and what it refuses.
import assert from 'node:assert/strict'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { currentPath, LayoutError, moveAside, readCurrent, switchCurrent, trashDir, versionDir, writeCurrent } from '../../src/update/layout.ts'

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

function setup(...versions: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'tether-layout-'))
  roots.push(root)
  for (const v of versions) {
    mkdirSync(join(root, 'versions', v), { recursive: true })
    writeFileSync(join(root, 'versions', v, 'tether.exe'), v)
  }
  return root
}

const code = (expected: string) => (e: unknown): boolean => e instanceof LayoutError && e.code === expected
const raw = (root: string): string => readFileSync(currentPath(root), 'utf8')

describe('update layout', () => {
  test('no current.json reads as undefined; a written one reads back and leaves no temp file', async () => {
    const root = setup()
    assert.equal(await readCurrent(root), undefined)
    await writeCurrent(root, { current: '0.1.0', bad: [] })
    assert.deepEqual(await readCurrent(root), { current: '0.1.0', bad: [] })
    assert.deepEqual(readdirSync(root), ['current.json'])
  })

  // Windows refuses a rename over a file somebody has open (an antivirus reading it, under load): seen killing the launcher.
  test('current.json held open for longer than the usual retries is still written', async () => {
    const root = setup()
    await writeCurrent(root, { current: '0.1.0', bad: [] })
    const held = openSync(currentPath(root), 'r')
    const release = setTimeout(() => closeSync(held), 1_500)
    try {
      await writeCurrent(root, { current: '0.2.0', bad: [] })
    } finally { clearTimeout(release); try { closeSync(held) } catch { /* already */ } }
    assert.equal((await readCurrent(root))?.current, '0.2.0')
    assert.deepEqual(readdirSync(root), ['current.json'])
  })

  test('a switch keeps the replaced version as previous and removes no version folder', async () => {
    const root = setup('0.1.0', '0.2.0', '0.3.0')
    assert.deepEqual(await switchCurrent(root, '0.1.0'), { current: '0.1.0', bad: [] })
    assert.deepEqual(await switchCurrent(root, '0.2.0'), { current: '0.2.0', previous: '0.1.0', bad: [] })
    assert.deepEqual(await switchCurrent(root, '0.3.0'), { current: '0.3.0', previous: '0.2.0', bad: [] })
    assert.deepEqual(await readCurrent(root), { current: '0.3.0', previous: '0.2.0', bad: [] })
    assert.deepEqual(readdirSync(join(root, 'versions')), ['0.1.0', '0.2.0', '0.3.0'])
  })

  test('switching again to the current version keeps previous, and clears a pending naming it', async () => {
    const root = setup('0.1.0', '0.2.0')
    await writeCurrent(root, { current: '0.2.0', previous: '0.1.0', bad: [] })
    const before = raw(root)
    await switchCurrent(root, '0.2.0')
    assert.equal(raw(root), before)
    await writeCurrent(root, { current: '0.2.0', previous: '0.1.0', pending: '0.2.0', bad: [] })
    assert.deepEqual(await switchCurrent(root, '0.2.0'), { current: '0.2.0', previous: '0.1.0', bad: [] })
  })

  test('a version that is not there, is bad or is not x.y.z is refused and nothing is written', async () => {
    const root = setup('0.1.0', '0.2.0')
    await writeCurrent(root, { current: '0.1.0', bad: ['0.2.0'] })
    const before = raw(root)
    await assert.rejects(switchCurrent(root, '0.9.0'), code('missing'))
    await assert.rejects(switchCurrent(root, '0.2.0'), code('bad'))
    await assert.rejects(switchCurrent(root, '../0.1.0'), code('version'))
    assert.throws(() => versionDir(root, '..'), code('version'))
    assert.equal(raw(root), before)
  })

  test('a current.json that does not read is an error and is left as it is', async () => {
    const root = setup('0.1.0')
    for (const text of ['', '{"current": "0.1', '{"current":"..","bad":[]}', '{"current":"0.1.0","previous":"x"}']) {
      writeFileSync(currentPath(root), text)
      await assert.rejects(readCurrent(root), code('format'))
      await assert.rejects(switchCurrent(root, '0.1.0'), code('format'))
      assert.equal(raw(root), text)
    }
  })

  test('fields of a later version survive a switch, and a missing bad list reads as empty', async () => {
    const root = setup('0.1.0', '0.2.0')
    writeFileSync(currentPath(root), '{"current":"0.1.0","later":2}')
    assert.deepEqual((await readCurrent(root))?.bad, [])
    await switchCurrent(root, '0.2.0')
    assert.deepEqual(JSON.parse(raw(root)), { current: '0.2.0', previous: '0.1.0', later: 2, bad: [] })
  })

  test('a switch starts the attempts over and keeps confirmed; a file without them reads as it is', async () => {
    const root = setup('0.1.0', '0.2.0')
    writeFileSync(currentPath(root), '{"current":"0.1.0"}')
    assert.deepEqual(await readCurrent(root), { current: '0.1.0', bad: [] })
    await writeCurrent(root, { current: '0.1.0', attempts: 2, confirmed: '0.1.0', bad: [] })
    await switchCurrent(root, '0.1.0')
    assert.equal((await readCurrent(root))?.attempts, 2, 'no switch, no reset')
    assert.deepEqual(await switchCurrent(root, '0.2.0'), { current: '0.2.0', previous: '0.1.0', confirmed: '0.1.0', bad: [] })
  })

  test('attempts that are not a count, or a confirmed that is not a version, are a format error', async () => {
    const root = setup()
    for (const field of ['"attempts":-1', '"attempts":"1"', '"attempts":1.5', '"confirmed":"x"']) {
      writeFileSync(currentPath(root), `{"current":"0.1.0",${field}}`)
      await assert.rejects(readCurrent(root), code('format'), field)
    }
  })

  test('moveAside keeps what it takes, under staging/trash, and accepts an absent path', async () => {
    const root = setup()
    const file = join(root, 'left.part')
    for (const text of ['one', 'two']) {
      writeFileSync(file, text)
      await moveAside(root, file)
    }
    await moveAside(root, file)
    assert.equal(existsSync(file), false)
    assert.deepEqual(readdirSync(trashDir(root)).map(n => readFileSync(join(trashDir(root), n), 'utf8')).sort(), ['one', 'two'])
  })
})
