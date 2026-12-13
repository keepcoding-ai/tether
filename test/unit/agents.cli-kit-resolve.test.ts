// Agent CLI kit, the resolver: an agent CLI found for a spawn without a shell on every platform (npm shim as node + script,
// Scoop shim to its target, plain binary, msys PATH from Git Bash), with fake disks (no real PATH is read).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cliCommandText, npmShimScript, pathDirs, resolveCliCommand, scoopShimTarget } from '../../src/agents/cli-kit/index.ts'
import { createExecutor } from '../../src/exec/executor.ts'

const disk = (files: Record<string, string>) => {
  const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()
  const map = new Map(Object.entries(files).map(([k, v]) => [norm(k), v]))
  return {
    exists: async (p: string) => map.has(norm(p)),
    readText: async (p: string) => map.get(norm(p)),
  }
}
const win = (files: Record<string, string>) => ({ platform: 'win32' as const, home: 'C:\\Users\\u', ...disk(files) })

const NPM_SHIM = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%_prog%"  "%dp0%\\node_modules\\codewhale\\bin\\codewhale.js" %*\r\n'

describe('cli-kit resolver, Windows', () => {
  test('npm shim: node beside the shim runs the script the shim names', async () => {
    const npm = 'C:\\Users\\u\\AppData\\Roaming\\npm'
    const c = await resolveCliCommand({ name: 'codewhale' }, { PATH: `C:\\bin;${npm}` }, win({
      [`${npm}\\codewhale.cmd`]: NPM_SHIM,
      [`${npm}\\node_modules\\codewhale\\bin\\codewhale.js`]: '',
      [`${npm}\\node.exe`]: '',
      'C:\\bin\\codewhale.exe': '',
    }))
    assert.equal(c.via, 'npm-shim')
    assert.equal(c.command, `${npm}\\node.exe`)
    assert.deepEqual(c.prefix, [`${npm}\\node_modules\\codewhale\\bin\\codewhale.js`])
    assert.equal(c.found, true)
  })

  test('npm shim with a declared script and no node beside it: plain `node`', async () => {
    const c = await resolveCliCommand({ name: 'codex', npmScript: 'node_modules/@openai/codex/bin/codex.js' }, { Path: 'D:\\npm' }, win({
      'D:\\npm\\codex.cmd': 'anything',
      'D:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js': '',
    }))
    assert.equal(c.command, 'node')
    assert.equal(c.via, 'npm-shim')
  })

  test('Scoop shim on PATH becomes its target with the fixed args', async () => {
    const shims = 'C:\\Users\\u\\scoop\\shims'
    const c = await resolveCliCommand({ name: 'opencode' }, { PATH: shims }, win({
      [`${shims}\\opencode.exe`]: '',
      [`${shims}\\opencode.shim`]: 'path = "C:\\Users\\u\\scoop\\apps\\opencode\\current\\opencode.exe"\nargs = --print-logs "a b"\n',
      'C:\\Users\\u\\scoop\\apps\\opencode\\current\\opencode.exe': '',
    }))
    assert.equal(c.via, 'scoop')
    assert.equal(c.command, 'C:\\Users\\u\\scoop\\apps\\opencode\\current\\opencode.exe')
    assert.deepEqual(c.prefix, ['--print-logs', 'a b'])
  })

  test('Scoop shims folder is searched even off PATH ($SCOOP wins over ~/scoop)', async () => {
    const c = await resolveCliCommand({ name: 'omp' }, { PATH: 'C:\\x', SCOOP: 'E:\\scoop' }, win({ 'E:\\scoop\\shims\\omp.exe': '' }))
    assert.equal(c.command, 'E:\\scoop\\shims\\omp.exe')
    assert.equal(c.via, 'binary')
  })

  test('plain .exe, then a non-npm .cmd, then nothing', async () => {
    assert.equal((await resolveCliCommand({ name: 'w' }, { PATH: 'C:\\a;C:\\b' }, win({ 'C:\\b\\w.exe': '', 'C:\\a\\w.cmd': '@echo off' }))).command, 'C:\\b\\w.exe')
    const cmd = await resolveCliCommand({ name: 'w' }, { PATH: 'C:\\a' }, win({ 'C:\\a\\w.cmd': '@echo off' }))
    assert.deepEqual([cmd.command, cmd.via], ['C:\\a\\w.cmd', 'cmd'])
    assert.deepEqual(await resolveCliCommand({ name: 'w' }, { PATH: 'C:\\a' }, win({})), { command: 'w', prefix: [], found: false, via: 'none' })
  })

  test('an extensionless script (a Git Bash launcher) is never picked on Windows', async () => {
    const c = await resolveCliCommand({ name: 'w' }, { PATH: 'C:\\a' }, win({ 'C:\\a\\w': '#!/bin/sh' }))
    assert.equal(c.found, false)
  })

  test('msys PATH (Git Bash) and msys override are read as Windows paths', async () => {
    assert.deepEqual(pathDirs({ PATH: '/c/Users/u/bin:/usr/bin' }, 'win32'), ['C:/Users/u/bin', '/usr/bin'])
    assert.deepEqual(pathDirs({ PATH: 'C:\\a;/d/x' }, 'win32'), ['C:\\a', 'D:/x'])
    const c = await resolveCliCommand({ name: 'w' }, { PATH: '/c/tools' }, win({ 'C:/tools/w.exe': '' }))
    assert.equal(c.found, true)
    const o = await resolveCliCommand({ name: 'w', overrideVar: 'TETHER_W_CMD' }, { TETHER_W_CMD: '/c/n/node.exe "/c/w x/cli.js"' }, win({}))
    assert.deepEqual([o.command, o.prefix, o.via], ['C:/n/node.exe', ['/c/w x/cli.js'], 'override'])
  })
})

describe('cli-kit resolver, macOS/Linux', () => {
  test('absolute PATH dirs first, relative ones skipped, then the usual install dirs and extraDirs', async () => {
    const posix = (files: Record<string, string>) => ({ platform: 'linux' as const, home: '/home/u', ...disk(files) })
    assert.equal((await resolveCliCommand({ name: 'w' }, { PATH: 'rel:/usr/bin' }, posix({ 'rel/w': '', '/usr/bin/w': '' }))).command, '/usr/bin/w')
    assert.equal((await resolveCliCommand({ name: 'w' }, { PATH: '/x' }, posix({ '/home/u/.local/bin/w': '' }))).command, '/home/u/.local/bin/w')
    assert.equal((await resolveCliCommand({ name: 'w', extraDirs: ['/home/u/.cargo/bin'] }, { PATH: '' }, posix({ '/home/u/.cargo/bin/w': '' }))).command, '/home/u/.cargo/bin/w')
    assert.equal((await resolveCliCommand({ name: 'w' }, { PATH: '' }, posix({}))).found, false)
  })
})

describe('cli-kit resolver, pieces', () => {
  test('npm shim script, old and new forms', () => {
    assert.equal(npmShimScript(NPM_SHIM), 'node_modules/codewhale/bin/codewhale.js')
    assert.equal(npmShimScript('"%~dp0\\node_modules\\x\\cli.mjs" %*'), 'node_modules/x/cli.mjs')
    assert.equal(npmShimScript('@echo off'), undefined)
  })

  test('scoop shim without args, and an unreadable one', () => {
    assert.deepEqual(scoopShimTarget('path = C:\\a\\b.exe\n'), { command: 'C:\\a\\b.exe', args: [] })
    assert.equal(scoopShimTarget('nothing'), undefined)
  })

  test('command text quotes what has spaces', () => {
    assert.equal(cliCommandText({ command: 'node', prefix: ['C:/a b/cli.js'] }), 'node "C:/a b/cli.js"')
  })

  test('default deps go through the executor (a real npm layout on disk)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clikit-'))
    mkdirSync(join(dir, 'node_modules', 'w', 'bin'), { recursive: true })
    writeFileSync(join(dir, 'node_modules', 'w', 'bin', 'w.js'), '')
    writeFileSync(join(dir, 'w.cmd'), '"%dp0%\\node_modules\\w\\bin\\w.js" %*')
    writeFileSync(join(dir, 'w'), '')
    const exec = createExecutor({ mode: 'inline' })
    const c = await resolveCliCommand({ name: 'w' }, { PATH: dir }, {}, exec)
    assert.equal(c.found, true)
    if (process.platform === 'win32') assert.deepEqual([c.via, c.prefix], ['npm-shim', [join(dir, 'node_modules', 'w', 'bin', 'w.js')]])
    else assert.equal(c.command, join(dir, 'w'))
  })
})
