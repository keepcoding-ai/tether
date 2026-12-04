// Fenced code coloured by an asynchronous tokenizer (app/renderer/md-editor/code-tokens.ts): fence language aliases,
// spans checked against the code, ranges per block, and the cache that waits, drops stale answers and keeps old lines.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorState } from '@codemirror/state'
import { ensureSyntaxTree } from '@codemirror/language'
import { AsyncCodeCache, codeRanges, fenceLanguage, lineTokensFromSpans, type CodeLineTokens, type CodeTokens } from '../../app/renderer/md-editor/code-tokens.ts'
import { buildInline, codeTokensFacet, ColorCache, modeExtension } from '../../app/renderer/md-editor/decorate.ts'
import { mdLanguageSupport } from '../../app/renderer/md-editor/syntax.ts'
import { revealField } from '../../app/renderer/md-editor/reveal.ts'

test('fenceLanguage: the usual fence names map to the canonical language', () => {
  const cases: Record<string, string> = {
    ts: 'typescript', TSX: 'typescript', js: 'javascript', mjs: 'javascript', py: 'python', python: 'python',
    sh: 'shell', bash: 'shell', zsh: 'shell', ps1: 'powershell', pwsh: 'powershell', bat: 'bat', cmd: 'bat',
    yml: 'yaml', yaml: 'yaml', jsonc: 'json', json: 'json', htm: 'html', md: 'markdown', '.py': 'python', ' Rust ': 'rust',
  }
  for (const [given, want] of Object.entries(cases)) assert.equal(fenceLanguage(given), want, given)
})

test('lineTokensFromSpans: offsets per line, default foreground left out, a line spelled differently gets nothing', () => {
  const code = 'x = 1\n\ty\nok'
  const lines = lineTokensFromSpans([
    [{ text: 'x', cls: 'mtk1' }, { text: ' = ', cls: 'mtk9' }, { text: '1', cls: 'mtk6' }],
    [{ text: '  y', cls: 'mtk5' }],
    [{ text: 'ok', cls: 'mtk7 mtki' }],
  ], code)
  assert.deepEqual(lines, [
    [{ from: 1, to: 4, cls: 'mtk9' }, { from: 4, to: 5, cls: 'mtk6' }],
    [],
    [{ from: 0, to: 2, cls: 'mtk7 mtki' }],
  ])
})

test('codeRanges: line tokens become ranges of the whole code, clipped to their line', () => {
  const code = 'ab\ncde\nf'
  const lines: CodeLineTokens = [[{ from: 0, to: 2, cls: 'a' }], [{ from: 1, to: 9, cls: 'b' }], [{ from: 0, to: 1, cls: 'c' }]]
  assert.deepEqual(codeRanges(lines, code), [{ from: 0, to: 2, cls: 'a' }, { from: 4, to: 6, cls: 'b' }, { from: 7, to: 8, cls: 'c' }])
})

/** A provider whose answers the test releases by hand. */
function controlled() {
  const calls: { lang: string; code: string; resolve: (v: CodeLineTokens | null) => void }[] = []
  const provider: CodeTokens = (lang, code) => (lang === 'none' ? null : new Promise(resolve => calls.push({ lang, code, resolve })))
  return { calls, provider }
}
const whole = (code: string, cls = 'k'): CodeLineTokens => code.split('\n').map(l => (l ? [{ from: 0, to: l.length, cls }] : []))
const flush = () => new Promise(r => setTimeout(r, 0))

test('AsyncCodeCache: waits, then answers from the cache without asking again', async () => {
  let ready = 0
  const { calls, provider } = controlled()
  const cache = new AsyncCodeCache(() => ready++)
  cache.begin()
  assert.equal(cache.get(provider, 'python', 'a\nb'), null)
  assert.equal(cache.get(provider, 'python', 'a\nb'), null)
  assert.equal(calls.length, 1, 'one request per text')
  calls[0]!.resolve(whole('a\nb'))
  await flush()
  assert.equal(ready, 1)
  cache.begin()
  assert.deepEqual(cache.get(provider, 'python', 'a\nb'), [{ from: 0, to: 1, cls: 'k' }, { from: 2, to: 3, cls: 'k' }])
  assert.equal(calls.length, 1)
})

test('AsyncCodeCache: a language the provider refuses is null at once and never asked again', () => {
  const { calls, provider } = controlled()
  const cache = new AsyncCodeCache(() => {})
  cache.begin()
  assert.equal(cache.get(provider, 'none', 'x'), null)
  assert.equal(cache.get(provider, 'none', 'x'), null)
  assert.equal(calls.length, 0)
})

test('AsyncCodeCache: an answer for a text no longer on screen is dropped', async () => {
  let ready = 0
  const { calls, provider } = controlled()
  const cache = new AsyncCodeCache(() => ready++)
  cache.begin()
  cache.get(provider, 'python', 'old')
  cache.begin()
  cache.get(provider, 'python', 'new')
  calls[0]!.resolve(whole('old'))
  await flush()
  assert.equal(ready, 0, 'stale answer triggers nothing')
  cache.begin()
  assert.equal(cache.get(provider, 'python', 'old'), null, 'stale answer not stored')
  assert.equal(calls.length, 3, 'asked again when it shows up again')
})

test('AsyncCodeCache: while an edited block waits, its unchanged lines keep their colours', async () => {
  const { calls, provider } = controlled()
  const cache = new AsyncCodeCache(() => {})
  cache.begin()
  cache.get(provider, 'python', 'one\ntwo')
  calls[0]!.resolve(whole('one\ntwo'))
  await flush()
  cache.begin()
  assert.deepEqual(cache.get(provider, 'python', 'one\ntwoX\nnew'), [{ from: 0, to: 3, cls: 'k' }])
})

test('AsyncCodeCache: clear drops results and answers still on the way', async () => {
  let ready = 0
  const { calls, provider } = controlled()
  const cache = new AsyncCodeCache(() => ready++)
  cache.begin()
  cache.get(provider, 'python', 'x')
  cache.clear()
  calls[0]!.resolve(whole('x'))
  await flush()
  assert.equal(ready, 0)
  assert.equal(cache.get(provider, 'python', 'x'), null)
  assert.equal(calls.length, 2)
})

test('buildInline: the asynchronous colourer wins over the built-in one once it answered, in document offsets', async () => {
  const doc = 'text\n\n```py\nx = 1\n```\n\n```ts\nconst a = 1\n```\n'
  const { calls, provider } = controlled()
  const state = EditorState.create({ doc, extensions: [mdLanguageSupport(), revealField, modeExtension('formatted'), codeTokensFacet.of(provider)] })
  ensureSyntaxTree(state, state.doc.length, 5000)
  const cache = new AsyncCodeCache(() => {})
  const classes = (built: ReturnType<typeof buildInline>): [number, number, string][] => {
    const out: [number, number, string][] = []
    built.deco.between(0, state.doc.length, (a, b, d) => { const c = d.spec.class as string | undefined; if (c && /mtk|md-tok/.test(c)) out.push([a, b, c]) })
    return out
  }
  cache.begin()
  const before = classes(buildInline(state, 0, state.doc.length, new ColorCache(), cache))
  assert.ok(before.some(([, , c]) => c === 'md-tok-keyword'), 'built-in colouring of ts while waiting')
  assert.ok(!before.some(([, , c]) => c.startsWith('mtk')))
  assert.deepEqual(calls.map(c => c.lang), ['python', 'typescript'])
  for (const c of calls) c.resolve(whole(c.code, 'mtk5'))
  await flush()
  cache.begin()
  const after = classes(buildInline(state, 0, state.doc.length, new ColorCache(), cache))
  const py = doc.indexOf('x = 1'), ts = doc.indexOf('const a')
  assert.deepEqual(after, [[py, py + 5, 'mtk5'], [ts, ts + 11, 'mtk5']])
})
