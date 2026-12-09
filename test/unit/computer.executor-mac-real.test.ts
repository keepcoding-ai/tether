// The REAL macOS executor (executor-mac/main.swift, built on demand), driven only with ops that neither move the mouse nor
// press keys: it proves the binary builds, speaks the protocol, reads the displays and captures the screen (data:false), and
// refuses with clear messages. Skipped outside macOS. Without the Screen Recording permission the capture test checks that
// the refusal names the permission.
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { ExecutorError, ExecutorHost, resolveMacExecutor } from '../../extensions/computer/executor-host.ts'
import { buildMacExecutor, spawnExecutor } from '../../extensions/computer/executor-launcher.ts'
import type { ScreenshotResult } from '../../extensions/computer/executor-protocol.ts'

const DIR = join(import.meta.dirname!, '..', '..', 'extensions', 'computer')

describe('macOS executor, ops without input', { skip: process.platform !== 'darwin' }, () => {
  let h: ExecutorHost
  before(() => {
    h = new ExecutorHost({ script: () => resolveMacExecutor({ dir: DIR, build: buildMacExecutor }), launch: (t, hs) => spawnExecutor(t, hs), idleMs: 0, timeoutMs: 60_000 })
  })
  after(() => { h.close() })

  test('ping answers the protocol, the input tap and both permissions', { timeout: 240_000 }, async () => {
    const r = await h.call('ping', {})
    assert.equal(r.pong, true)
    assert.equal(r.protocol, 1)
    assert.equal(r.platform, 'darwin')
    assert.match(String(r.hook), /^(on|failed\(.*\))$/)
    const perms = r.permissions!
    assert.equal(typeof perms.screenRecording, 'boolean')
    assert.equal(typeof perms.accessibility, 'boolean')
    const input = await h.call('input', {})
    assert.equal(input.hook, r.hook)
    assert.ok(input.idleMs === null || input.idleMs >= 0)
  })

  test('displays: monitors in points with their scale, inside the virtual screen', async () => {
    const d = await h.call('displays', {})
    assert.ok(d.monitors.length >= 1)
    assert.equal(d.monitors.filter(m => m.primary).length, 1)
    assert.equal(d.monitors[0]!.primary, true)
    for (const m of d.monitors) {
      assert.ok(m.w > 0 && m.h > 0 && m.scale >= 1)
      assert.ok(m.x >= d.virtual.x && m.y >= d.virtual.y && m.x + m.w <= d.virtual.x + d.virtual.w && m.y + m.h <= d.virtual.y + d.virtual.h)
    }
    const c = await h.call('cursor', {})
    assert.equal(typeof c.x, 'number')
  })

  test('screenshot with data:false measures the whole screen at the default scale', async () => {
    const ping = await h.call('ping', {})
    if (!ping.permissions?.screenRecording) {
      await assert.rejects(h.screenshot({ data: false }), (e: unknown) => e instanceof ExecutorError && /Screen Recording/.test(e.message))
      return
    }
    const d = await h.call('displays', {})
    const r: ScreenshotResult = await h.screenshot({ data: false })
    assert.equal(r.base64, null)
    assert.equal(r.source, 'screen')
    assert.deepEqual(r.origin, { x: d.virtual.x, y: d.virtual.y })
    assert.equal(r.srcWidth, d.virtual.w)
    assert.ok(r.width <= 1568 && r.width * r.height <= 1_150_000 + 2 * r.width)
    assert.ok(r.bytes > 0 && r.ref > 0)
  })

  test('refusals the model can act on', async () => {
    await assert.rejects(h.call('focus', { window: 1 }), /not yet on macOS: focus/)
    await assert.rejects(h.call('move', { x: -2_000_000, y: -2_000_000 }), /outside the virtual screen/)
    await assert.rejects(h.screenshot({ monitor: 99, data: false }), /no such monitor|Screen Recording/)
    await assert.rejects(h.call('key', { keys: 'printscreen', dry: true }), /not available on macOS/)
    const plan = await h.call('key', { keys: 'cmd+shift+s', dry: true })
    assert.deepEqual(plan.events!.map(e => `${e.vk}${e.flags & 2 ? '^' : 'v'}`), ['55v', '56v', '1v', '1^', '56^', '55^'])
  })
})
