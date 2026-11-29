// Paths written in a speech (extensions/channels/renderer/speech-paths.ts): what is a candidate, what is not, the suffix, the cache.
import assert from 'node:assert/strict'
import test from 'node:test'
import { detectUrlLinks } from '../../app/shared/links.ts'
import { markdownTree } from '../../extensions/channels/renderer/speech-markdown.ts'
import { cachedPathResolver, isAbsoluteCandidate, pathCandidates, pathTarget } from '../../extensions/channels/renderer/speech-paths.ts'

const found = (text: string, os: 'windows' | 'posix' = 'windows'): string[] => pathCandidates(text, os).map(c => c.text)

test('absolute windows paths, both slashes, are candidates', () => {
  assert.deepEqual(found('veja C:\\atrium\\.tmp\\x aqui'), ['C:\\atrium\\.tmp\\x'])
  assert.deepEqual(found('veja C:/atrium/mind/HOME.md aqui'), ['C:/atrium/mind/HOME.md'])
})

test('absolute posix, home and file:// are candidates', () => {
  assert.deepEqual(found('abra /home/guga/x.ts agora', 'posix'), ['/home/guga/x.ts'])
  assert.deepEqual(found('abra ~/notas/a.md agora', 'posix'), ['~/notas/a.md'])
  assert.deepEqual(found('abra file:///C:/x/y.txt agora'), ['file:///C:/x/y.txt'])
})

test('relative paths are never candidates', () => {
  assert.deepEqual(found('veja ./src/a.ts e ../b.ts e src/c/d.ts'), [])
  assert.equal(isAbsoluteCandidate('./x'), false)
  assert.equal(isAbsoluteCandidate('x/y'), false)
})

test('a network share is refused', () => {
  assert.equal(isAbsoluteCandidate('\\\\host\\share\\x'), false)
  assert.equal(isAbsoluteCandidate('//host/share/x'), false)
  assert.deepEqual(found('veja \\\\host\\share\\x agora'), [])
})

test('line and column suffixes stay in the candidate and give the position', () => {
  for (const t of ['C:\\a\\b.ts:12', 'C:\\a\\b.ts:12:5', 'C:\\a\\b.ts(12,5)', 'C:\\a\\b.ts#L12']) {
    assert.deepEqual(found(`em ${t} ok`), [t], t)
  }
  assert.deepEqual(pathTarget('C:\\a\\b.ts:12:5', { path: 'C:\\a\\b.ts', isDirectory: false }), { kind: 'file', path: 'C:\\a\\b.ts', isDirectory: false, position: { line: 12, column: 5 } })
  assert.deepEqual(pathTarget('C:\\a\\b.ts#L12', { path: 'C:\\a\\b.ts', isDirectory: false }), { kind: 'file', path: 'C:\\a\\b.ts', isDirectory: false, position: { line: 12 } })
  assert.deepEqual(pathTarget('C:\\a', { path: 'C:\\a', isDirectory: true }), { kind: 'file', path: 'C:\\a', isDirectory: true })
})

test('a URL wins over a path read inside it', () => {
  const text = 'veja https://x.com/a/b.ts e C:\\y\\z'
  const urls = detectUrlLinks(text)
  assert.deepEqual(pathCandidates(text, 'windows', urls).map(c => c.text), ['C:\\y\\z'])
  assert.deepEqual(pathCandidates('https://x.com/a/b.ts', 'windows', detectUrlLinks('https://x.com/a/b.ts')), [])
})

test('code text keeps the path literal in the tree (only the DOM hook links it)', () => {
  const tree = JSON.stringify(markdownTree('`C:\\atrium\\.tmp\\x` e\n\n```\nC:\\a\\b.ts:3\n```'))
  assert.match(tree, /"code":true/)
  assert.doesNotMatch(tree, /"t":"link"/)
})

test('the resolver cache asks once per path while fresh, and shares a request in flight', async () => {
  let asked = 0
  let clock = 0
  const resolve = cachedPathResolver(async c => { asked++; return c === 'C:\\a' ? { path: 'C:\\a', isDirectory: true } : null }, () => clock)
  const [x, y] = await Promise.all([resolve('C:\\a'), resolve('C:\\a')])
  assert.deepEqual(x, y)
  assert.equal(asked, 1)
  await resolve('C:\\a')
  assert.equal(asked, 1)
  assert.equal(await resolve('C:\\nao'), null)
  clock = 3000 // a missing one is asked again after 2 s, a found one is not
  await resolve('C:\\nao'); await resolve('C:\\a')
  assert.equal(asked, 3)
})

test('a failing resolver is "does not exist", never a throw', async () => {
  const resolve = cachedPathResolver(async () => { throw new Error('ipc') })
  assert.equal(await resolve('C:\\x'), null)
})
