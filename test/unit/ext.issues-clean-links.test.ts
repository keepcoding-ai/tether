// The removal of folders and files (extensions/issues/clean/remove.ts) on the real disk: links are undone and never followed, one
// failure does not stop the others, a removal cut short is taken up. Everything, the folders the links lead to included, is inside
// a mkdtemp of this run.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { promises as fs, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { MARKER, removeAll, REMOVING, type CleanOptions, type Result, type Target } from '../../extensions/issues/clean/remove.ts'
import { long } from '../../extensions/issues/clean/walk.ts'

const win = process.platform === 'win32'
const box = await fs.mkdtemp(join(realpathSync.native(tmpdir()), 'tether-clean-links-'))
after(() => fs.rm(box, { recursive: true, force: true, maxRetries: 5 }))

let n = 0
const dir = async (...files: string[]): Promise<string> => {
  const d = join(box, `d${n++}`)
  await fs.mkdir(d)
  for (const f of files) await put(join(d, f))
  return d
}
const put = async (path: string, text = path): Promise<void> => { await fs.mkdir(long(dirname(path)), { recursive: true }); await fs.writeFile(long(path), text) }
const exists = (path: string): Promise<boolean> => fs.lstat(long(path)).then(() => true, () => false)
const junction = (to: string, at: string): Promise<void> => fs.symlink(to, at, 'junction')
/** Every file under a folder with its bytes and dates. */
async function picture(root: string): Promise<string[]> {
  const out: string[] = []
  for (const name of (await fs.readdir(root, { recursive: true })).sort()) {
    const st = await fs.lstat(join(root, name))
    out.push(`${name} ${st.mtimeMs} ${st.isFile() ? await fs.readFile(join(root, name), 'hex') : ''}`)
  }
  return out
}
const nobody: CleanOptions['holders'] = async () => ({ holders: [], blind: 0 })
const opts = (more: Partial<CleanOptions> = {}): CleanOptions => ({ protected: [], home: join(box, 'home'), tetherHome: join(box, 'tether'), holders: nobody, ...more })
const folder = (path: string, more: Partial<Target> = {}): Target => ({ id: path.slice(box.length + 1), path, kind: 'folder', ...more })
const one = async (t: Target, more?: Partial<CleanOptions>): Promise<Result> => (await removeAll([t], opts(more)))[0]!
const removed = (r: Result, links = 0): void => { assert.equal(r.result, 'removed', JSON.stringify(r)); assert.equal((r as { links: number }).links, links) }
const fail = (code: string) => (): Promise<never> => Promise.reject(Object.assign(new Error(code), { code }))

test('junctions out, deep, to the parent and in a chain: the folder goes, the outside stays byte by byte', async () => {
  const out = await dir('src/code.ts', 'src/deep/more.ts')
  const was = await picture(out)
  const d = await dir('a.txt', 'x/y/z/b.txt')
  await junction(out, join(d, 'node_modules'))
  await junction(join(out, 'src'), join(d, 'x', 'y', 'z', 'src'))
  await junction(d, join(d, 'x', 'up'))
  await junction(join(d, 'node_modules'), join(d, 'x', 'chain'))
  await junction(join(box, 'nowhere'), join(d, 'dangling'))
  removed(await one(folder(d)), 5)
  assert.equal(await exists(d), false)
  assert.equal(await exists(d + REMOVING), false)
  assert.deepEqual(await picture(out), was)
})

test('a junction by volume GUID, which lstat takes for a plain folder, is a link too', { skip: !win }, async (t) => {
  const out = await dir('keep.txt')
  const was = await picture(out)
  const d = await dir('a.txt')
  const volume = execFileSync('mountvol', [out.slice(0, 2), '/L'], { encoding: 'utf8' }).trim()
  if (!volume.startsWith('\\\\?\\Volume{')) return t.skip('no volume name')
  await fs.mkdir(join(d, 'in'))
  await junction(volume + out.slice(3), join(d, 'in', 'mounted'))
  assert.equal((await fs.lstat(join(d, 'in', 'mounted'))).isDirectory(), true, 'the trap: a plain folder to lstat')
  removed(await one(folder(d)), 1)
  assert.deepEqual(await picture(out), was)
  // And as the target itself.
  const j = join(box, 'mounted-target')
  await junction(volume + out.slice(3), j)
  removed(await one(folder(j)), 1)
  assert.deepEqual(await picture(out), was)
})

test('symbolic links to a file and to a folder', async (t) => {
  const out = await dir('keep.txt')
  const was = await picture(out)
  const d = await dir('a.txt')
  try {
    await fs.symlink(join(out, 'keep.txt'), join(d, 'file-link'), 'file')
    await fs.symlink(out, join(d, 'dir-link'), 'dir')
  } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EPERM') return t.skip('this account may not create symbolic links'); throw e }
  removed(await one(folder(d)), 2)
  assert.deepEqual(await picture(out), was)
})

test('a target that is a link: only the link goes; a target reached through one is refused', async () => {
  const out = await dir('sub/keep.txt')
  const was = await picture(out)
  const link = join(box, 'link')
  await junction(out, link)
  const through = await one(folder(join(link, 'sub')))
  assert.deepEqual(through.result === 'refused' && [through.code, through.facts.link], ['through-link', link])
  removed(await one(folder(link)), 1)
  assert.equal(await exists(link), false)
  assert.deepEqual(await picture(out), was)
})

test('a link that cannot be undone, or is still there on the second look: nothing is removed and the name comes back', async () => {
  const out = await dir('keep.txt')
  const d = await dir('a.txt')
  await junction(out, join(d, 'j'))
  const stuck = (p: string): boolean => p.endsWith('\\j') || p.endsWith('/j')
  const r = await one(folder(d), { fs: { unlink: (p) => (stuck(p) ? fail('EPERM')() : fs.unlink(p)), rmdir: (p) => (stuck(p) ? fail('EPERM')() : fs.rmdir(p)) } })
  assert.ok(r.result === 'failed', JSON.stringify(r))
  assert.deepEqual([r.stage, r.errno, r.at, r.left], ['links', 'EPERM', d, [{ path: join(d, 'j'), errno: 'EPERM' }]])
  assert.ok(await exists(join(d, 'a.txt')) && await exists(join(d, 'j')) && await exists(join(out, 'keep.txt')))
  // One planted between the two looks.
  let planted = false
  const r2 = await one(folder(d), { fs: { unlink: async (p) => { await fs.unlink(p); if (stuck(p) && !planted) { planted = true; await junction(out, join(d + REMOVING, 'late')) } } } })
  assert.ok(r2.result === 'failed', JSON.stringify(r2))
  assert.deepEqual([r2.stage, r2.errno, r2.leftCount], ['links', 'ELINK', 1])
  assert.ok(await exists(join(d, 'a.txt')) && await exists(join(out, 'keep.txt')))
  removed(await one(folder(d)), 1)
})

test('a link that appears during the removal itself is not entered', async () => {
  const out = await dir('keep.txt')
  const d = await dir('a.txt', 'sub/b.txt')
  const r = await one(folder(d), { fs: { unlink: async (p) => { await fs.unlink(p); if (p.endsWith('a.txt')) { await fs.unlink(join(d + REMOVING, 'sub', 'b.txt')); await fs.rmdir(join(d + REMOVING, 'sub')); await junction(out, join(d + REMOVING, 'sub')) } } } })
  assert.ok(r.result === 'failed', JSON.stringify(r))
  assert.deepEqual([r.stage, r.errno, r.at], ['remove', 'ELINK', d])
  assert.ok(await exists(join(out, 'keep.txt')))
})

test('five targets and one that fails: four go, each with its result', async () => {
  const ds = await Promise.all([1, 2, 3, 4, 5].map(() => dir('a.txt', 'b/c.txt', 'b/d.txt')))
  const bad = join(ds[2]! + REMOVING, 'b', 'c.txt')
  const rs = await removeAll(ds.map((d) => folder(d)), opts({ fs: { unlink: (p) => (p.endsWith(bad) ? fail('EIO')() : fs.unlink(p)) } }))
  assert.deepEqual(rs.map((r) => r.result), ['removed', 'removed', 'failed', 'removed', 'removed'])
  assert.deepEqual(rs.map((r) => r.id), ds.map((d) => d.slice(box.length + 1)))
  const r = rs[2]!
  assert.ok(r.result === 'failed')
  assert.deepEqual([r.stage, r.errno, r.at, r.left, r.leftCount], ['remove', 'EIO', ds[2], [{ path: join(ds[2]!, 'b', 'c.txt'), errno: 'EIO' }], 1])
  assert.deepEqual((await fs.readdir(ds[2]!)).sort(), [MARKER, 'b'].sort(), 'the rest of it went, and it has its name back')
  assert.deepEqual(JSON.parse(JSON.stringify(rs)), rs, 'plain data')
  removed(await one(folder(ds[2]!)))
})

test('an exception and nonsense in one target do not reach the next', async () => {
  const d = await dir('a.txt')
  const rs = await removeAll([null as never, { id: 'x', path: 7 as never, kind: 'folder' }, folder(join(box, 'boom')), folder(join(box, 'never')), folder(d)],
    opts({ fs: { lstat: (p) => { if (p.endsWith('boom')) throw new Error('boom'); return fs.lstat(p) } } }))
  assert.deepEqual(rs.map((r) => r.result), ['failed', 'refused', 'failed', 'gone', 'removed'])
})

test('places that cannot be known remove nothing', async () => {
  const d = await dir('a.txt')
  for (const more of [{ home: '' }, { tetherHome: 'x' }, { protected: undefined as never }, { protected: ['..'] }]) assert.equal((await one(folder(d), more)).result, 'failed', JSON.stringify(more))
  assert.ok(await exists(join(d, 'a.txt')))
  removed(await one(folder(d), { protected: ['\\\\server\\share\\project', join(box, 'not-there')] }))
})

test('guards on the disk: a project, a link to a project, others, age and kind', async () => {
  const d = await dir('in/a.txt')
  const code = async (t: Target, more?: Partial<CleanOptions>): Promise<string> => { const r = await one(t, more); return r.result === 'refused' ? r.code : r.result }
  assert.equal(await code(folder(d), { protected: [join(d, 'in')] }), 'protected')
  const alias = join(box, 'alias')
  await junction(d, alias)
  assert.equal(await code(folder(d), { protected: [alias] }), 'protected', 'the project named through a junction')
  assert.equal(await code(folder(d), { others: [{ path: join(alias, 'in'), whose: '#3' }] }), 'others')
  const born = (await fs.lstat(d)).birthtimeMs
  assert.equal(await code(folder(d, { notBefore: born + 60_000 })), 'older')
  assert.equal(await code(folder(d, { kind: 'file' })), 'wrong-kind')
  assert.equal(await code({ id: 'f', path: join(d, 'in', 'a.txt'), kind: 'folder' }), 'wrong-kind')
  assert.ok(await exists(join(d, 'in', 'a.txt')))
  assert.equal(await code(folder(d, { notBefore: Math.floor(born) })), 'removed')
})

test('an 8.3 name is judged and removed by its real name', { skip: !win }, async (t) => {
  const d = join(box, 'a long name for a folder')
  await put(join(d, 'a.txt'))
  const short = spawnSync('cmd', ['/d', '/c', `for %I in ("${d}") do @echo %~sI`], { encoding: 'utf8', windowsVerbatimArguments: true }).stdout.trim()
  if (!short.includes('~')) return t.skip('8.3 names are off in this volume')
  const r = await one(folder(short), { protected: [d] })
  assert.equal(r.result === 'refused' && r.code, 'protected')
  removed(await one(folder(short)))
  assert.equal(await exists(d), false)
})

test('a removal cut short is taken up; both names at once are refused', async () => {
  const d = await dir('a.txt', 'b/c.txt')
  await fs.rename(d, d + REMOVING)
  await fs.mkdir(d)
  const both = await one(folder(d))
  assert.equal(both.result === 'refused' && both.code, 'both-names')
  assert.ok(await exists(join(d + REMOVING, 'a.txt')))
  await fs.rmdir(d)
  const r = await one(folder(d))
  removed(r)
  assert.equal(r.result === 'removed' && r.resumed, true)
  assert.equal(await exists(d + REMOVING), false)
  assert.equal((await one(folder(d))).result, 'gone')
})

test('read-only, long path, trailing dot, reserved name and hard link', async () => {
  const d = await dir('ro.txt')
  const deep = join(d, ...Array.from({ length: 12 }, (_, i) => `${i}`.padEnd(40, 'x')))
  await put(join(deep, 'f.txt'))
  assert.ok(deep.length > 400)
  await fs.chmod(long(join(deep, 'f.txt')), 0o444)
  await fs.chmod(join(d, 'ro.txt'), 0o444)
  if (win) {
    for (const name of ['dot.', 'space ', 'nul']) await fs.mkdir(`${long(d)}\\${name}`)
    await fs.writeFile(`${long(d)}\\dot.\\file. `, 'x')
    execFileSync('attrib', ['+r', '+h', join(d, '0'.padEnd(40, 'x'))])
  }
  const other = await dir('kept.txt')
  await fs.link(join(other, 'kept.txt'), join(d, 'hard'))
  removed(await one(folder(d)))
  assert.equal(await exists(d), false)
  assert.equal(await fs.readFile(join(other, 'kept.txt'), 'utf8'), join(other, 'kept.txt'))
})

test('a loose file, read-only or already gone', async () => {
  const d = await dir('log.txt', 'stays.txt')
  const path = join(d, 'log.txt')
  await fs.chmod(path, 0o444)
  removed(await one({ id: 'f', path, kind: 'file' }))
  assert.deepEqual(await fs.readdir(d), ['stays.txt'])
  assert.equal((await one({ id: 'f', path, kind: 'file' })).result, 'gone')
})
