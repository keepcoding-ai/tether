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

  test('windows: every entry has an window, a process, a rect and the flags the tools read', async () => {
    const r = await ask('windows')
    assert.equal(r.ok, true, r.error)
    const res = r.result as { windows: Array<Record<string, unknown>>; count: number }
    assert.equal(res.count, res.windows.length)
    for (const w of res.windows) {
      assert.equal(typeof w.window, 'number')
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
    const gone = await ask('elements', { window: 2_000_000_000 })
    assert.equal(gone.ok, false)
    assert.match(String(gone.error), /invalid window/)
    assert.match(String((await ask('focus', { window: 2_000_000_000 })).error), /invalid window/)
    assert.match(String((await ask('find', { window: 2_000_000_000, name: 'x' })).error), /invalid window/)
    assert.match(String((await ask('find', {})).error), /name or a role/)
    assert.match(String((await ask('act', { id: 'e999999', action: 'invoke' })).error), /unknown id.*elements/)
    assert.match(String((await ask('open', { target: '' })).error), /target is required/)
    assert.match(String((await ask('find', { name: 'x', role: 'NoSuchRole' })).error), /unknown role|invalid window|no foreground/)
  })

  test('a guard that names a capture the executor never made does not block (nothing to compare)', async () => {
    // `move` to a point outside the virtual screen is refused by the point check, before any cursor movement.
    const r = await ask('move', { x: -2_000_000, y: -2_000_000, guard: { ref: 12345, x: 1, y: 1 } })
    assert.equal(r.ok, false)
    assert.match(String(r.error), /outside the virtual screen/)
  })

  // `dry` builds the event list and returns it before any SendInput: nothing reaches the keyboard.
  type Ev = { vk: number; scan: number; flags: number }
  const plan = async (keys: string, extra: Record<string, unknown> = {}) => {
    const r = await ask('key', { keys, dry: true, ...extra })
    assert.equal(r.ok, true, r.error)
    return (r.result as { events: Ev[] }).events
  }
  const shape = (ev: Ev[]) => ev.map(e => `${e.vk.toString(16)}${e.flags & 2 ? '^' : 'v'}`)

  test('key plans one chord as a single ordered batch: modifiers down, main down, main up, modifiers up reversed', async () => {
    const f4 = await plan('alt+f4')
    assert.deepEqual(shape(f4), ['12v', '73v', '73^', '12^'])
    assert.ok(f4.every(e => e.scan !== 0), 'scan codes are filled')
    assert.deepEqual(shape(await plan('ctrl+shift+s')), ['11v', '10v', '53v', '53^', '10^', '11^'])
    assert.deepEqual(shape(await plan('ctrl+shift+s', { repeat: 2 })), ['11v', '10v', '53v', '53^', '53v', '53^', '10^', '11^'])
  })

  test('key marks the extended keys with KEYEVENTF_EXTENDEDKEY and plans modifier-only presses', async () => {
    assert.deepEqual((await plan('delete')).map(e => e.flags), [1, 3])
    assert.deepEqual((await plan('a')).map(e => e.flags), [0, 2])
    assert.deepEqual(shape(await plan('ctrl+shift')), ['11v', '10v', '10^', '11^'])
  })

  test('key with expect refuses, before pressing anything, when that window is not in front, and says which one is', async () => {
    const r = await ask('key', { keys: 'alt+f4', expect: 1, dry: true })
    assert.equal(r.ok, false)
    assert.match(String(r.error), /foreground window is not the expected one \(in front: window \d+ ".*"\)/)
  })
})
