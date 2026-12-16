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

// ---------- a pasted path in any known project ----------

import { existsSync, readFileSync } from 'node:fs'
import { resolvePastedFiles } from '../../app/main/file-index-path.ts'

const REL = 'workspace/atrium-tenants/tenants/llmproxy/atrium/README.md'

function projectsRig(): { base: string; notes: string; atrium: string; other: string; done: () => void } {
  const base = mkdtempSync(join(tmpdir(), 'qo-proj-'))
  const notes = join(base, 'notes')
  const atrium = join(base, 'atrium')
  const other = join(base, 'other')
  mkdirSync(notes, { recursive: true })
  for (const p of [atrium, other]) {
    mkdirSync(join(p, 'workspace', 'atrium-tenants', 'tenants', 'llmproxy', 'atrium'), { recursive: true })
    writeFileSync(join(p, REL), 'x')
  }
  return { base, notes, atrium, other, done: () => rmSync(base, { recursive: true, force: true }) }
}

test('pasted path: a loose note root finds the nested file in another project (the reported case)', async () => {
  const t = projectsRig()
  try {
    assert.equal(await resolvePastedFile(t.notes, REL), undefined)
    const rows = await resolvePastedFiles(t.notes, [{ path: t.atrium, name: 'atrium' }], REL)
    assert.equal(rows.length, 1)
    assert.equal(rows[0]!.path, join(t.atrium, REL))
    assert.deepEqual(rows[0]!.project, { path: t.atrium, name: 'atrium' })
    assert.equal(rows[0]!.unlisted, undefined)
    assert.equal(rows[0]!.description, 'workspace/atrium-tenants/tenants/llmproxy/atrium')
  } finally { t.done() }
})

test('pasted path: backslashes work across projects', async () => {
  const t = projectsRig()
  try {
    const rows = await resolvePastedFiles(t.notes, [{ path: t.atrium, name: 'atrium' }], REL.replace(/\//g, '\\'))
    assert.deepEqual(rows.map(r => r.path), [join(t.atrium, REL)])
  } finally { t.done() }
})

test('pasted path: the same path in two projects gives both rows; the root first, unlisted', async () => {
  const t = projectsRig()
  try {
    writeFileSync(join(t.notes, 'a.md'), 'x'); mkdirSync(join(t.notes, 'sub')); writeFileSync(join(t.notes, 'sub', 'a.md'), 'x')
    const both = await resolvePastedFiles(t.notes, [{ path: t.atrium, name: 'atrium' }, { path: t.other, name: 'other' }], REL)
    assert.deepEqual(both.map(r => [r.path, r.project?.name]), [[join(t.atrium, REL), 'atrium'], [join(t.other, REL), 'other']])
    const fromRoot = await resolvePastedFiles(t.atrium, [{ path: t.atrium, name: 'atrium' }, { path: t.other, name: 'other' }], REL)
    assert.deepEqual(fromRoot.map(r => [r.path, r.project?.name, r.unlisted]), [[join(t.atrium, REL), undefined, true], [join(t.other, REL), 'other', undefined]])
  } finally { t.done() }
})

test('pasted path: absolute inside a project gets that project (the innermost), resolved once', async () => {
  const t = projectsRig()
  try {
    const inner = join(t.atrium, 'workspace')
    const rows = await resolvePastedFiles(t.notes, [{ path: t.atrium, name: 'atrium' }, { path: inner, name: 'inner' }], join(t.atrium, REL))
    assert.equal(rows.length, 1)
    assert.equal(rows[0]!.project?.name, 'inner')
    assert.equal(rows[0]!.unlisted, undefined)
    const outside = await resolvePastedFiles(t.notes, [], join(t.atrium, REL))
    assert.equal(outside[0]!.unlisted, true)
  } finally { t.done() }
})

test('pasted path: a nonexistent project folder gives nothing and does not hide the others', async () => {
  const t = projectsRig()
  try {
    const rows = await resolvePastedFiles(t.notes, [{ path: join(t.base, 'gone'), name: 'gone' }, { path: t.atrium, name: 'atrium' }], REL)
    assert.deepEqual(rows.map(r => r.project?.name), ['atrium'])
  } finally { t.done() }
})

test('pasted path: an unrelated project with the same relative path does not drop a worktree\'s copy', async () => {
  const t = projectsRig()
  try {
    // `other` is an ordinary repository of its own; wt1 and wt2 are worktrees of a third one, which does not have the file.
    mkdirSync(join(t.other, '.git'))
    const main = join(t.base, 'main')
    for (const n of ['wt1', 'wt2']) {
      const gitdir = join(main, '.git', 'worktrees', n)
      mkdirSync(gitdir, { recursive: true })
      writeFileSync(join(gitdir, 'commondir'), '../..\n')
      mkdirSync(join(t.base, n))
      writeFileSync(join(t.base, n, '.git'), `gitdir: ${gitdir.replace(/\\/g, '/')}\n`)
      mkdirSync(join(t.base, n, 'docs')); writeFileSync(join(t.base, n, 'docs', 'a.md'), 'x')
    }
    mkdirSync(join(t.other, 'docs')); writeFileSync(join(t.other, 'docs', 'a.md'), 'x')
    const projects = ['other', 'wt1', 'wt2', 'main'].map(name => ({ path: join(t.base, name), name }))
    const names = async (root: string): Promise<(string | undefined)[]> => (await resolvePastedFiles(root, projects, 'docs/a.md')).map(r => r.project?.name)
    assert.deepEqual(await names(t.notes), ['other', 'wt1', 'wt2'])
    assert.deepEqual(await names(t.other), [undefined, 'wt1', 'wt2']) // the same when the unrelated one is the active root
    // Its own repository's ordinary folder has the file: the worktrees' copies go.
    mkdirSync(join(main, 'docs')); writeFileSync(join(main, 'docs', 'a.md'), 'x')
    assert.deepEqual(await names(t.notes), ['other', 'main'])
  } finally { t.done() }
})

test('pasted path: copies in linked worktrees are dropped when an ordinary folder has the file', async () => {
  const t = projectsRig()
  try {
    mkdirSync(join(t.atrium, '.git'))
    const wt1 = join(t.base, 'wt1'); const wt2 = join(t.base, 'wt2')
    for (const w of [wt1, wt2]) {
      mkdirSync(join(w, 'workspace', 'atrium-tenants', 'tenants', 'llmproxy', 'atrium'), { recursive: true })
      writeFileSync(join(w, REL), 'x')
      writeFileSync(join(w, '.git'), `gitdir: ${join(t.atrium, '.git', 'worktrees', 'w').replace(/\\/g, '/')}\n`)
    }
    const projects = [{ path: wt1, name: 'wt1' }, { path: t.atrium, name: 'atrium' }, { path: wt2, name: 'wt2' }]
    assert.deepEqual((await resolvePastedFiles(t.notes, projects, REL)).map(r => r.project?.name), ['atrium'])
    // Only worktrees have it: they all stay.
    assert.deepEqual((await resolvePastedFiles(t.notes, [projects[0]!, projects[2]!], REL)).map(r => r.project?.name), ['wt1', 'wt2'])
    // A subfolder of a worktree counts through the nearest ancestor with .git.
    const sub = join(wt1, 'workspace')
    mkdirSync(join(sub, 'x'), { recursive: true }); writeFileSync(join(sub, 'x', 'f.txt'), 'x')
    assert.ok(existsSync(join(wt1, '.git')) && readFileSync(join(wt1, '.git'), 'utf8').includes('/worktrees/'))
  } finally { t.done() }
})
