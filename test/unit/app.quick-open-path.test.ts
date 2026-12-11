// Quick Open: a pasted path (text with a slash) is also tried as a path, so an ignored or out-of-root file is found.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pastedPathText, resolvePastedFile } from '../../app/main/file-index-path.ts'

function setup(): { base: string; root: string; ignored: string; outside: string; done: () => void } {
  const base = mkdtempSync(join(tmpdir(), 'qo-path-'))
  const root = join(base, 'proj')
  mkdirSync(join(root, '.tmp'), { recursive: true })
  mkdirSync(join(root, 'sub'), { recursive: true })
  writeFileSync(join(root, '.gitignore'), '.tmp/\n')
  const ignored = join(root, '.tmp', 'teste.txt')
  writeFileSync(ignored, 'x')
  writeFileSync(join(root, 'sub', 'main.ts'), 'x')
  const outside = join(base, 'fora.md')
  writeFileSync(outside, 'x')
  return { base, root, ignored, outside, done: () => rmSync(base, { recursive: true, force: true }) }
}

test('pasted path: absolute ignored file is found, flagged as outside the sweep', async () => {
  const t = setup()
  try {
    const item = await resolvePastedFile(t.root, t.ignored)
    assert.equal(item?.path, t.ignored)
    assert.equal(item?.label, 'teste.txt')
    assert.equal(item?.unlisted, true)
  } finally { t.done() }
})

test('pasted path: relative with backslash and with slash', async () => {
  const t = setup()
  try {
    assert.equal((await resolvePastedFile(t.root, '.tmp\\teste.txt'))?.path, t.ignored)
    assert.equal((await resolvePastedFile(t.root, '.tmp/teste.txt'))?.path, t.ignored)
  } finally { t.done() }
})

test('pasted path: .. may leave the folder when the file exists', async () => {
  const t = setup()
  try {
    assert.equal((await resolvePastedFile(join(t.root, 'sub'), '..\\..\\fora.md'))?.path, t.outside)
    assert.equal(await resolvePastedFile(join(t.root, 'sub'), '../../naoexiste.md'), undefined)
  } finally { t.done() }
})

test('pasted path: quotes are removed and the :42 suffix is not the path (the box strips it first)', async () => {
  const t = setup()
  try {
    assert.equal((await resolvePastedFile(t.root, `"${t.ignored}"`))?.path, t.ignored)
    assert.equal(pastedPathText(`'sub/main.ts'`), 'sub/main.ts')
    const { parseLineSuffix } = await import('../../app/shared/quick-open.ts')
    const { query, position } = parseLineSuffix('sub/main.ts:42')
    assert.deepEqual(position, { line: 42 })
    assert.equal((await resolvePastedFile(t.root, query))?.path, join(t.root, 'sub', 'main.ts'))
  } finally { t.done() }
})

test('pasted path: no slash is only the name search; folder and missing are not rows', async () => {
  const t = setup()
  try {
    assert.equal(pastedPathText('teste.txt'), null)
    assert.equal(await resolvePastedFile(t.root, 'teste.txt'), undefined)
    assert.equal(await resolvePastedFile(t.root, 'sub'), undefined)
    assert.equal(await resolvePastedFile(t.root, 'sub/'), undefined)
    assert.equal(await resolvePastedFile(t.root, '.tmp/nao-existe.txt'), undefined)
  } finally { t.done() }
})
