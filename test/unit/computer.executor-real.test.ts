// The REAL executor.ps1 (Windows PowerShell 5.1), driven only with ops that touch neither the screen, the mouse nor the
// keyboard nor the clipboard: it proves the C# compiles and that the new ops (windows, find, act, elements, open, focus)
// refuse bad input with a clear message. Skipped outside Windows.
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { encodeRequest, LineSplitter, parseResponseLine, type ExecResponse } from '../../extensions/computer/executor-protocol.ts'
import { powershellArgs } from '../../extensions/computer/executor-launcher.ts'

const SCRIPT = join(import.meta.dirname!, '..', '..', 'extensions', 'computer', 'executor', 'executor.ps1')

describe('executor.ps1, ops without screen and without input', { skip: process.platform !== 'win32' }, () => {
  let child: ChildProcessWithoutNullStreams
  const waiting = new Map<number, (r: ExecResponse) => void>()
  let seq = 0

  before(() => {
    child = spawn('powershell.exe', powershellArgs(SCRIPT), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const lines = new LineSplitter()
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (s: string) => {
      for (const l of lines.push(s)) {
        const r = parseResponseLine(l)
        if (r) waiting.get(r.id)?.(r)
      }
    })
    child.stderr.resume()
  })

  after(() => { child.stdin.end() })

  const ask = (op: string, args: Record<string, unknown> = {}): Promise<ExecResponse> => new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => reject(new Error(`${op}: no answer in 60 s`)), 60_000)
    waiting.set(id, r => { clearTimeout(timer); waiting.delete(id); resolve(r) })
    child.stdin.write(encodeRequest({ id, op, args }))
  })

  test('it compiles and answers ping', async () => {
    const r = await ask('ping')
    assert.equal(r.ok, true, r.error)
    assert.equal((r.result as { pong: boolean }).pong, true)
  })

  test('ping says whether the input hooks are on; input answers the hook and the idle time without touching anything', async () => {
    const ping = (await ask('ping')).result as { hook: unknown }
    assert.equal(typeof ping.hook, 'string')
    assert.match(String(ping.hook), /^(on|failed\(.*\))$/)
    const r = await ask('input')
    assert.equal(r.ok, true, r.error)
    const res = r.result as { hook: string; idleMs: unknown }
    assert.equal(res.hook, ping.hook)
    assert.ok(res.idleMs === null || (typeof res.idleMs === 'number' && res.idleMs >= 0), `idleMs: ${JSON.stringify(res.idleMs)}`)
  })

  test('windows: every entry has an hwnd, a process, a rect and the flags the tools read', async () => {
    const r = await ask('windows')
    assert.equal(r.ok, true, r.error)
    const res = r.result as { windows: Array<Record<string, unknown>>; count: number }
    assert.equal(res.count, res.windows.length)
    for (const w of res.windows) {
      assert.equal(typeof w.hwnd, 'number')
      assert.equal(typeof w.process, 'string')
      assert.equal(typeof w.minimized, 'boolean')
      assert.equal(typeof w.foreground, 'boolean')
      assert.equal(typeof (w.rect as { w: number }).w, 'number')
    }
    assert.equal(res.windows.filter(w => w.foreground).length <= 1, true)
    const none = (await ask('windows', { title: 'no window is called this ☃ zzz' })).result as { count: number }
    assert.equal(none.count, 0)
  })

  test('bad input is refused with a message the model can act on', async () => {
    const gone = await ask('elements', { hwnd: 2_000_000_000 })
    assert.equal(gone.ok, false)
    assert.match(String(gone.error), /invalid hwnd/)
    assert.match(String((await ask('focus', { hwnd: 2_000_000_000 })).error), /invalid hwnd/)
    assert.match(String((await ask('find', { hwnd: 2_000_000_000, name: 'x' })).error), /invalid hwnd/)
    assert.match(String((await ask('find', {})).error), /name or a role/)
    assert.match(String((await ask('act', { id: 'e999999', action: 'invoke' })).error), /unknown id.*elements/)
    assert.match(String((await ask('open', { target: '' })).error), /target is required/)
    assert.match(String((await ask('find', { name: 'x', role: 'NoSuchRole' })).error), /unknown role|invalid hwnd|no foreground/)
  })

  test('a guard that names a capture the executor never made does not block (nothing to compare)', async () => {
    // `move` to a point outside the virtual screen is refused by the point check, before any cursor movement.
    const r = await ask('move', { x: -2_000_000, y: -2_000_000, guard: { ref: 12345, x: 1, y: 1 } })
    assert.equal(r.ok, false)
    assert.match(String(r.error), /outside the virtual screen/)
  })
})
