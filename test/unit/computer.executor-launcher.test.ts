// The executor is chosen by system: executor.ps1 under PowerShell on Windows, the Swift binary on macOS, nothing elsewhere.
// Pure: the file system and the build are injected.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { MAC_EXECUTOR_BINARY, MAC_EXECUTOR_SOURCE, resolveExecutorFor, resolveMacExecutor } from '../../extensions/computer/executor-host.ts'
import { executorCommand, powershellArgs, swiftcArgs } from '../../extensions/computer/executor-launcher.ts'

const DIR = join('/work', 'extensions', 'computer')
const BIN = join(DIR, MAC_EXECUTOR_BINARY)
const SRC = join(DIR, MAC_EXECUTOR_SOURCE)

describe('computer executor command by system', () => {
  test('Windows runs executor.ps1 under Windows PowerShell', () => {
    assert.deepEqual(executorCommand('C:\\x\\executor.ps1', 'win32'), { cmd: 'powershell.exe', args: powershellArgs('C:\\x\\executor.ps1') })
  })
  test('macOS runs the binary itself, with no arguments', () => {
    assert.deepEqual(executorCommand(BIN, 'darwin'), { cmd: BIN, args: [] })
  })
  test('any other system is refused with the systems that work', () => {
    assert.throws(() => executorCommand('x', 'linux'), /Windows and macOS only \(this system is linux\)/)
  })
  test('the macOS build is swiftc through xcrun, optimized, into the given file', () => {
    assert.deepEqual(swiftcArgs(SRC, '/o/bin'), ['swiftc', '-O', '-swift-version', '5', '-o', '/o/bin', SRC])
  })
})

describe('computer executor lookup by system', () => {
  const files = (m: Record<string, number>) => async (p: string) => m[p]

  test('macOS: a binary newer than its source is used as is', async () => {
    let built = 0
    const p = await resolveMacExecutor({ dir: DIR, mtime: files({ [BIN]: 20, [SRC]: 10 }), build: async () => { built++ } })
    assert.equal(p, BIN)
    assert.equal(built, 0)
  })

  test('macOS: a missing or stale binary is built from the source', async () => {
    for (const m of [{ [SRC]: 10 }, { [BIN]: 5, [SRC]: 10 }]) {
      const calls: string[][] = []
      const p = await resolveMacExecutor({ dir: DIR, mtime: files(m), build: async (s, b) => { calls.push([s, b]) } })
      assert.equal(p, BIN)
      assert.deepEqual(calls, [[SRC, BIN]])
    }
  })

  test('macOS: without a way to build, a stale binary says how to build it', async () => {
    await assert.rejects(resolveMacExecutor({ dir: DIR, mtime: files({ [SRC]: 10 }) }), /not built: run npm run computer:mac:build/)
    await assert.rejects(resolveMacExecutor({ dir: '/nowhere', mtime: files({}) }), /macOS executor was not found/)
  })

  test('macOS: inside app.asar the prebuilt binary of app.asar.unpacked wins', async () => {
    const dir = join('/Apps', 'tether.app', 'Contents', 'Resources', 'app.asar', 'extensions', 'computer')
    const packed = join('/Apps', 'tether.app', 'Contents', 'Resources', 'app.asar.unpacked', 'extensions', 'computer', MAC_EXECUTOR_BINARY)
    assert.equal(await resolveMacExecutor({ dir, mtime: files({ [packed]: 1 }) }), packed)
  })

  test('the system picks the executor; other systems are refused', async () => {
    assert.match(await resolveExecutorFor('win32'), /executor[\\/]executor\.ps1$/)
    await assert.rejects(resolveExecutorFor('linux'), /Windows and macOS only/)
  })
})
