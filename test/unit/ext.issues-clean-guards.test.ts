// What the cleaning of an issue never removes (extensions/issues/clean/guards.ts): the pure decision, with Windows paths on any
// system. The real places of a person are only ever named here, never given to the removal.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addressRefusal, guardRefusal, keyOf, within, type Places, type Seen } from '../../extensions/issues/clean/guards.ts'

const PLACES: Places = {
  home: ['C:\\Users\\ana'], tetherHome: ['C:\\Users\\ana\\AppData\\Local\\tether'], protected: ['C:\\work\\shop', 'D:\\'],
  system: ['C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)'], systemRoots: ['C:\\ProgramData'],
  others: [{ path: 'C:\\tmp\\shared\\bia', whose: '#12' }],
}
const refused = (path: string, more: Partial<Seen> = {}): string | undefined => guardRefusal({ given: path, real: path, born: 1000, ...more }, PLACES, true)?.code
const all = (code: string | undefined, ...paths: string[]): void => { for (const p of paths) assert.equal(refused(p), code, p) }

test('an address that is not an exact local path', () => {
  const is = (code: string | undefined, ...paths: string[]): void => { for (const p of paths) assert.equal(addressRefusal(p, true)?.code, code, p) }
  is('relative', 'a', '.\\a', '..\\a', 'C:a', '\\a', 'C:\\a\\..\\b', 'C:/a/./b')
  is('network', '\\\\server\\share\\x', '//server/share')
  is('device', '\\\\.\\C:\\x', '\\\\?\\Volume{0}\\x', '\\\\?\\UNC\\server\\x', '\\??\\C:\\x')
  is('drive-root', 'C:\\', 'C:/', '\\\\?\\C:\\')
  is('bad-name', '', ' ', 'C:\\a.txt:stream', 'C:\\a*', 'C:\\a\0b')
  is(undefined, 'C:\\a', 'c:/a/b', '\\\\?\\C:\\a', 'C:\\a\\name.')
  assert.equal(addressRefusal('/', false)?.code, 'drive-root')
  assert.equal(addressRefusal('a', false)?.code, 'relative')
})

test('the home, what is above it and its known folders; what is inside them may go', () => {
  all('home', 'C:\\Users\\ana', 'c:/users/ANA/', 'C:\\Users', '\\\\?\\C:\\Users\\ana')
  all('home-folder', ...['Documents', 'Desktop', 'Downloads', 'AppData', 'AppData\\Local', 'AppData\\Roaming', 'appdata\\local\\TEMP', 'OneDrive', 'OneDrive - Casa', 'OneDrive\\Documentos', '.ssh', '.claude'].map((c) => `C:\\Users\\ana\\${c}`))
  all(undefined, 'C:\\Users\\ana\\Documents\\test', 'C:\\Users\\ana\\AppData\\Local\\Temp\\x', 'C:\\Users\\ana\\OneDrive\\x', 'C:\\Users\\ana\\x', 'C:\\Users\\anabela\\Documents')
})

test('the system, the tether and the projects', () => {
  all('system', 'C:\\Windows', 'C:\\Windows\\Temp\\x', 'C:\\Program Files\\x', 'C:\\Program Files (x86)', 'C:\\ProgramData')
  all(undefined, 'C:\\WindowsOld', 'C:\\ProgramData\\x')
  all('tether-home', 'C:\\Users\\ana\\AppData\\Local\\tether', 'C:\\Users\\ana\\AppData\\Local\\Tether\\issues')
  all('protected', 'C:\\work', 'C:\\work\\SHOP')
  all(undefined, 'C:\\work\\shop\\.tmp\\x', 'C:\\work\\shop2', 'D:\\x')
  all('git-internals', 'C:\\work\\shop\\.git', 'C:\\work\\shop\\.git\\hooks', 'C:\\x\\.GIT\\objects')
})

test('the real path decides, and a link on the way refuses', () => {
  assert.equal(refused('C:\\x\\a', { real: 'C:\\Windows\\a' }), 'system')
  assert.equal(refused('C:\\PROGRA~1\\a', { real: 'C:\\Program Files\\a' }), 'system')
  assert.equal(refused('Z:\\a', { real: '\\\\server\\share\\a' }), 'network')
  const r = guardRefusal({ given: 'C:\\x\\j\\a', real: 'C:\\y\\a', throughLink: 'C:\\x\\j', born: 1 }, PLACES, true)
  assert.deepEqual(r, { code: 'through-link', facts: { path: 'C:\\x\\j\\a', link: 'C:\\x\\j' } })
})

test("other owners' things: the same, inside and around", () => {
  all('others', 'C:\\tmp\\shared\\bia', 'C:\\tmp\\shared\\BIA\\sub', 'C:\\tmp\\shared', 'C:\\tmp')
  all(undefined, 'C:\\tmp\\shared\\ana', 'C:\\tmp\\shared\\bia2')
  assert.deepEqual(guardRefusal({ given: 'C:\\tmp', real: 'C:\\tmp', born: 1 }, PLACES, true)?.facts, { path: 'C:\\tmp', others: [{ path: 'C:\\tmp\\shared\\bia', whose: '#12' }], count: 1 })
})

test('age: born before the issue is not its own', () => {
  const p = 'C:\\tmp2'
  assert.deepEqual(guardRefusal({ given: p, real: p, born: 999.7, notBefore: 1000 }, PLACES, true), { code: 'older', facts: { path: p, born: 999, notBefore: 1000 } })
  assert.equal(refused(p, { born: 1000, notBefore: 1000 }), undefined)
  assert.equal(refused(p, { born: 0, notBefore: 1000 }), 'age-unknown')
  assert.equal(refused(p, { born: NaN, notBefore: 1000 }), 'age-unknown')
  assert.equal(refused(p, { born: 5, notBefore: NaN }), 'older', 'a date that is no number never lets it pass')
  assert.equal(refused(p, { born: 0 }), undefined, 'nobody asked')
})

test('keys: one spelling per place, and case only matters outside Windows', () => {
  assert.equal(keyOf('\\\\?\\C:\\A\\b\\', true), 'c:\\a\\b')
  assert.equal(keyOf('/A/b/', false), '/A/b')
  assert.equal(keyOf('/', false), '/')
  assert.ok(within('c:\\a', keyOf('C:\\', true), true) && within('/a', '/', false) && !within('c:\\ab', 'c:\\a', true))
})
