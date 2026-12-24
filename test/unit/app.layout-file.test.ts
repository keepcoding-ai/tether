// layout.json is overwritten only after its previous content moved to layout.json.bak, and a lost or corrupt
// layout.json is read from the backup: a crash or a bad save never costs the person their arrangement.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadLayoutFile, loadWaitingSlots, saveLayoutFile } from '../../app/main/layout-file.ts'
import { Executor } from '../../src/exec/executor.ts'
import { tempDirs } from './tmp.helpers.ts'

const tmp = tempDirs('tether-layout-file-')
const ex = new Executor({ mode: 'inline' })
after(async () => { await ex.close(); tmp.cleanup() })

describe('layout file', () => {
  test('waiting slots: none without a file or field, the ids when present, null when the file cannot be read', async () => {
    const home = tmp.make()
    assert.deepEqual(await loadWaitingSlots(ex, home), [])
    const path = join(home, 'sync-state.json')
    writeFileSync(path, JSON.stringify({ v: 1, base: {} }))
    assert.deepEqual(await loadWaitingSlots(ex, home), [])
    writeFileSync(path, JSON.stringify({ v: 1, base: {}, waiting: ['s2', 3] }))
    assert.deepEqual(await loadWaitingSlots(ex, home), [{ slotId: 's2' }], 'an older tether left no reason')
    writeFileSync(path, JSON.stringify({ v: 1, base: {}, waiting: ['s2', 's3'], waitingFor: { s2: { place: 'terreno', rel: 'x' }, s3: { locked: true } } }))
    assert.deepEqual(await loadWaitingSlots(ex, home), [{ slotId: 's2', place: 'terreno', rel: 'x' }, { slotId: 's3', locked: true }])
    writeFileSync(path, '{"waiting": [')
    assert.equal(await loadWaitingSlots(ex, home), null)
  })

  test('first save: no backup yet, the file is written whole', async () => {
    const path = join(tmp.make(), 'layout.json')
    await saveLayoutFile(ex, path, { panels: { a: 1 } })
    assert.deepEqual(await loadLayoutFile(ex, path), { panels: { a: 1 } })
    assert.equal(existsSync(`${path}.bak`), false)
    assert.equal(existsSync(`${path}.${process.pid}.tmp`), false, 'the temp file was renamed away')
  })

  test('second save keeps the previous content in .bak', async () => {
    const path = join(tmp.make(), 'layout.json')
    await saveLayoutFile(ex, path, { panels: { a: 1, b: 2 } })
    await saveLayoutFile(ex, path, { panels: { a: 1 } })
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { panels: { a: 1 } })
    assert.deepEqual(JSON.parse(readFileSync(`${path}.bak`, 'utf8')), { panels: { a: 1, b: 2 } })
  })

  test('missing, empty or corrupt layout.json falls back to the backup', async () => {
    const path = join(tmp.make(), 'layout.json')
    await saveLayoutFile(ex, path, { panels: { a: 1, b: 2 } })
    await saveLayoutFile(ex, path, { panels: { a: 1 } })
    writeFileSync(path, '')
    assert.deepEqual(await loadLayoutFile(ex, path), { panels: { a: 1, b: 2 } }, 'empty file')
    writeFileSync(path, '{"panels": {')
    assert.deepEqual(await loadLayoutFile(ex, path), { panels: { a: 1, b: 2 } }, 'corrupt file')
  })

  test('a corrupt layout.json never replaces a good backup on save', async () => {
    const path = join(tmp.make(), 'layout.json')
    await saveLayoutFile(ex, path, { panels: { a: 1, b: 2 } })
    await saveLayoutFile(ex, path, { panels: { a: 1 } })
    writeFileSync(path, 'garbage')
    await saveLayoutFile(ex, path, { panels: {} })
    assert.deepEqual(JSON.parse(readFileSync(`${path}.bak`, 'utf8')), { panels: { a: 1, b: 2 } }, 'the backup of the last good save stays')
    assert.deepEqual(await loadLayoutFile(ex, path), { panels: {} })
  })

  test('nothing on disk: null', async () => {
    assert.equal(await loadLayoutFile(ex, join(tmp.make(), 'layout.json')), null)
  })
})
