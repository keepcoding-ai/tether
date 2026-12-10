// The main process' log (app/main/app-log.ts): lines go through the executor in batches, in order, with the pid; a file past the
// limit is rotated to .1 once at the start; the fatal-exit writer saves what is still in memory.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { createAppLog, installStdioGuard, LOG_MAX_BYTES } from '../../app/main/app-log.ts'
import { Executor } from '../../src/exec/executor.ts'
import { tempDirs } from './tmp.helpers.ts'

const tmp = tempDirs('tether-app-log-')
const ex = new Executor({ mode: 'inline' })
after(async () => { await ex.close(); tmp.cleanup() })

const quiet = async (fn: () => Promise<void> | void): Promise<void> => {
  const orig = console.error
  console.error = () => {}
  try { await fn() } finally { console.error = orig }
}

describe('app log', () => {
  test('lines are appended in order with time and pid, in a folder that did not exist', async () => {
    const path = join(tmp.make(), 'deep', 'tether-app.log')
    await quiet(async () => {
      const log = createAppLog(path, ex, { pid: 42 })
      log('first')
      log('second')
      await log.flush()
    })
    const lines = readFileSync(path, 'utf8').trimEnd().split('\n')
    assert.equal(lines.length, 2)
    assert.match(lines[0]!, /^\d{4}-\d\d-\d\dT[\d:.]+Z \[42\] first$/)
    assert.match(lines[1]!, / \[42\] second$/)
  })

  test('a file past the limit is rotated to .1 before the first line', async () => {
    const path = join(tmp.make(), 'tether-app.log')
    writeFileSync(path, 'x'.repeat(LOG_MAX_BYTES + 10))
    await quiet(async () => {
      const log = createAppLog(path, ex)
      log('fresh')
      await log.flush()
    })
    assert.equal(readFileSync(`${path}.1`, 'utf8').length, LOG_MAX_BYTES + 10)
    assert.match(readFileSync(path, 'utf8'), /fresh\n$/)
    assert.equal(readFileSync(path, 'utf8').split('\n').length, 2)
  })

  test('emergencySync writes what is still in memory with the injected writer', async () => {
    const path = join(tmp.make(), 'tether-app.log')
    await quiet(async () => {
      const log = createAppLog(path, ex, { emergency: (p, t) => appendFileSync(p, t) })
      log('before the exit') // the rotation check has not even run yet: the line is only in memory
      assert.equal(existsSync(path), false)
      log.emergencySync()
      await log.flush()
    })
    assert.match(readFileSync(path, 'utf8'), /before the exit\n$/)
    assert.equal(readFileSync(path, 'utf8').split('\n').length, 2, 'written once')
  })

  test('console.error throwing EPIPE does not throw out of the log and the line still reaches the file', async () => {
    const path = join(tmp.make(), 'tether-app.log')
    const orig = console.error
    console.error = () => { throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }) }
    try {
      const log = createAppLog(path, ex, { pid: 7 })
      assert.doesNotThrow(() => { log('x') })
      await log.flush()
    } finally { console.error = orig }
    assert.match(readFileSync(path, 'utf8'), / \[7\] x\n/)
  })

  test('a console whose write throws EPIPE does not throw and the line still reaches the file', async () => {
    const path = join(tmp.make(), 'tether-app.log')
    let calls = 0
    const consoleError = (): void => { calls++; throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }) }
    const log = createAppLog(path, ex, { pid: 7, consoleError })
    assert.doesNotThrow(() => { log('one'); log('two') })
    await log.flush()
    const text = readFileSync(path, 'utf8')
    assert.match(text, / \[7\] one\n/)
    assert.match(text, / \[7\] two\n/)
    assert.match(text, /stderr fechado \(.*EPIPE/)
    assert.equal(calls, 1, 'after the first EPIPE the console is not written again')
  })

  test('installStdioGuard swallows EPIPE on the stream, logs once and stops console writes; other errors still surface', async () => {
    const path = join(tmp.make(), 'tether-app.log')
    const written: string[] = []
    const log = createAppLog(path, ex, { pid: 8, consoleError: m => { written.push(m) } })
    const stream = new EventEmitter()
    installStdioGuard(log, [stream as unknown as NodeJS.WriteStream])
    assert.doesNotThrow(() => { stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })); stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })) })
    log('after')
    await log.flush()
    const text = readFileSync(path, 'utf8')
    assert.equal(text.split('stderr fechado').length, 2, 'one line about the closed pipe')
    assert.match(text, / after\n/)
    assert.deepEqual(written, [])
    assert.throws(() => stream.emit('error', Object.assign(new Error('boom'), { code: 'EIO' })), /boom/)
  })
})
