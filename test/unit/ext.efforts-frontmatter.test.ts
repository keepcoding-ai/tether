// The EFFORT.md codec (extensions/efforts/frontmatter.ts): round trips, what it reads beyond what it writes, unknown keys, the body.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { parseFrontmatter, readEffort, stringifyFrontmatter, writeEffort } from '../../extensions/efforts/frontmatter.ts'
import type { Effort } from '../../extensions/efforts/rules.ts'

const D = { id: 'e_fallbk', now: '2026-11-29T00:00:00.000Z' }
const base: Effort = {
  id: 'e_abc1234', title: 'Montar a bancada', status: 'doing', owner: 'a1b2c3d4', ownerName: 'claude · conferente',
  labels: ['l_aaaaaa', 'l_bbbbbb'], created: '2026-11-29T10:00:00.000Z', createdBy: 'user', createdByName: 'Guga',
  updated: '2026-11-29T11:00:00.000Z', updatedBy: 'a1b2c3d4', updatedByName: 'claude · conferente',
}
const roundTrip = (e: Effort, body = ''): { effort: Effort; body: string } => readEffort(writeEffort(e, body), D)

describe('round trip', () => {
  test('a minimal effort and a full one come back equal', () => {
    assert.deepEqual(roundTrip(base), { effort: base, body: '' })
    const full: Effort = {
      ...base, desk: 'desk_9', now: 'lendo: "o desenho"', next: 'rodar # os testes', link: 'https://x.test/i/1?a=b#c',
      channel: 'c_xyi75ch', request: 'primeira linha\nsegunda: com dois pontos\n\n  quarta recuada\n', requestFrom: 'c_xyi75ch#310',
    }
    assert.deepEqual(roundTrip(full, '# Corpo\n\ntexto\n'), { effort: full, body: '# Corpo\n\ntexto\n' })
  })

  test('multi-line text is a | block; awkward text falls back to a quoted string and still round-trips', () => {
    const e: Effort = { ...base, request: 'a\nb' }
    assert.match(writeEffort(e, ''), /request: \|-\n {2}a\n {2}b\n/)
    assert.match(writeEffort({ ...e, request: 'a\nb\n' }, ''), /request: \|\n/)
    for (const request of ['\nstarts blank', ' leading\nspace', 'a\r\nb', 'ends\n\n', 'tab\u0001ctl\nx', 'a\n  \nb', 'x\n   ']) {
      assert.equal(roundTrip({ ...e, request }).effort.request, request, JSON.stringify(request))
    }
  })

  test('quotes, backslashes, unicode and colons in plain fields survive', () => {
    const e: Effort = { ...base, title: 'Ele disse "oi" \\ e: saiu — ação ✓', now: "it's: #1 [x]", labels: ['a, b', 'c"d'] }
    assert.deepEqual(roundTrip(e).effort, e)
  })

  test('keys come in the fixed order and the empty ones are left out', () => {
    const text = writeEffort({ ...base, labels: [], desk: '' }, '')
    const keys = [...text.matchAll(/^([a-z_]+):/gm)].map((m) => m[1])
    assert.deepEqual(keys, ['id', 'title', 'status', 'owner', 'owner_name', 'created', 'created_by', 'created_by_name', 'updated', 'updated_by', 'updated_by_name'])
    assert.match(text, /^---\n/)
    assert.match(text, /labels|---\n$/)
    assert.ok(!text.includes('labels:'))
  })
})

describe('what it reads by hand', () => {
  const hand = [
    '---',
    '# a comment',
    'id: e_hand123',
    "title: 'It''s a title'",
    'status: Andando',
    'owner: a1b2c3d4  # who',
    'labels:',
    '  - l_one',
    '  - "l_two"',
    'now: 42',
    'next: >',
    '  folded',
    '  text',
    '',
    '  second paragraph',
    'request: |',
    '  keep',
    '   this',
    'link: ~',
    'created: 2026-11-29T10:00:00Z',
    'flag: true',
    'tags: [x, "y z", \'w\']',
    '---',
    'corpo',
  ].join('\n')

  test('plain, single-quoted, block lists, > and | blocks, comments, numbers and booleans as text', () => {
    const { effort, body } = readEffort(hand, D)
    assert.equal(effort.id, 'e_hand123')
    assert.equal(effort.title, "It's a title")
    assert.equal(effort.status, 'doing')
    assert.equal(effort.owner, 'a1b2c3d4')
    assert.deepEqual(effort.labels, ['l_one', 'l_two'])
    assert.equal(effort.now, '42')
    assert.equal(parseFrontmatter(hand).meta.next, 'folded text\nsecond paragraph\n')
    assert.equal(effort.next, 'folded text\nsecond paragraph')
    assert.equal(effort.request, 'keep\n this\n')
    assert.equal(effort.link, undefined)
    assert.equal(effort.created, '2026-11-29T10:00:00Z')
    assert.equal(effort.updated, '2026-11-29T10:00:00Z')
    assert.equal(body, 'corpo')
  })

  test('unknown keys are kept and written back', () => {
    const { effort } = readEffort(hand, D)
    assert.deepEqual(effort.extra, { flag: 'true', tags: ['x', 'y z', 'w'] })
    const again = readEffort(writeEffort(effort, 'corpo'), D)
    assert.deepEqual(again.effort, effort)
    assert.match(writeEffort(effort, ''), /flag: "true"\ntags: \["x", "y z", "w"\]\n---/)
  })

  test('a bad status falls back to queued; a missing id comes from the folder', () => {
    const r = readEffort('---\ntitle: x\nstatus: nonsense\n---\n', D)
    assert.equal(r.effort.status, 'queued')
    assert.equal(r.effort.id, 'e_fallbk')
    assert.equal(r.effort.created, D.now)
  })

  test('CRLF files read the same', () => {
    const r = readEffort('---\r\nid: e_crlf001\r\ntitle: "x"\r\nrequest: |\r\n  a\r\n  b\r\n---\r\nlinha\r\n', D)
    assert.equal(r.effort.title, 'x')
    assert.equal(r.effort.request, 'a\nb\n')
    assert.equal(r.body, 'linha\r\n')
  })
})

describe('the body', () => {
  test('is kept byte for byte, including a leading blank line, CRLF and a --- inside it', () => {
    for (const body of ['', '\n', '\ntext', 'a\r\nb\r\n', 'x\n---\ny: z\n---\n', 'no newline at end', '  indented\n\n\n']) {
      const r = roundTrip(base, body)
      assert.equal(r.body, body, JSON.stringify(body))
      assert.deepEqual(r.effort, base)
    }
  })

  test('without a front matter the whole file is the body', () => {
    for (const t of ['# Só um texto\n', '', '---\nsem fechar\n', 'x\n---\na: b\n---\n']) {
      const p = parseFrontmatter(t)
      assert.deepEqual(p, { meta: {}, body: t, has: false })
    }
    const r = readEffort('# Só um texto\n', D)
    assert.equal(r.body, '# Só um texto\n')
    assert.equal(r.effort.title, '')
  })

  test('an empty front matter is still one', () => {
    assert.deepEqual(parseFrontmatter('---\n---\ncorpo'), { meta: {}, body: 'corpo', has: true })
    assert.equal(stringifyFrontmatter({}, 'b'), '---\n---\nb')
  })
})
