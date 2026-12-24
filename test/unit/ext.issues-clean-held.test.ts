// Who holds a folder (extensions/issues/clean/holders.ts) and what the removal does then: nothing. The holders are children of this
// test, ended by the handle it has, over folders of a mkdtemp of this run.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, promises as fs, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { holders } from '../../extensions/issues/clean/holders.ts'
import { removeAll, type Result } from '../../extensions/issues/clean/remove.ts'

const win = process.platform === 'win32'
const skip = { skip: !win && 'only Windows refuses to remove what is in use' }
const box = await fs.mkdtemp(join(realpathSync.native(tmpdir()), 'tether-clean-held-'))
const children: ChildProcess[] = []
const end = (c: ChildProcess): Promise<void> => new Promise((r) => { if (c.exitCode !== null || c.signalCode !== null) return r(); c.once('exit', () => r()); c.kill() })
after(async () => { await Promise.all(children.map(end)); await fs.rm(box, { recursive: true, force: true, maxRetries: 5 }) })

let n = 0
async function folder(): Promise<string> {
  const d = join(box, `d${n++}`)
  await fs.mkdir(join(d, 'sub'), { recursive: true })
  await fs.writeFile(join(d, 'sub', 'f.txt'), 'f')
  await fs.writeFile(join(d, 'a.txt'), 'a')
  return d
}
/** A child that has said it is ready. */
async function child(file: string, args: string[], cwd = box): Promise<ChildProcess> {
  const c = spawn(file, args, { cwd, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  children.push(c)
  await new Promise<void>((ok, no) => { c.stdout!.once('data', () => ok()); c.once('error', no); c.once('exit', () => no(new Error('the child left'))) })
  return c
}
const node = (code: string, cwd?: string): Promise<ChildProcess> => child(process.execPath, ['-e', `${code};console.log('ready');setInterval(()=>{},1000)`], cwd)
const remove = async (path: string, kind: 'folder' | 'file' = 'folder'): Promise<Result> => (await removeAll([{ id: 'x', path, kind }], { protected: [], home: join(box, 'home'), tetherHome: join(box, 'tether') }))[0]!
const tree = async (d: string): Promise<string[]> => (await fs.readdir(d, { recursive: true })).sort()

async function heldBy(d: string, c: ChildProcess, how: string, name: RegExp): Promise<void> {
  const was = await tree(d)
  const r = await remove(d)
  assert.ok(r.result === 'held', JSON.stringify(r))
  const h = r.holders.find((x) => x.pid === c.pid && x.how === how)
  assert.ok(h, JSON.stringify(r))
  assert.match(h.name, name)
  assert.ok(Math.abs(h.startedAt - Date.now()) < 120_000, `born at ${h.startedAt}`)
  assert.equal(typeof r.blind, 'number')
  assert.equal(r.at, d)
  assert.deepEqual(await tree(d), was, 'untouched')
  assert.equal(c.exitCode, null, 'and nobody ended it')
  await end(c)
  assert.equal((await remove(d)).result, 'removed')
}

test('a current directory inside', skip, async () => {
  const d = await folder()
  await heldBy(d, await node('', join(d, 'sub')), 'cwd', /^node\.exe$/i)
})

test('a current directory it moved to after it was born', skip, async () => {
  const d = await folder()
  await heldBy(d, await node(`process.chdir(${JSON.stringify(join(d, 'sub'))})`), 'cwd', /^node\.exe$/i)
})

test('a 32-bit process', { skip: !win || !existsSync('C:/Windows/SysWOW64/cmd.exe') }, async () => {
  const d = await folder()
  const c = spawn('C:\\Windows\\SysWOW64\\cmd.exe', ['/d', '/q', '/k', `cd /d "${join(d, 'sub')}" & echo ready`], { cwd: box, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, windowsVerbatimArguments: true })
  children.push(c)
  await new Promise((r) => c.stdout!.once('data', r))
  await heldBy(d, c, 'cwd', /^cmd\.exe$/i)
})

test('a file open, even one that lets others delete it', skip, async () => {
  const d = await folder()
  await heldBy(d, await node(`require('fs').openSync(${JSON.stringify(join(d, 'sub', 'f.txt'))},'r')`), 'open', /^node\.exe$/i)
})

test('a watcher of a folder inside, which the Restart Manager does not know', skip, async () => {
  const d = await folder()
  await heldBy(d, await node(`require('fs').watch(${JSON.stringify(join(d, 'sub'))},()=>{})`), 'open', /^node\.exe$/i)
})

test('a program running from inside, which Windows would let us rename', skip, async () => {
  const d = await folder()
  await fs.copyFile('C:/Windows/System32/cmd.exe', join(d, 'sub', 'held.exe'))
  await heldBy(d, await child(join(d, 'sub', 'held.exe'), ['/d', '/q', '/k', 'echo ready']), 'image', /^held\.exe$/i)
})

test('held among others: the others go', skip, async () => {
  const ds = [await folder(), await folder(), await folder()]
  const c = await node('', ds[1])
  const rs = await removeAll(ds.map((path, i) => ({ id: `u${i}`, path, kind: 'folder' as const })), { protected: [], home: join(box, 'home'), tetherHome: join(box, 'tether') })
  assert.deepEqual(rs.map((r) => r.result), ['removed', 'held', 'removed'])
  await end(c)
})

test('nobody there: an empty answer, how many could not be read, and soon enough with thousands of files', skip, async (t) => {
  const d = await folder()
  for (let i = 0; i < 3000; i += 100) await Promise.all(Array.from({ length: 100 }, (_, j) => fs.writeFile(join(d, 'sub', `${i + j}`), 'x')))
  const times: number[] = []
  let r = await holders(d)
  for (let i = 0; i < 3; i++) { const from = performance.now(); r = await holders(d); times.push(performance.now() - from) }
  const ms = Math.min(...times)
  t.diagnostic(`${times.map(Math.round).join(', ')} ms, blind ${r.blind}`)
  assert.deepEqual(r.holders, [])
  assert.equal(typeof r.blind, 'number')
  assert.ok(ms < 5000, `${ms} ms`) // 1 to 2 s on a busy machine
})

test('outside Windows it says that it did not look', { skip: win }, async () => {
  assert.deepEqual(await holders(box), { holders: [], blind: 'all' })
})
