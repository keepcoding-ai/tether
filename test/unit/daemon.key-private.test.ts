// The pipe key must never sit where another account can read it. When the key file cannot be made private (the ACL call
// fails: simulated here with TETHER_TEST_KEY_ACL_FAIL=1), tetherd refuses to start with a message saying why. On Windows that holds in
// any home: one that reads as private may have been opened before, by someone who kept a handle. Elsewhere a home private to the
// user is accepted. The same for the hosts, and whoever launched a process that refused gets its reason.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, test } from 'node:test'
import { DaemonClient } from '../../src/daemon/client.ts'
import { folderIsPrivate, KeyNotPrivateError, PIPE_KEY_FILE, pipeKeyPath } from '../../src/daemon/pipe-key.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { refusalIn } from '../../src/daemon/start-refusal.ts'
import { HostClient } from '../../src/procd/client.ts'
import { PTYD_TARGET } from '../../src/ptyd/paths.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

/** A temp folder that other accounts can read: Windows, an extra Allow for BUILTIN\Users; elsewhere 0755. */
function openHome(): string {
  const home = tempHome()
  if (process.platform === 'win32') execFileSync('icacls.exe', [home, '/grant', '*S-1-5-32-545:(OI)(CI)(R)'], { windowsHide: true })
  else chmodSync(home, 0o755)
  return home
}

/** A temp folder only the user (and SYSTEM) can read: Windows, inheritance removed (a temp folder may carry other accounts). */
function privateHome(): string {
  const home = tempHome()
  if (process.platform === 'win32') {
    const sid = /"(S-1-[0-9-]+)"/.exec(execFileSync(`${process.env.SystemRoot}\\System32\\whoami.exe`, ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }))![1]!
    execFileSync('icacls.exe', [home, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)(F)`, '*S-1-5-18:(OI)(CI)(F)'], { windowsHide: true })
  } else chmodSync(home, 0o700)
  return home
}

const mySid = (): string => /"(S-1-[0-9-]+)"/.exec(execFileSync(`${process.env.SystemRoot}\\System32\\whoami.exe`, ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }))![1]!

/** Puts exactly this DACL on the folder, whatever icacls can or cannot write. */
function setDacl(dir: string, sddl: string): void {
  const koffi = createRequire(import.meta.url)('koffi') as { load(name: string): { func(signature: string): (...a: unknown[]) => unknown } }
  const advapi = koffi.load('advapi32.dll')
  const parse = advapi.func('int __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(str16 s, uint32_t rev, _Out_ void **sd, void *n)') // a Windows function name: secret-guard:allow
  const sd: unknown[] = [null]
  assert.ok(parse(sddl, 1, sd, null), sddl)
  assert.ok(advapi.func('int __stdcall SetFileSecurityW(str16 path, uint32_t what, void *sd)')(dir, 4, sd[0]), 'the DACL was set')
}

const answers =(pipe: string): Promise<boolean> => new Promise((resolve) => {
  const s = connect(pipe)
  s.once('connect', () => { s.destroy(); resolve(true) })
  s.once('error', () => resolve(false))
})

describe('key file that cannot be made private', () => {
  const homes: string[] = []
  afterEach(async () => {
    delete process.env.TETHER_TEST_KEY_ACL_FAIL
    for (const h of homes.splice(0)) await removeHome(h)
  })

  test('folderIsPrivate: a folder of the user and SYSTEM only is private; one opened to Users is not', async () => {
    const priv = privateHome()
    const open = openHome()
    homes.push(priv, open)
    assert.equal(await folderIsPrivate(priv), true)
    assert.equal(await folderIsPrivate(open), false)
  })

  // icacls writes neither of these; Windows and other programs do. Both let Everyone in, and both once counted as private.
  for (const [what, sddl] of [
    ['a conditional allow for Everyone', '(A;OICI;FA;;;<me>)(A;OICI;FA;;;SY)(XA;OICI;FA;;;WD;((1 == 1) && (2 == 2)))'],
    ['no DACL at all (what a volume without ACLs also reads as)', undefined],
  ] as const) {
    test(`the ACL fails and the home has ${what}: not private, tetherd refuses to start and writes no key`, { skip: process.platform !== 'win32' }, async () => {
      const home = tempHome()
      homes.push(home)
      setDacl(home, sddl === undefined ? 'D:NO_ACCESS_CONTROL' : `D:P${sddl.replace('<me>', mySid())}`)
      assert.equal(await folderIsPrivate(home), false)
      process.env.TETHER_TEST_KEY_ACL_FAIL = '1'
      await assert.rejects(startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0 }), (e: Error) => e instanceof KeyNotPrivateError && /recusei subir/.test(e.message))
      assert.deepEqual(readdirSync(home).filter((n) => n.startsWith(PIPE_KEY_FILE)), [], 'no key, no staged file')
    })
  }

  test('the ACL fails and the folder is not private: tetherd refuses to start, says why, serves nothing, writes no key', async () => {
    const home = openHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    process.env.TETHER_TEST_KEY_ACL_FAIL = '1'
    await assert.rejects(startDaemon({ home, pipe, memoryIntervalMs: 0 }), (e: Error) => e instanceof KeyNotPrivateError
      && /recusei subir/.test(e.message) && /TETHER_HOME/.test(e.message) && e.message.includes(home))
    assert.equal(await answers(pipe), false, 'nothing listens on the pipe')
    assert.equal(existsSync(pipeKeyPath(home)), false, 'no key was written')
    assert.deepEqual(readdirSync(home).filter((n) => n.startsWith(PIPE_KEY_FILE)), [], 'no staged key file is left behind')
  })

  test('Windows: the private file fails in a home that IS private: tetherd refuses all the same, says why, writes no key', { skip: process.platform !== 'win32' }, async () => {
    const home = privateHome()
    homes.push(home)
    assert.equal(await folderIsPrivate(home), true)
    const pipe = uniquePipe(home)
    process.env.TETHER_TEST_KEY_ACL_FAIL = '1'
    await assert.rejects(startDaemon({ home, pipe, memoryIntervalMs: 0 }), (e: Error) => e instanceof KeyNotPrivateError
      && /falha simulada/.test(e.message) && /recusei subir/.test(e.message) && e.message.includes(pipeKeyPath(home)))
    assert.equal(await answers(pipe), false, 'nothing listens on the pipe')
    assert.deepEqual(readdirSync(home).filter((n) => n.startsWith(PIPE_KEY_FILE)), [], 'no key, no staged file')
  })

  test('Windows: without koffi the real tetherd, tether-procd and tether-ptyd refuse, and their launcher gets the reason', { skip: process.platform !== 'win32' }, async () => {
    const home = privateHome()
    homes.push(home)
    const hook = join(home, 'no-koffi.mjs')
    writeFileSync(hook, "import { registerHooks } from 'node:module'\nregisterHooks({ resolve(s, c, n) { if (s === 'koffi') throw new Error('koffi ausente (teste)'); return n(s, c) } })\n")
    const pipe = uniquePipe(home)
    // Nothing of a tether this test may be running inside: only this home and this pipe.
    const env = Object.fromEntries(Object.entries(process.env).filter(([n]) => !n.startsWith('TETHER_')))
    env.NODE_OPTIONS = `--import=${pathToFileURL(hook).href}`
    const refused = (who: RegExp) => (e: Error): boolean => {
      assert.match(e.message, who)
      assert.match(e.message, /recusou subir: .*o koffi não carregou: koffi ausente \(teste\).*recusei subir/)
      return true
    }
    await assert.rejects(DaemonClient.connect({ home, pipe, env, startTimeoutMs: 60_000 }), refused(/^o tetherd /))
    const launch = (p: string) => ({ home, pipe: p, node: process.execPath, env })
    await assert.rejects(HostClient.ensure(launch(`${pipe}-procd`), 60_000), refused(/tether-procd/))
    await assert.rejects(HostClient.ensure(launch(`${pipe}-ptyd`), 60_000, PTYD_TARGET), refused(/tether-ptyd/))
    assert.deepEqual(readdirSync(home).filter((n) => n.endsWith('.key') || n.endsWith('.new')), [], 'no key, no staged file')
  })

  test('refusalIn: the last refusal of that pid since the launch; an older one, another pid and a lost race do not count', () => {
    const at = Date.parse('2026-01-02T00:00:00.000Z')
    const line = (day: number, pid: number, text: string): string => `2026-01-0${day}T00:00:01.000Z [${pid}] ${text}\n`
    assert.equal(refusalIn(line(2, 7, 'cannot start: sem chave'), 7, at), 'sem chave')
    assert.equal(refusalIn(line(2, 7, 'cannot listen on \\\\.\\pipe\\x: sem chave; leaving') + line(2, 8, 'started'), 7, at), 'sem chave')
    assert.equal(refusalIn(line(1, 7, 'cannot start: velha'), 7, at), undefined)
    assert.equal(refusalIn(line(2, 8, 'cannot start: de outro'), 7, at), undefined)
    assert.equal(refusalIn(line(2, 7, 'cannot listen on x: listen EADDRINUSE: address already in use x; leaving'), 7, at), undefined)
  })

  test('refusalIn: a line of a time still to come, or without the fixed start, does not count', () => {
    const since = Date.parse('2026-01-02T00:00:00.000Z')
    const now = since + 10_000
    assert.equal(refusalIn('2026-01-02T00:00:05.000Z [7] cannot start: agora', 7, since, now), 'agora')
    assert.equal(refusalIn('2026-01-02T00:00:11.000Z [7] cannot start: do futuro', 7, since, now), undefined)
    assert.equal(refusalIn('not a date at all, really [7] cannot start: x', 7, since, now), undefined)
    assert.equal(refusalIn('2026-01-02T00:00:05.000Z said: 2026-01-02T00:00:05.000Z [7] cannot start: citada', 7, since, now), undefined)
  })

  test('refusalIn: a huge line of spaces costs nothing, whoever wrote it', () => {
    const since = Date.parse('2026-01-02T00:00:00.000Z')
    const spaces = ' '.repeat(64_000)
    const t0 = performance.now()
    for (const pid of [7, 8]) refusalIn(`2026-01-02T00:00:05.000Z [${pid}] cannot start: a${spaces}b`, 7, since)
    refusalIn(`2026-01-02T00:00:05.000Z [7] cannot listen on${spaces}x`, 7, since)
    assert.ok(performance.now() - t0 < 200, `${Math.round(performance.now() - t0)} ms`)
  })

  test('refusalIn: the reason comes out without control characters and at most 500 long', () => {
    const since = Date.parse('2026-01-02T00:00:00.000Z')
    const reason = (text: string): string | undefined => refusalIn(`2026-01-02T00:00:05.000Z [7] cannot start: ${text}`, 7, since)
    assert.equal(reason('sem\u001b[31m chave\u0007\u202e fim\r'), 'sem [31m chave fim')
    assert.equal(reason('a'.repeat(500)), 'a'.repeat(500))
    assert.equal(reason('a'.repeat(9_000)), `${'a'.repeat(499)}…`)
  })

  test('elsewhere than Windows: the check fails but the folder is private to the user: the key is written there, tetherd serves, and it is logged', { skip: process.platform === 'win32' }, async () => {
    const home = privateHome()
    homes.push(home)
    process.env.TETHER_TEST_KEY_ACL_FAIL = '1'
    const logs: string[] = []
    const daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, log: (m) => logs.push(m) })
    try {
      assert.ok(logs.some((l) => /could not restrict .* the folder .* is private to the user/.test(l)), logs.join('\n'))
      const c = await DaemonClient.open(daemon.pipe, 'test', { home })
      c.close()
    } finally {
      await daemon.close()
    }
  })
})
