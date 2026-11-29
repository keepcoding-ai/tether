// The pure rules of an effort's code (extensions/efforts/code-rules.ts) and how they are spelled in EFFORT.md.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { codeLabel, decodeCode, encodeCode, isBranchName, normalizeCodeRef, parsePlaceText, placeText, safeRel, type CodeRef } from '../../extensions/efforts/code-rules.ts'
import { readEffort, writeEffort } from '../../extensions/efforts/frontmatter.ts'
import type { Effort } from '../../extensions/efforts/rules.ts'

const effort = (code?: CodeRef[]): Effort => ({
  id: 'e_abc', title: 'Um', status: 'doing', owner: 'a1', ownerName: 'Ana', labels: [],
  created: '2026-01-01T00:00:00.000Z', createdBy: 'user', createdByName: 'Guga', updated: '2026-01-01T00:00:00.000Z', updatedBy: 'user', updatedByName: 'Guga',
  ...(code ? { code } : {}),
})

describe('efforts code rules', () => {
  test('branch names: what git takes, and nothing that could pass for an option', () => {
    for (const ok of ['develop', 'agent/computer-use', 'feat/x.y', 'a@b']) assert.equal(isBranchName(ok), true, ok)
    for (const bad of ['', '-x', '--upload-pack=x', 'a b', 'a..b', 'a@{1}', 'a:b', 'a~1', 'a^', 'a?', 'a*', 'a[', 'a\\b', '/a', 'a/', 'a//b', 'a.', 'a.lock', 'a\nb']) assert.equal(isBranchName(bad), false, JSON.stringify(bad))
  })

  test('a rel stays inside its place', () => {
    assert.equal(safeRel(''), '')
    assert.equal(safeRel('a\\b/c'), 'a/b/c')
    assert.equal(safeRel('./a/./b'), 'a/b')
    for (const bad of ['../x', 'a/../b', '/abs', '\\abs', 'C:\\x', 'c:x', 5]) assert.equal(safeRel(bad), undefined, String(bad))
  })

  test('a reference is read leniently and never keeps an absolute path', () => {
    const ok = normalizeCodeRef({ repo: { place: 'tether', rel: 'sub\\dir' }, branch: 'agent/x', delivery: 'develop', pr: ' https://x/pr/1 ', junk: 1 })
    assert.deepEqual(ok, { repo: { place: 'tether', rel: 'sub/dir' }, branch: 'agent/x', delivery: 'develop', pr: 'https://x/pr/1' })
    assert.deepEqual(normalizeCodeRef({ repo: { place: 'tether' }, branch: 'x', delivery: '-bad' }), { repo: { place: 'tether', rel: '' }, branch: 'x' })
    for (const bad of [null, 'x', {}, { repo: { place: '', rel: '' }, branch: 'x' }, { repo: { place: 'p', rel: '/abs' }, branch: 'x' }, { repo: { place: 'p', rel: '../up' }, branch: 'x' }, { repo: { place: 'p', rel: '' }, branch: '-x' }]) {
      assert.equal(normalizeCodeRef(bad), undefined, JSON.stringify(bad))
    }
  })

  test('place texts', () => {
    assert.deepEqual(parsePlaceText('tether'), { place: 'tether', rel: '' })
    assert.deepEqual(parsePlaceText('home:code/x'), { place: 'home', rel: 'code/x' })
    assert.equal(parsePlaceText('Tether'), undefined)
    assert.equal(parsePlaceText('a:../b'), undefined)
    assert.equal(placeText({ place: 'tether', rel: '' }), 'tether')
    assert.equal(placeText({ place: 'home', rel: 'code/x' }), 'home:code/x')
    assert.equal(codeLabel({ repo: { place: 'tether', rel: '' }, branch: 'agent/x' }), 'tether · agent/x → padrão')
  })

  test('EFFORT.md carries the code as a list and gives it back; a line nobody can read is dropped', () => {
    const code: CodeRef[] = [
      { repo: { place: 'tether', rel: '' }, branch: 'agent/computer-use', delivery: 'develop' },
      { repo: { place: 'home', rel: 'code/x "y"' }, branch: 'agent/z', pr: 'https://x/pr/2' },
    ]
    const text = writeEffort(effort(code), 'corpo\n')
    assert.match(text, /^code: \[/m)
    const back = readEffort(text, { id: 'e_abc', now: 'n' })
    assert.deepEqual(back.effort.code, code)
    assert.equal(back.effort.extra, undefined, 'code is a known key, not an extra one')
    assert.equal(back.body, 'corpo\n')
    assert.equal(readEffort(writeEffort(effort(), ''), { id: 'e_abc', now: 'n' }).effort.code, undefined, 'no code: no key, no field')
    assert.doesNotMatch(writeEffort(effort(), ''), /code:/)
    assert.deepEqual(decodeCode(['not json', '{"repo":1}', ...encodeCode(code)]), code)
    assert.deepEqual(decodeCode(undefined), [])
  })
})
