// `search.replace-all` and `search.replace` with an input (an agent's): a search of its own, then the pad's replacement; without
// one, the pad's.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { IFileMatch, ITextQuery } from '../../app/shared/vscode-search.ts'
import { withInput } from '../../extensions/command-input.ts'
import type { SearchOnceResult } from '../../extensions/search/ipc.ts'
import { manifest } from '../../extensions/search/manifest.ts'
import { replaceAllAct, replaceInFolderAct, type ReplaceActDeps, type ReplaceQuery } from '../../extensions/search/renderer/replace-act.ts'
import type { ReplaceFile } from '../../extensions/search/renderer/replace-rules.ts'
import { validateInput } from '../../src/daemon/functions/validate.ts'
import { assertDeclared, failureOf, resultOf, windowOf } from './window-commands.ts'

const ID = 'search.replace-all'
/** `foo` at the start of the first line of a file. */
const hit = (path: string): IFileMatch => ({
  resource: path,
  results: [{ previewText: 'foo bar\n', rangeLocations: [{ source: { startLineNumber: 0, startColumn: 0, endLineNumber: 0, endColumn: 3 }, preview: { startLineNumber: 0, startColumn: 0, endLineNumber: 0, endColumn: 3 } }] }],
}) as unknown as IFileMatch

function setup(o: { reached?: string; choice?: string; answer?: SearchOnceResult; folders?: boolean } = {}) {
  const w = windowOf(manifest)
  const boxes: string[] = []
  const applied: ReplaceFile[] = []
  const asked: ReplaceQuery[] = []
  const folders: (string | undefined)[] = []
  const deps: ReplaceActDeps = {
    query: (q, folder) => {
      asked.push(q)
      folders.push(folder)
      return o.folders === false ? undefined : { type: 2, folderQueries: [{ folder: o.reached ?? 'C:\\r' }], contentPattern: { pattern: q.search, isRegExp: q.regex, isCaseSensitive: q.caseSensitive } } as unknown as ITextQuery
    },
    searchOnce: async () => o.answer ?? { ok: true, matches: [hit('C:\\r\\a.ts'), hit('C:\\r\\b.ts')], limitHit: false },
    apply: async files => { applied.push(...files); return files.map(f => (f.path.endsWith('b.ts') ? { path: f.path, status: 'changed' } : { path: f.path, status: 'replaced', count: f.edits.length })) },
    caseInsensitive: true,
  }
  const act = replaceAllAct({ dialogs: { ask: async (d: { situation: string }) => { boxes.push(d.situation); return { choice: o.choice ?? 'cancel' } } } } as never, deps)
  w.commands.registerCommand(ID, withInput(act, () => { boxes.push('pad') }))
  w.commands.registerCommand('search.replace', withInput(replaceInFolderAct(deps), () => { boxes.push('focused') }))
  return { ...w, boxes, applied, asked, folders }
}

test('search.replace-all: replaces and tells what changed and what was left whole; without an input, the pad\'s', async () => {
  const s = setup()
  assertDeclared(s.info(ID), undefined, 'house')
  const r = resultOf(await s.agent(ID, { search: 'foo', replace: 'baz', wholeWord: true, include: '*.ts', confirmed: true }))
  assert.deepEqual(r, { found: { occurrences: 2, files: 2, limitHit: false }, done: true, replaced: [{ path: 'C:\\r\\a.ts', count: 1 }], skipped: [{ path: 'C:\\r\\b.ts', why: 'changed' }] })
  assert.deepEqual(s.asked, [{ search: 'foo', regex: false, caseSensitive: false, wholeWord: true, include: '*.ts', exclude: '' }])
  assert.deepEqual(s.applied.flatMap(f => f.edits.map(e => [e.expected, e.text])), [['foo', 'baz'], ['foo', 'baz']])
  assert.deepEqual(s.boxes, [])
  s.person(ID)
  assert.deepEqual(s.boxes, ['pad'])
})

test('search.replace-all: without `confirmed` the person sees how many and is asked', async () => {
  const no = setup()
  assert.equal((resultOf(await no.agent(ID, { search: 'foo', replace: '' })) as { done: boolean }).done, false)
  assert.deepEqual([no.boxes.length, no.applied], [1, []])
  const yes = setup({ choice: 'replace' })
  assert.equal((resultOf(await yes.agent(ID, { search: 'foo', replace: '' })) as { done: boolean }).done, true)
  assert.equal(yes.applied.length, 2)
})

test('search.replace-all: nothing found asks and changes nothing; no project, or an engine that refuses, is thrown', async () => {
  const none = setup({ answer: { ok: true, matches: [], limitHit: false } })
  assert.deepEqual(resultOf(await none.agent(ID, { search: 'nope', replace: 'x' })), { found: { occurrences: 0, files: 0, limitHit: false }, done: true, replaced: [], skipped: [] })
  assert.deepEqual([none.boxes, none.applied], [[], []])
  failureOf(await setup({ folders: false }).agent(ID, { search: 'foo', replace: 'x', confirmed: true }))
  assert.match(failureOf(await setup({ answer: { ok: false, message: 'x', code: 'regexParseError' } }).agent(ID, { search: '(', replace: 'x', regex: true, confirmed: true })), /inválida/)
})

test('search.replace: in the folder named, confirmed; it tells the files and lines changed; without an input, the focused result', async () => {
  const twice = hit('C:\\r\\a.ts') as unknown as { results: { rangeLocations: unknown[] }[] }
  const at = (n: number) => ({ startLineNumber: 0, startColumn: n, endLineNumber: 0, endColumn: n + 3 })
  twice.results[0]!.rangeLocations = [{ source: at(0), preview: at(0) }, { source: at(4), preview: at(4) }]
  const s = setup({ answer: { ok: true, matches: [twice as unknown as IFileMatch, hit('C:\\r\\b.ts')], limitHit: true } })
  assertDeclared(s.info('search.replace'), undefined, 'person')
  assert.equal(s.info('search.replace').houseEffect, undefined, 'its input is text of files, which a houseEffect would log')
  const input = { folder: 'C:/r', search: 'foo', replace: 'baz', include: 'a.ts, *.md', confirm: true }
  assert.deepEqual(resultOf(await s.agent('search.replace', input)), { files: 1, lines: 1, limitHit: true, replaced: [{ path: 'C:\\r\\a.ts', count: 2 }], skipped: [{ path: 'C:\\r\\b.ts', why: 'changed' }] })
  assert.deepEqual([s.folders, s.asked[0]!.include, s.boxes], [['C:\\r'], 'a.ts, *.md', []])
  s.person('search.replace')
  assert.deepEqual(s.boxes, ['focused'])
})

test('search.replace: not confirmed, out of the folder or with no whole path, nothing is searched or changed', async () => {
  const s = setup()
  const { confirm: _confirm, ...bare } = { folder: 'C:/r', search: 'foo', replace: 'x', confirm: true }
  for (const input of [bare, { ...bare, confirm: false }]) assert.notDeepEqual(validateInput(s.info('search.replace').input, input), [])
  await assert.rejects(async () => s.registry.get('search.replace')!.run('agent', bare), /"confirm"/)
  failureOf(await s.agent('search.replace', { ...bare, folder: 'r', confirm: true }))
  assert.deepEqual([s.asked, s.applied], [[], []])
  for (const reached of ['C:\\other', 'C:\\rest', 'C:\\r\\..\\other']) {
    const out = setup({ reached })
    assert.match(failureOf(await out.agent('search.replace', { ...bare, include: 'x', confirm: true })), /leads out/)
    assert.deepEqual(out.applied, [])
  }
  assert.equal((resultOf(await setup({ reached: 'c:\\R\\src' }).agent('search.replace', { ...bare, confirm: true })) as { files: number }).files, 1)
  const none = setup({ answer: { ok: true, matches: [], limitHit: false } })
  assert.deepEqual(resultOf(await none.agent('search.replace', { ...bare, confirm: true })), { files: 0, lines: 0, limitHit: false, replaced: [], skipped: [] })
})

test('every command of the search is of the house, since it reads and writes the person\'s projects; replacing in any folder is of total reach', () => {
  for (const c of manifest.contributes!.commands!) assert.equal(c.scope, c.command === 'search.replace' ? 'person' : 'house', c.command)
})
