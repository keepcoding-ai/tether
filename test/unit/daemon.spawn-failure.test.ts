// The message of a failed spawn names the executable, where it resolved (or that PATH lacks it), the OS code and the next step.
import assert from 'node:assert/strict'
import { delimiter } from 'node:path'
import { describe, test } from 'node:test'
import { describeSpawnFailure, osCodeOf, resolveOnPath } from '../../src/daemon/spawn-failure.ts'

const win = { platform: 'win32' as const }

describe('spawn failure message', () => {
  test('a command missing from PATH says so, with the code and the next step', () => {
    const msg = describeSpawnFailure(
      { command: 'codex', args: [], cwd: 'C:/w', env: { PATH: ['C:/a', 'C:/b'].join(delimiter) } },
      new Error('File not found: '),
      { ...win, exists: (f) => f === 'C:/w' },
    )
    assert.match(msg, /não foi possível abrir codex/)
    assert.match(msg, /não achado no PATH \(2 pastas\)/)
    assert.match(msg, /erro do sistema: sem código/)
    assert.match(msg, /ponha a pasta dele no PATH do tetherd e reinicie o tetherd/)
  })

  test('a command found on PATH names the resolved file and the OS code of node-pty', () => {
    const exists = (f: string): boolean => f.replace(/\\/g, '/').toLowerCase() === 'c:/x/codex.exe' || f === 'C:/w'
    const msg = describeSpawnFailure(
      { command: 'codex', args: [], cwd: 'C:/w', env: { PATH: 'C:/x' } },
      new Error('Cannot create process, error code: 193'),
      { ...win, exists },
    )
    assert.match(msg, /resolvido em C:[\\/]x[\\/]codex\.exe/i)
    assert.match(msg, /erro do sistema: 193/)
    assert.match(msg, /confira permissão e arquitetura/)
  })

  test('a missing working folder or script is named before the PATH', () => {
    const noCwd = describeSpawnFailure({ command: 'node', args: [], cwd: 'C:/gone', env: { PATH: '' } }, new Error('x'), { ...win, exists: () => false })
    assert.match(noCwd, /pasta de trabalho C:\/gone não existe/)
    const noScript = describeSpawnFailure({ command: 'C:/n/node.exe', args: ['C:/s/codex.js'], env: {} }, new Error('x'), { ...win, exists: (f) => f === 'C:/n/node.exe' })
    assert.match(noScript, /o script C:\/s\/codex\.js não existe/)
  })

  test('osCodeOf reads code, errno or the node-pty text', () => {
    assert.equal(osCodeOf(Object.assign(new Error('x'), { code: 'ENOENT' })), 'ENOENT')
    assert.equal(osCodeOf(new Error('error code: 2')), '2')
    assert.equal(osCodeOf(new Error('nada')), undefined)
  })

  test('resolveOnPath tries PATHEXT on Windows', () => {
    const hit = resolveOnPath('codex', { PATH: 'C:/x', PATHEXT: '.EXE;.CMD' }, { ...win, exists: (f) => f.endsWith('codex.CMD') })
    assert.ok(hit?.endsWith('codex.CMD'))
  })
})
