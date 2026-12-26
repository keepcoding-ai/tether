// `api.io.holders`: who has a file open and what those processes spent. The pure half with made-up tables, and the real query
// (Windows only) over processes this test starts, hidden, and ends itself.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import type { FileHolders, HolderProcess } from '../../src/daemon/ext-api.ts'
import { createExecutorIo, fsIo } from '../../src/daemon/ext-io.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { joinHolders, parseHolders, type HolderRow, type HoldersSample } from '../../src/exec/file-holders.ts'
import { createFileHolders, HOLDERS_SCRIPT } from '../../src/exec/ops-holders.ts'
import { claim, killOwned, type Owned } from '../kill.ts'

const row = (pid: number, ppid: number, born: number): HolderRow => ({ pid, ppid, born, cpuMs: pid * 10, writes: pid, name: `p${pid}.exe` })
const pids = (r: FileHolders | undefined): number[] => {
  assert.ok(r && 'processes' in r, `expected processes, got ${JSON.stringify(r)}`)
  return r.processes.map((p) => p.pid)
}
const join1 = (held: { pid: number; born: number }[], table: HolderRow[], own: number[] = []): number[] => pids(joinHolders({ files: [{ held }], table }, new Set(own))[0])

describe('holders: the pure half', () => {
  test('holders and their descendants, once each, by pid, with what they spent', () => {
    const table = [row(30, 20, 300), row(20, 10, 200), row(10, 1, 100), row(40, 1, 100)]
    assert.deepEqual(joinHolders({ files: [{ held: [{ pid: 20, born: 200 }, { pid: 10, born: 100 }] }, { held: [] }, { unread: 'missing' }], table }, new Set()), [
      { processes: [10, 20, 30].map((pid) => ({ pid, name: `p${pid}.exe`, bornAt: new Date(pid * 10).toISOString(), cpuMs: pid * 10, writes: pid })) },
      { processes: [] },
      { unread: 'missing' },
    ])
  })

  test('a reused pid is not family: a child born before its parent, a holder born at another time', () => {
    assert.deepEqual(join1([{ pid: 10, born: 100 }], [row(10, 1, 100), row(20, 10, 50), row(30, 10, 100)]), [10, 30])
    assert.deepEqual(join1([{ pid: 10, born: 100 }], [row(10, 1, 900), row(20, 10, 950)]), [])
    assert.deepEqual(join1([{ pid: 10, born: 100 }], [row(10, 1, 101)]), [10], 'the two reads may round one ms apart')
  })

  test('a cycle of parents ends', () => {
    assert.deepEqual(join1([{ pid: 10, born: 100 }], [row(10, 20, 100), row(20, 10, 100), row(30, 30, 100)]), [10, 20])
  })

  test('a holder gone before the table was read is left out', () => {
    assert.deepEqual(join1([{ pid: 10, born: 100 }, { pid: 20, born: 100 }], [row(20, 1, 100)]), [20])
  })

  test('the service never counts, as holder or below one, nor does what it started', () => {
    const table = [row(10, 1, 100), row(20, 10, 200), row(30, 20, 300)]
    assert.deepEqual(join1([{ pid: 20, born: 200 }], table, [20]), [])
    assert.deepEqual(join1([{ pid: 10, born: 100 }, { pid: 20, born: 200 }], table, [20]), [10])
  })

  test('the output: FILETIME to ms, names with spaces, and a truncated answer refused', () => {
    const born = 116_444_736_000_000_000n + 1_234_567n // 123.4567 ms after the epoch
    const out = `f 10:${born} 20:${born}\r\nf\r\nf missing\r\nf failed\r\np 10 1 ${born} 25000 7 My App.exe\r\n`
    assert.deepEqual(parseHolders(`${out}end\r\n`, 4), {
      files: [{ held: [{ pid: 10, born: 123 }, { pid: 20, born: 123 }] }, { held: [] }, { unread: 'missing' }, { unread: 'failed' }],
      table: [{ pid: 10, ppid: 1, born: 123, cpuMs: 2, writes: 7, name: 'My App.exe' }],
    })
    assert.throws(() => parseHolders(out, 4))
    assert.throws(() => parseHolders(`${out}end\r\n`, 5))
  })
})

describe('holders: the operation around the query', () => {
  const empty = (files: readonly string[]): { sample: HoldersSample; own: number } => ({ sample: { files: files.map(() => ({ held: [] })), table: [] }, own: 1 })

  test('one query at a time, in order; one that fails does not stop the next', async () => {
    let running = 0
    let most = 0
    const seen: string[] = []
    const holders = createFileHolders({ timeoutMs: 1000, ownPids: () => [], platform: 'win32', query: async (files) => {
      most = Math.max(most, ++running)
      seen.push(files[0]!)
      await new Promise((r) => setTimeout(r, 5))
      running--
      if (files[0] === 'b') throw new Error('boom C:\\secret')
      return empty(files)
    } })
    const all = await Promise.all([holders(['a']), holders(['b', 'b2']), holders(['c'])])
    assert.deepEqual(all, [[{ processes: [] }], [{ unread: 'failed' }, { unread: 'failed' }], [{ processes: [] }]])
    assert.equal(most, 1)
    assert.deepEqual(seen, ['a', 'b', 'c'])
  })

  test('100 files at most; none asks nothing; elsewhere than Windows every file is unsupported', async () => {
    let asked = 0
    const query = async (files: readonly string[]): Promise<{ sample: HoldersSample; own: number }> => { asked++; return empty(files) }
    const holders = createFileHolders({ timeoutMs: 1000, ownPids: () => [], platform: 'win32', query })
    assert.deepEqual(await holders([]), [])
    await assert.rejects(holders(Array(101).fill('x')), { code: 'EINVAL', message: /101.*100/ })
    await assert.rejects(fsIo.holders(Array(101).fill('x')), { code: 'EINVAL' })
    assert.equal(asked, 0)
    assert.equal((await holders(Array(100).fill('x'))).length, 100)
    const elsewhere = createFileHolders({ timeoutMs: 1000, ownPids: () => [], platform: 'linux', query })
    assert.deepEqual(await elsewhere(['a', 'b']), [{ unread: 'unsupported' }, { unread: 'unsupported' }])
    assert.deepEqual(await fsIo.holders(['a']), [{ unread: 'unsupported' }])
    assert.equal(asked, 1)
  })

  test('the script only reads: the four reading functions of the Restart Manager and nothing that ends a process', () => {
    const imported = [...HOLDERS_SCRIPT.matchAll(/\bextern\s+\w+\s+(\w+)\s*\(/g)].map((m) => m[1]!).sort()
    assert.deepEqual(imported, ['RmEndSession', 'RmGetList', 'RmRegisterResources', 'RmStartSession'])
    assert.equal(HOLDERS_SCRIPT.match(/DllImport\(/g)!.length, 4)
    assert.deepEqual([...new Set(HOLDERS_SCRIPT.match(/\bRm[A-Z]\w*/g))].sort(), imported)
    assert.doesNotMatch(HOLDERS_SCRIPT, /Shutdown|RmRestart|OpenProcess|Terminate|Stop-Process|taskkill|\.Kill|CommandLine|Invoke-|Start-Process/i)
  })
})

describe('holders: real processes', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'tether-holders-'))
  const executor = createExecutor({ mode: 'worker' })
  const io = createExecutorIo(executor)
  const owned: Owned[] = []
  after(async () => {
    for (const p of owned) await killOwned(p, { tree: true })
    await executor.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  /** A hidden node that opens `file` to append (as `fd`), runs `body` and says what `body` left in `said`. */
  async function holder(file: string, body = ''): Promise<{ pid: number; said: string }> {
    const code = `const fs=require('fs');const fd=fs.openSync(process.argv[1],'a');let said='ok';${body};setInterval(()=>{},1000);setTimeout(()=>process.exit(),120000);console.log(said)`
    const child: ChildProcess = spawn(process.execPath, ['-e', code, file], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
    const said = await new Promise<string>((res, rej) => { child.stdout!.once('data', (d) => res(String(d).trim())); child.once('exit', () => rej(new Error('the holder died'))) })
    owned.push(await claim(child.pid!, { cmdIncludes: dir, what: 'holder' }))
    return { pid: child.pid!, said }
  }
  const made = (name: string): string => { const p = join(dir, name); writeFileSync(p, ''); return p }
  const find = (r: FileHolders | undefined, pid: number): HolderProcess => {
    const p = r && 'processes' in r ? r.processes.find((x) => x.pid === pid) : undefined
    assert.ok(p, `pid ${pid} not in ${JSON.stringify(r)}`)
    return p
  }

  test('a sleeper, a worker, a grandchild without the file, a free file, a missing one: one call, twice', async () => {
    const files = [made('quiet.log'), made('busy.log'), made('free.log'), join(dir, 'nowhere.log')]
    const quiet = await holder(files[0]!, "said=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},120000)'],{windowsHide:true,stdio:'ignore'}).pid")
    const busy = await holder(files[1]!, "setInterval(()=>{const t=Date.now();while(Date.now()-t<40);fs.writeSync(fd,'x')},50)")
    const grandchild = Number(quiet.said)

    const first = await io.holders(files)
    await new Promise((r) => setTimeout(r, 500))
    const second = await io.holders(files)

    // Windows may give a console child a conhost.exe of its own: a descendant like any other.
    const family = 'processes' in first[0]! ? first[0].processes.filter((p) => p.name.toLowerCase() !== 'conhost.exe') : []
    assert.deepEqual(family.map((p) => p.pid), [quiet.pid, grandchild].sort((a, b) => a - b), JSON.stringify(first[0]))
    assert.deepEqual(pids(first[1]), [busy.pid])
    assert.deepEqual(first.slice(2), [{ processes: [] }, { unread: 'missing' }])

    const [q1, q2, b1, b2] = [find(first[0], quiet.pid), find(second[0], quiet.pid), find(first[1], busy.pid), find(second[1], busy.pid)]
    assert.equal(q1.name.toLowerCase(), 'node.exe')
    assert.equal(q1.bornAt, q2.bornAt)
    const age = Date.now() - Date.parse(q1.bornAt)
    assert.ok(age > 0 && age < 120_000, `born ${q1.bornAt}`)
    assert.ok(b2.cpuMs - b1.cpuMs >= 150, `the worker spent ${b2.cpuMs - b1.cpuMs} ms`)
    assert.ok(q2.cpuMs - q1.cpuMs < 100, `the sleeper spent ${q2.cpuMs - q1.cpuMs} ms`)
    assert.ok(b2.writes > b1.writes, 'the worker wrote')
  })

  test('a hostile name is only a name', async () => {
    const before = readdirSync(dir)
    const file = made("saída do João's $(New-Item pwned.txt) `$x; 日本.log")
    const { pid } = await holder(file)
    assert.deepEqual(pids((await io.holders([file]))[0]), [pid])
    assert.equal(readdirSync(dir).length, before.length + 1)
    assert.ok(!existsSync('pwned.txt'))
  })

  test('the service itself holding the file does not count', async () => {
    const file = made('mine.log')
    const fd = openSync(file, 'a')
    try { assert.deepEqual(await io.holders([file]), [{ processes: [] }]) } finally { closeSync(fd) }
  })
})
