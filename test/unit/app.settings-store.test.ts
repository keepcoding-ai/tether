// SettingsStore (single writer, text preserved, refuses an invalid file), migrateUserFiles and the daemon's reader.
import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { migrateUserFiles, SettingsStore } from '../../app/main/settings-store.ts'
import { readUserSettings } from '../../src/core/user-settings-sync.ts'
import { Executor } from '../../src/exec/executor.ts'
import { tempDirs } from './tmp.helpers.ts'

const dirs = tempDirs('tether-settings-')
const ex = new Executor({ mode: 'inline' })
after(async () => { await ex.close(); dirs.cleanup() })

describe('SettingsStore', () => {
  test('assign edits only what differs and keeps comments; reports keys', async () => {
    const dir = dirs.make()
    const path = join(dir, 'settings.json')
    writeFileSync(path, '{\n  // mine\n  "ui": { "a": 1, "b": 2 },\n  "theme": "dark"\n}\n')
    const seen: string[][] = []
    const store = new SettingsStore({ executor: ex, path, onChange: keys => seen.push(keys) })
    assert.ok(store.assign([], { ui: { a: 1, b: 3 }, theme: 'dark' }).ok)
    await store.flush()
    const text = readFileSync(path, 'utf8')
    assert.match(text, /\/\/ mine/)
    assert.deepEqual(store.value, { ui: { a: 1, b: 3 }, theme: 'dark' })
    assert.deepEqual(seen, [['ui.b']])
  })
  test('creates the file when absent and refuses to write over an invalid one', async () => {
    const dir = dirs.make()
    const path = join(dir, 'sub', 'settings.json')
    const store = new SettingsStore({ executor: ex, path })
    assert.ok(store.set(['theme'], 'light').ok)
    await store.flush()
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { theme: 'light' })
    writeFileSync(path, '{ "theme": ')
    await store.reload()
    assert.ok(store.errors.length > 0)
    assert.equal(store.set(['theme'], 'dark').ok, false)
    assert.equal(readFileSync(path, 'utf8'), '{ "theme": ')
    assert.deepEqual(store.value, { theme: 'light' })
  })
  test('reload reports an outside edit as disk change, and not our own write', async () => {
    const dir = dirs.make()
    const path = join(dir, 'settings.json')
    const events: string[] = []
    const store = new SettingsStore({ executor: ex, path, onChange: (k, s) => events.push(`${s}:${k.join(',')}`) })
    store.set(['a'], 1)
    await store.flush()
    await store.reload()
    writeFileSync(path, '{ "a": 2 } // x')
    await store.reload()
    assert.deepEqual(events, ['self:a', 'disk:a'])
  })
  test('edits made while a write is pending are memory first; the file ends with the latest text and a reload in between reports nothing', async () => {
    const path = join(dirs.make(), 'settings.json')
    const events: string[] = []
    const store = new SettingsStore({ executor: ex, path, onChange: (k, s) => events.push(`${s}:${k.join(',')}`) })
    store.set(['a'], 1)
    store.set(['a'], 2)
    store.set(['b'], 3)
    assert.deepEqual(store.value, { a: 2, b: 3 }, 'memory is ahead of the file at once')
    await store.reload() // the file is behind the memory: must not revert it
    assert.deepEqual(store.value, { a: 2, b: 3 })
    await store.flush()
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { a: 2, b: 3 })
    await store.reload()
    assert.deepEqual(events, ['self:a', 'self:a', 'self:b'])
  })
})

describe('migrateUserFiles', () => {
  test('copies, renames the old to .migrated, never overwrites, is idempotent', async () => {
    const oldDir = dirs.make()
    const newDir = join(dirs.make(), 'user')
    writeFileSync(join(oldDir, 'settings.json'), '{ "a": 1 }')
    writeFileSync(join(oldDir, 'keybindings.json'), '[]')
    assert.deepEqual(migrateUserFiles(oldDir, newDir, ['settings.json', 'keybindings.json']), ['settings.json', 'keybindings.json'])
    assert.equal(readFileSync(join(newDir, 'settings.json'), 'utf8'), '{ "a": 1 }')
    assert.ok(existsSync(join(oldDir, 'settings.json.migrated')) && !existsSync(join(oldDir, 'settings.json')))
    assert.deepEqual(migrateUserFiles(oldDir, newDir, ['settings.json']), [])
    writeFileSync(join(oldDir, 'settings.json'), '{ "a": 2 }')
    assert.deepEqual(migrateUserFiles(oldDir, newDir, ['settings.json']), [])
    assert.equal(readFileSync(join(newDir, 'settings.json'), 'utf8'), '{ "a": 1 }')
  })
  test('same folder: nothing to do', async () => {
    const d = dirs.make()
    writeFileSync(join(d, 'settings.json'), '{}')
    assert.deepEqual(migrateUserFiles(d, d, ['settings.json']), [])
  })
})

describe('readUserSettings (daemon side)', () => {
  test('reads the user folder as JSONC, falls back to the old home copy', async () => {
    const home = dirs.make()
    const user = dirs.make()
    writeFileSync(join(home, 'settings.json'), '{ "old": true }')
    assert.deepEqual(readUserSettings(home, { TETHER_HOME: home, TETHER_USER_DIR: user }), { old: true })
    writeFileSync(join(user, 'settings.json'), '{\n // c\n "new": true,\n}')
    assert.deepEqual(readUserSettings(home, { TETHER_HOME: home, TETHER_USER_DIR: user }), { new: true })
  })
})

describe('SettingsStore: flat keys like VS Code', () => {
  test('a write of a nested key converts it to a dotted one; keyOf keeps whole-object settings as one key', async () => {
    const dir = dirs.make()
    const path = join(dir, 'settings.json')
    writeFileSync(path, '{\n  // mine\n  "ui": { "deskLine": true, "tabBorder": true },\n  "terminal": { "fontSize": 12 }\n}\n')
    const store = new SettingsStore({ executor: ex, path, keyOf: p => (p[0] === 'terminal' ? 1 : p.length) })
    assert.ok(store.assign(['ui'], { deskLine: false, tabBorder: true }).ok)
    assert.ok(store.assign(['terminal'], { fontSize: 14 }).ok)
    assert.ok(store.set(['theme'], 'dark').ok)
    await store.flush()
    const text = readFileSync(path, 'utf8')
    assert.match(text, /\/\/ mine/)
    assert.match(text, /"ui\.deskLine": false/)
    assert.match(text, /"ui": \{\s*"tabBorder": true\s*\}/)
    assert.match(text, /"terminal": \{\s*"fontSize": 14\s*\}/)
    assert.deepEqual(store.value, { ui: { deskLine: false, tabBorder: true }, terminal: { fontSize: 14 }, theme: 'dark' })
    assert.ok(store.set(['ui', 'tabBorder'], undefined).ok)
    await store.flush()
    assert.doesNotMatch(readFileSync(path, 'utf8'), /"ui":/)
  })
  test('the daemon reader honours both forms, dotted winning', async () => {
    const dir = dirs.make()
    writeFileSync(join(dir, 'settings.json'), '{ "extensions.disabled": ["a"], "ui": { "deskLine": true }, "ui.deskLine": false }')
    assert.deepEqual(readUserSettings(dir), { extensions: { disabled: ['a'] }, ui: { deskLine: false } })
  })
})

describe('SettingsStore: a locked file', () => {
  /** An executor whose `writeTextAtomic` fails while `locked.n > 0` (each failed call uses one); counts the calls. */
  function lockedExecutor(n: number) {
    const state = { n, calls: 0 }
    const fake = {
      run: async (name: string, args: unknown[]) => {
        if (name === 'writeTextAtomic') {
          state.calls++
          if (state.n > 0) { state.n--; throw new Error('EBUSY: resource busy or locked') }
        }
        return (ex as unknown as { run(n: string, a: unknown[]): Promise<unknown> }).run(name, args)
      },
    } as unknown as Executor
    return { state, fake }
  }
  const setup = (locks: number, onWriteFailed?: (m: string) => void) => {
    const dir = dirs.make()
    const path = join(dir, 'settings.json')
    writeFileSync(path, '{ "theme": "dark" }')
    const { state, fake } = lockedExecutor(locks)
    const store = new SettingsStore({ executor: fake, path, onWriteFailed, retryDelaysMs: [1, 1, 1] })
    return { path, state, store }
  }

  test('the choice survives a reload with the old file, and retries land once the lock lifts', async () => {
    const failed: string[] = []
    const { path, state, store } = setup(2, m => failed.push(m))
    assert.ok(store.set(['theme'], 'light').ok)
    await store.reload() // old file on disk: must not replace the choice
    assert.equal(store.value.theme, 'light')
    await store.flush()
    assert.equal(state.calls, 3)
    assert.deepEqual(failed, [])
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { theme: 'light' })
  })
  test('a final failure warns once, keeps the choice in memory against reload, and a later edit writes again', async () => {
    const failed: string[] = []
    const { path, state, store } = setup(4, m => failed.push(m))
    assert.ok(store.set(['theme'], 'light').ok)
    await store.flush()
    assert.equal(state.calls, 4)
    assert.equal(failed.length, 1)
    assert.equal(readFileSync(path, 'utf8'), '{ "theme": "dark" }')
    await store.reload()
    assert.equal(store.value.theme, 'light')
    assert.match(store.fileText, /light/)
    // the file edited from outside meanwhile: the person's choice in memory still wins
    writeFileSync(path, '{ "theme": "blue" }')
    assert.ok(store.set(['other'], 1).ok)
    await store.flush()
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { theme: 'light', other: 1 })
    assert.equal(failed.length, 1)
    await store.reload()
    assert.equal(store.value.theme, 'light')
  })
})
