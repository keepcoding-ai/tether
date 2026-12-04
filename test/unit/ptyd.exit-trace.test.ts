import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { beatPath, buildBeat, exitLine, judgePrevious, makeExitTrace, parseBeat } from '../../src/ptyd/exit-trace.ts'
import { summarizeHandles } from '../../src/ptyd/mem-log.ts'

const dir = mkdtempSync(join(tmpdir(), 'tether-ptyd-exit-'))
after(() => rmSync(dir, { recursive: true, force: true }))

describe('ptyd exit trace', () => {
  test('no beat file reads as a first boot', () => {
    assert.match(judgePrevious(undefined, 1000), /no beat file/)
    assert.match(judgePrevious('{not json', 1000), /no beat file/)
    assert.equal(parseBeat('{"pid":1,"t":2,"state":"weird"}'), undefined)
  })

  test('a beat still "running" means it died without goodbye', () => {
    const text = buildBeat({ pid: 42, version: '0.1.0', startedAt: 1_000, t: 61_000, state: 'running' })
    const line = judgePrevious(text, 71_000)
    assert.match(line, /pid 42/)
    assert.match(line, /WITHOUT GOODBYE/)
    assert.match(line, /10s ago/)
    assert.match(line, /up 60s/)
  })

  test('a beat in state exit carries the reason and the code', () => {
    const text = buildBeat({ pid: 7, version: '0.1.0', startedAt: 0, t: 5_000, state: 'exit', code: 0, reason: 'idle for 600000 ms' })
    assert.match(judgePrevious(text, 6_000), /left: idle for 600000 ms, code 0/)
    assert.equal(exitLine(3, undefined), 'process exit: code 3, no reason logged')
  })

  test('onExit logs the line and flips the beat to exit, once, with the first reason', () => {
    const logPath = join(dir, 'p.log'), beatFile = beatPath(dir)
    const tr = makeExitTrace({ logPath, beatFile, pid: 9, version: '0.1.0', startedAt: 1, now: () => 2_000 })
    tr.note('signal SIGTERM')
    tr.note('signal SIGTERM (close timed out)')
    tr.onExit(0)
    tr.onExit(1)
    const log = readFileSync(logPath, 'utf8')
    assert.equal(log.trim().split('\n').length, 1)
    assert.match(log, /\[9\] process exit: code 0, signal SIGTERM$/m)
    const b = parseBeat(readFileSync(beatFile, 'utf8'))
    assert.deepEqual([b?.state, b?.code, b?.reason], ['exit', 0, 'signal SIGTERM'])
  })

  test('onExit never throws when the disk is gone', () => {
    const tr = makeExitTrace({ logPath: join(dir, 'no', 'such', 'p.log'), beatFile: join(dir, 'no', 'b.json'), pid: 1, version: 'v', startedAt: 0 })
    assert.doesNotThrow(() => tr.onExit(1))
  })

  test('handle summary counts per kind', () => {
    assert.deepEqual(summarizeHandles(['Timeout', 'PipeWrap', 'Timeout']), { total: 3, byType: { Timeout: 2, PipeWrap: 1 } })
    assert.deepEqual(summarizeHandles([]), { total: 0, byType: {} })
  })
})
