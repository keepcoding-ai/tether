// The app's watcher of "Minhas notas" and the file of "guardar as duas" (#84), over a real temp folder.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { writeBeside } from '../../extensions/note/beside.ts'
import { setMainExecutor } from '../../app/main/main-executor.ts'
import { Executor } from '../../src/exec/executor.ts'
import { FolderWatch } from '../../extensions/note/watch-folder.ts'
import { sleep } from './note-travel-rig.ts'

const root = await mkdtemp(join(tmpdir(), 'tether-note-watch-'))
const ex = new Executor({ mode: 'inline' })
setMainExecutor(ex)
after(async () => { setMainExecutor(undefined); await ex.close() })
after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
const until = async (is: () => boolean): Promise<boolean> => { for (let i = 0; i < 300 && !is(); i++) await sleep(10); return is() }

test('a change by any program, in a subfolder too, is told once for many; what does not travel is not', async () => {
  const dir = join(root, 'a')
  await mkdir(join(dir, 'viagem'), { recursive: true })
  let told = 0
  const w = new FolderWatch(() => { told++ }, 60)
  w.follow(dir)
  await sleep(100)
  told = 0
  for (let i = 0; i < 5; i++) await writeFile(join(dir, 'viagem', `${i}.md`), 'x')
  assert.ok(await until(() => told > 0))
  await sleep(200)
  assert.ok(told <= 3, String(told))
  const before = told
  await writeFile(join(dir, '.oculto'), 'x')
  await writeFile(join(dir, 'x.md.1.2.tmp'), 'x')
  await sleep(200)
  assert.equal(told, before)
  w.follow(undefined)
  await writeFile(join(dir, 'b.md'), 'x')
  await sleep(200)
  assert.equal(told, before)
  w.dispose()
})

test('a folder that is not there yet, or that went away, is seen when it comes', async () => {
  const dir = join(root, 'b', 'notas')
  let told = 0
  const w = new FolderWatch(() => { told++ }, 40)
  w.follow(dir)
  await mkdir(dir, { recursive: true })
  assert.ok(await until(() => told > 0))
  await sleep(150)
  told = 0
  await writeFile(join(dir, 'a.md'), 'x')
  assert.ok(await until(() => told > 0), 'watched from inside')
  w.follow(undefined)
  await rename(dir, `${dir}-longe`)
  w.follow(dir)
  w.follow(dir, true)
  await sleep(100)
  told = 0
  await rename(`${dir}-longe`, dir)
  assert.ok(await until(() => told > 0), 'came back')
  await sleep(150)
  told = 0
  await writeFile(join(dir, 'b.md'), 'x')
  assert.ok(await until(() => told > 0), 'watched from inside again')
  w.dispose()
})

test('the other version is never written over another', async () => {
  const dir = join(root, 'c')
  await mkdir(dir)
  const now = new Date(2026, 11, 26, 14, 2)
  await writeFile(join(dir, 'Roteiro.md'), 'um')
  for (const text of ['a', 'b']) assert.equal((await writeBeside(join(dir, 'Roteiro.md'), text, now)).ok, true)
  assert.deepEqual((await readdir(dir)).sort(), ['Roteiro (outra versão, 26-12 14h02) (2).md', 'Roteiro (outra versão, 26-12 14h02).md', 'Roteiro.md'])
  assert.equal((await writeBeside(join(dir, 'nada', 'x.md'), 'a', now)).ok, false)
})
