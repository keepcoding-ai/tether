// "Abrir fora do tether" on a file (app/main/file-open-main.ts): the system's program opens it, text included, and what
// the system would run is always refused. The shell is a fake: no test here opens a program.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMain, Shell } from 'electron'
import { registerFileOpen } from '../../app/main/file-open-main.ts'
import * as inspect from '../../app/main/file-inspect.ts'

type Result = { ok: true } | { ok: false; message: string }
const RUNS = 'Este tipo de arquivo é executável: o Tether não o abre.'
const TEXT = 'Arquivo de texto: abre no editor do Tether.'

// One fixed folder, rewritten on each run: nothing piles up and nothing has to be deleted.
const dir = join(tmpdir(), 'tether-open-outside')
mkdirSync(dir, { recursive: true })
function file(name: string, content: string | Buffer = 'plain text\n'): string {
  const path = join(dir, name)
  writeFileSync(path, content)
  return path
}

function setup() {
  const opened: string[] = []
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  registerFileOpen(
    { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) } } as unknown as IpcMain,
    { openPath: async (path: string) => { opened.push(path); return '' } } as unknown as Shell)
  const call = (...args: unknown[]) => handlers.get('file:open-external')!({}, ...args) as Promise<Result>
  return { opened, call }
}

test('outside: a text file and an image go to the system program', async () => {
  const { opened, call } = setup()
  const paths = [file('notes.md'), file('pic.png', Buffer.alloc(10))]
  for (const path of paths) assert.deepEqual(await call(path, { text: true }), { ok: true })
  assert.deepEqual(opened, paths)
})

test('outside: what the system would run is refused, text or binary', async () => {
  const { opened, call } = setup()
  for (const name of ['a.bat', 'a.ps1', 'a.js', 'a.lnk', 'A.CMD', 'a.py', 'a.url', '.bat']) {
    assert.deepEqual(await call(file(name), { text: true }), { ok: false, message: RUNS }, name)
  }
  assert.deepEqual(await call(file('b.lnk', Buffer.alloc(10)), { text: true }), { ok: false, message: RUNS })
  assert.deepEqual(opened, [])
})

test('without asking for text, the refusal of a text file stays; a folder is not a file', async () => {
  const { opened, call } = setup()
  for (const name of ['notes.md', 'a.bat']) assert.deepEqual(await call(file(name)), { ok: false, message: TEXT })
  // Only the literal `true` asks for text.
  assert.deepEqual(await call(file('notes.md'), { text: 'yes' }), { ok: false, message: TEXT })
  assert.equal((await call(dir, { text: true })).ok, false)
  assert.deepEqual(opened, [])
})

test('a disguised name does not hide what would run', () => {
  for (const name of ['x.bat.', 'x.bat ', 'x.bat. .', 'X.BaT', 'x.txt:y.bat', 'x.bat:y.txt', 'x.bat::$DATA', 'x.txt.vbs', 'x.bat/', 'x.bat/.']) {
    assert.equal(inspect.wouldRun(`${dir}/gone/${name}`), true, JSON.stringify(name))
  }
  for (const name of ['x.txt', 'x.bat.txt', 'bat', 'x.', 'x.html', 'x.md:Zone.Identifier']) {
    assert.equal(inspect.wouldRun(`${dir}/gone/${name}`), false, JSON.stringify(name))
  }
})
