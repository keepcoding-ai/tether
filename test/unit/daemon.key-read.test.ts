// A client uses a key only when the file itself is the user's and nobody else can read or write it. In a home open to other
// accounts, one of them could leave its own key at the path, take the pipe's name and be accepted: played here with a pipe that
// proves it holds the planted key. The keys the tether writes, and the ones its previous versions wrote, keep working: a host that
// outlived an update must be found again. Without a second account, "another principal" is an entry of the ACL (Everyone, Users),
// and a file owned by another account is one of Windows' own.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, openSync, closeSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, test } from 'node:test'
import { setAgentExecutor } from '../../src/agents/agent-exec.ts'
import { privateFileProblem } from '../../src/core/private-dir-core.ts'
import { readPrivateFile } from '../../src/core/private-file.ts'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import { encode, LineParser } from '../../src/daemon/ndjson.ts'
import { daemonProof, hostKeyPath, newNonce, pipeKeyPath, readKeyFile, type KeyScope } from '../../src/daemon/pipe-key.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { HostClient, HostRequestError } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.basics.ts'

const win = process.platform === 'win32'
const system32 = (exe: string): string => `${process.env.SystemRoot}\\System32\\${exe}`
const icacls = (...args: string[]): void => { execFileSync(system32('icacls.exe'), [...args, '/q'], { windowsHide: true }) }
const ME = win ? /"(S-1-[0-9-]+)"/.exec(execFileSync(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }))![1]! : ''
const EVERYONE = '*S-1-1-0'
const USERS = '*S-1-5-32-545'

const homes: string[] = []
const servers: Server[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r))
  for (const h of homes.splice(0)) await removeHome(h)
})

/** A home every account can write. */
function openHome(): string {
  const home = tempHome()
  homes.push(home)
  if (win) icacls(home, '/grant', `${EVERYONE}:(OI)(CI)(F)`)
  else chmodSync(home, 0o777)
  return home
}

/** A key as someone else would leave it: with what the open folder gives (elsewhere, readable by all). */
function plant(path: string): Buffer {
  const key = randomBytes(32)
  writeFileSync(path, key.toString('hex'))
  if (!win) chmodSync(path, 0o644)
  return key
}

/** The ACL the previous versions gave a key with icacls: protected, the user and SYSTEM. */
function restrictOldStyle(path: string): void {
  if (win) icacls(path, '/inheritance:r', '/grant:r', `*${ME}:(F)`, '*S-1-5-18:(F)')
  else chmodSync(path, 0o600)
}

/** Takes the pipe's name and proves it holds `key`; `proven` tells whether a client went on to prove itself. */
async function impostor(pipe: string, key: Buffer, scope: KeyScope): Promise<{ proven: boolean }> {
  const seen = { proven: false }
  const server = createServer((socket) => {
    const parser = new LineParser()
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.on('data', (chunk: string) => {
      for (const line of parser.push(chunk)) {
        const m = line.value as { t: string; id: number; nonce: string; proof?: string }
        if (m.t === 'auth') {
          const nonce = newNonce()
          socket.write(encode({ t: 'ok', id: m.id, auth: { nonce, proof: daemonProof(key, m.nonce, nonce, scope) } } as never))
        } else {
          seen.proven = m.proof !== undefined
          socket.destroy()
        }
      }
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(pipe, resolve))
  return seen
}

async function refusal(path: string): Promise<string> {
  const r = await readPrivateFile(path)
  assert.ok('refused' in r, `not refused: ${Object.keys(r).join()}`)
  return r.refused
}

describe('a key another account could have planted or read', () => {
  test('the client refuses the tetherd that proves it holds a planted key, and says why without the key', async () => {
    const home = openHome()
    const pipe = uniquePipe(home)
    const key = plant(pipeKeyPath(home))
    const seen = await impostor(pipe, key, 'tetherd')
    await assert.rejects(DaemonClient.open(pipe, 'test', { home }), (e: Error) => {
      assert.ok(e instanceof DaemonError && e.code === 'auth-failed', String(e))
      assert.match(e.message, /recusei a chave em .*tetherd\.key: o arquivo está aberto a outras contas/)
      assert.ok(!e.message.includes(key.toString('hex')))
      return true
    })
    assert.equal(seen.proven, false, 'the client proved nothing to it')
  })

  test('the same for a host; tryOpen, which never throws, tells its log', async () => {
    const home = openHome()
    const pipe = uniquePipe(home)
    const seen = await impostor(pipe, plant(hostKeyPath(home, pipe)), 'tether-host')
    await assert.rejects(HostClient.open(pipe, 5_000, { home }), (e: Error) => e instanceof HostRequestError && e.code === 'auth-failed' && /recusei a chave/.test(e.message))
    const said: string[] = []
    assert.equal(await HostClient.tryOpen(pipe, 5_000, { home, log: (m) => said.push(m) }), undefined)
    assert.match(said.join(), /recusei a chave/)
    assert.equal(seen.proven, false)
  })

  test('one entry for another account is enough, to read or to write, in a file otherwise private', { skip: !win && 'Windows ACLs' }, async () => {
    const home = openHome()
    for (const right of ['R', 'W']) {
      const path = join(home, `${right}.key`)
      plant(path)
      restrictOldStyle(path)
      assert.ok(await readKeyFile(path))
      icacls(path, '/grant', `${USERS}:(${right})`)
      assert.match(await refusal(path), /aberto a outras contas \(Usuários\)/)
      await assert.rejects(readKeyFile(path), /recusei a chave/)
    }
  })

  test('a file of another owner is refused, whatever its entries', { skip: !win && 'needs a second uid' }, async () => {
    assert.match(await refusal(join(process.env.SystemRoot!, 'win.ini')), /o dono do arquivo é outra conta/)
  })

  test('a file someone still holds open to write is refused; one let go meanwhile is read', { skip: !win && 'Windows share modes' }, async () => {
    const path = join(openHome(), 'k.key')
    plant(path)
    const fd = openSync(path, 'r+') // opened while the folder's entries let anyone: the handle outlives the restriction
    try {
      restrictOldStyle(path)
      assert.match(await refusal(path), /aberto e pode escrever/)
      setTimeout(() => closeSync(fd), 200)
      assert.ok(await readKeyFile(path))
    } catch (e) {
      try { closeSync(fd) } catch { /* let go already */ }
      throw e
    }
  })

  test('elsewhere, any bit for group or others refuses', { skip: win && 'POSIX modes' }, async () => {
    const path = join(openHome(), 'k.key')
    plant(path)
    for (const mode of [0o640, 0o604, 0o620, 0o602]) {
      chmodSync(path, mode)
      assert.match(await refusal(path), /aberto a outras contas/)
    }
    chmodSync(path, 0o600)
    assert.ok(await readKeyFile(path))
  })

  test('a folder, a file too large and a check that cannot run are refused; a missing file is only missing', async () => {
    const home = openHome()
    mkdirSync(join(home, 'd'))
    await refusal(join(home, 'd'))
    writeFileSync(join(home, 'big'), 'x'.repeat(70_000))
    restrictOldStyle(join(home, 'big'))
    assert.match(await refusal(join(home, 'big')), /grande demais/)
    assert.deepEqual(await readPrivateFile(join(home, 'none')), { missing: true })
    assert.deepEqual(await readPrivateFile(join(home, 'none', 'none')), { missing: true })
    assert.equal(await readKeyFile(join(home, 'none')), undefined)
    const down = createExecutor({ mode: 'worker' })
    await down.close()
    setAgentExecutor(down)
    try { assert.match(await refusal(join(home, 'big')), /não consegui conferir/) } finally { setAgentExecutor(undefined) }
  })
})

describe('the keys the tether wrote keep working', () => {
  test('a key restricted by icacls, as the previous versions did, in a home open to everyone', async () => {
    const path = join(openHome(), 'k.key')
    const key = plant(path)
    restrictOldStyle(path)
    assert.ok((await readKeyFile(path))!.equals(key))
  })

  test('a key with only what a private folder gives it (the previous fallback)', { skip: !win && 'Windows ACLs' }, async () => {
    const home = tempHome()
    homes.push(home)
    icacls(home, '/inheritance:r', '/grant:r', `*${ME}:(OI)(CI)(F)`, '*S-1-5-18:(OI)(CI)(F)', '*S-1-5-32-544:(OI)(CI)(F)')
    const key = plant(join(home, 'k.key'))
    assert.ok((await readKeyFile(join(home, 'k.key')))!.equals(key))
  })

  test('a live host is found again with its new key, and with the same key as the previous versions left it', async () => {
    const home = openHome()
    const pipe = uniquePipe(home)
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
    await host.listen()
    try {
      (await HostClient.open(pipe, 5_000, { home })).close()
      const path = hostKeyPath(home, pipe)
      const text = readFileSync(path, 'utf8')
      unlinkSync(path)
      writeFileSync(path, text)
      restrictOldStyle(path)
      ;(await HostClient.open(pipe, 5_000, { home })).close()
    } finally {
      await host.close()
    }
  })

  test('the executor\'s worker, as tetherd runs it, reads the same', async () => {
    const path = join(openHome(), 'k.key')
    const key = plant(path)
    const ex = createExecutor({ mode: 'worker' })
    setAgentExecutor(ex)
    try {
      await assert.rejects(readKeyFile(path), /recusei a chave/)
      restrictOldStyle(path)
      assert.ok((await readKeyFile(path))!.equals(key))
    } finally {
      setAgentExecutor(undefined)
      await ex.close()
    }
  })
})

test('a process whose stderr goes nowhere reads a key and leaves with its own exit code', async () => {
  const url = (p: string): string => new URL(`../../src/${p}`, import.meta.url).href
  const script = `const { readPrivateFile } = await import(${JSON.stringify(url('core/private-file.ts'))})
    const r = await readPrivateFile(process.execPath); process.exit('refused' in r ? 7 : 1)`
  for (const stderr of ['ignore', 'pipe'] as const) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', stderr], windowsHide: true })
    child.stderr?.resume()
    assert.equal(await new Promise((r) => child.on('exit', r)), 7, `stderr: ${stderr}`)
  }
})

test('privateFileProblem: who may own the file and who may reach it', () => {
  const me = 'S-1-5-21-1-2-3-1001'
  const ok = (sddl: string, user = me): void => assert.equal(privateFileProblem(sddl, user), undefined, sddl)
  const no = (sddl: string, why: RegExp, user = me): void => assert.match(privateFileProblem(sddl, user) ?? 'accepted', why, sddl)
  ok(`O:${me}D:P(A;;FA;;;${me})(A;;FA;;;SY)`)
  ok(`O:${me}D:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;${me})`)
  ok(`O:BAD:P(A;;FA;;;${me})(A;;FA;;;SY)`) // an elevated process: its files belong to Administrators
  ok(`O:LAD:P(A;;FA;;;LA)(A;;FA;;;SY)`, 'S-1-5-21-1-2-3-500')
  no(`O:LAD:P(A;;FA;;;${me})`, /dono/)
  no(`O:S-1-5-21-1-2-3-1002D:P(A;;FA;;;${me})(A;;FA;;;SY)`, /dono do arquivo é outra conta \(S-1-5-21-1-2-3-1002\)/)
  no(`O:BUD:P(A;;FA;;;${me})`, /dono/)
  no(`O:${me}D:P(A;;FA;;;${me})(A;;FR;;;S-1-5-21-1-2-3-1002)`, /S-1-5-21-1-2-3-1002/)
  no(`O:${me}D:P(A;;FA;;;${me})(A;;FW;;;WD)`, /Todos/)
  no(`O:${me}D:NO_ACCESS_CONTROL`, /Todos/)
  no(`O:${me}D:P(XA;;FR;;;${me};(a == "b"))`, /Todos/)
  no(`D:P(A;;FA;;;${me})`, /não consegui ler/)
  no(`O:${me}D:P(A;;FA;;;${me})`, /SID/, 'alguém')
})
