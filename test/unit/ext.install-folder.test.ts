// What the folder of the extensions from outside (src/core/extension-install.ts) never loses: a build that was installed goes to
// the trash or stays, whatever falls in the middle; and what a copy takes from the person's folder. Real disk; the trash is a folder.
import { after, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { EXTENSIONS_DIR } from '../../app/shared/installed-extensions.ts'
import { ExtensionFolder, STAGING_DIR, type StagedExtension } from '../../src/core/extension-install.ts'
import { Executor } from '../../src/exec/executor.ts'

const base = mkdtempSync(join(tmpdir(), 'tether-ext-folder-'))
const exec = new Executor({ mode: 'inline' })
after(async () => { await exec.close(); rmSync(base, { recursive: true, force: true }) })
let dirs = 0
const newDir = (): string => { const d = join(base, `d${dirs++}`); mkdirSync(d); return d }
const WINDOWS = process.platform === 'win32'

function source(version = '1.0.0', dir = newDir()): string {
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'probe', version, displayName: 'Sonda', hosts: ['main'], engines: { tether: '^1.0' }, access: ['lê as notas'] }))
  writeFileSync(join(dir, 'main.js'), 'export function activate() {}')
  return dir
}

function setup(run: Pick<Executor, 'run'> = exec) {
  const home = newDir()
  const state = { refuse: false, trashed: [] as string[], lines: [] as string[] }
  const folder = new ExtensionFolder({
    home, exec: run, taken: new Set(['note']), log: m => { state.lines.push(m) },
    trash: async path => {
      if (state.refuse) throw new Error('recusado')
      const to = join(newDir(), 'lixeira')
      renameSync(path, to)
      state.trashed.push(to)
    },
  })
  const at = (...path: string[]): string => join(home, EXTENSIONS_DIR, ...path)
  const stage = async (from: string): Promise<StagedExtension> => {
    const r = await folder.stage(from)
    assert.ok('staged' in r, JSON.stringify(r))
    return r.staged
  }
  const put = async (from: string, over?: string): Promise<string> => (await folder.install(await stage(from), over)).digest
  const staging = (): string[] => (existsSync(at(STAGING_DIR)) ? readdirSync(at(STAGING_DIR)) : [])
  return { home, folder, state, at, stage, put, staging }
}
const text = (...path: string[]): string => readFileSync(join(...path), 'utf8')

/** Installed, changed by the person, and fallen between putting it aside and moving the new copy in. */
async function fallen() {
  const t = setup()
  const digest = await t.put(source())
  writeFileSync(t.at('probe', digest, 'main.js'), 'minha mudança')
  writeFileSync(t.at('probe', digest, 'anotações.txt'), 'só aqui')
  const copy = await t.stage(source())
  const aside = t.at(STAGING_DIR, `${copy.token}-old`, 'probe', digest)
  mkdirSync(dirname(aside), { recursive: true })
  renameSync(t.at('probe', digest), aside)
  return { ...t, digest, aside, dir: t.at('probe', digest), token: copy.token }
}

describe('what was installed is never deleted', () => {
  test('cleaning takes an old build to the trash with what was changed in it; refused, it stays for the next time', async () => {
    const t = setup()
    const one = await t.put(source('1.0.0'))
    const two = await t.put(source('2.0.0'), one)
    const three = await t.put(source('3.0.0'), two)
    writeFileSync(t.at('probe', one, 'main.js'), 'minha mudança')
    t.state.refuse = true
    await t.folder.clean(new Set())
    assert.equal(text(t.at('probe', one, 'main.js')), 'minha mudança')
    assert.match(t.state.lines.join('\n'), /não foi para a Lixeira/)
    t.state.refuse = false
    await t.folder.clean(new Set([`probe/${one}`]))
    assert.deepEqual(t.state.trashed, [], 'in use')
    await t.folder.clean(new Set())
    assert.deepEqual(readdirSync(t.at('probe')).sort(), [two, three].sort())
    assert.deepEqual(t.state.trashed.map(d => text(d, 'main.js')), ['minha mudança'])
  })

  test('installing the same build again takes the one that was there to the trash', async () => {
    const t = setup()
    const digest = await t.put(source())
    writeFileSync(t.at('probe', digest, 'main.js'), 'minha mudança')
    assert.equal(await t.put(source(), digest), digest)
    assert.equal(text(t.at('probe', digest, 'main.js')), 'export function activate() {}')
    assert.deepEqual([t.state.trashed.map(d => text(d, 'main.js')), t.staging()], [['minha mudança'], []])
  })

  test('a trash that refuses then leaves it aside, and the next start takes it', async () => {
    const t = setup()
    const digest = await t.put(source())
    writeFileSync(t.at('probe', digest, 'main.js'), 'minha mudança')
    t.state.refuse = true
    await t.put(source(), digest)
    const aside = t.at(STAGING_DIR, t.staging()[0]!, 'probe', digest, 'main.js')
    await t.folder.sweep()
    assert.equal(text(aside), 'minha mudança')
    t.state.refuse = false
    await t.folder.sweep()
    assert.deepEqual([t.state.trashed.map(d => text(d, 'main.js')), t.staging()], [['minha mudança'], []])
    assert.equal(text(t.at('probe', digest, 'main.js')), 'export function activate() {}')
  })

  test('a fall between the two moves: the next start puts it back as it was, and drops the copy', async () => {
    const t = await fallen()
    await t.folder.sweep()
    assert.deepEqual([text(t.dir, 'main.js'), text(t.dir, 'anotações.txt')], ['minha mudança', 'só aqui'])
    assert.deepEqual([t.staging(), t.state.trashed], [[], []])
    assert.match(t.state.lines.join('\n'), /voltaram ao lugar/)
  })

  test('two of the same build aside: the last one put there goes back, the other to the trash', async () => {
    const t = await fallen()
    const older = t.at(STAGING_DIR, `${randomUUID()}-old`, 'probe', t.digest)
    mkdirSync(older, { recursive: true })
    writeFileSync(join(older, 'main.js'), 'mais antiga')
    utimesSync(dirname(older), new Date(1e12), new Date(1e12))
    await t.folder.sweep()
    assert.equal(text(t.dir, 'main.js'), 'minha mudança')
    assert.deepEqual([t.state.trashed.map(d => text(d, 'main.js')), t.staging()], [['mais antiga'], []])
  })

  test('one that cannot go back stays, and the log says where', async () => {
    const t = await fallen()
    rmSync(t.at('probe'), { recursive: true })
    writeFileSync(t.at('probe'), 'no caminho')
    await t.folder.sweep()
    assert.equal(text(t.aside, 'main.js'), 'minha mudança')
    assert.ok(t.state.lines.some(l => l.includes(t.aside)))
    assert.deepEqual(t.staging(), [`${t.token}-old`], 'the copy went')
  })

  test('a registry that cannot be written leaves the old build aside for the trash of the next start', async () => {
    const state = { broken: false }
    const t = setup({ run: ((name: string, args: unknown[]) => {
      if (state.broken && String(args[0]).endsWith('installed.json')) return Promise.reject(new Error('disco'))
      return (exec.run as unknown as (n: string, a: unknown[]) => Promise<unknown>)(name, args)
    }) as unknown as Executor['run'] })
    const digest = await t.put(source())
    writeFileSync(t.at('probe', digest, 'main.js'), 'minha mudança')
    state.broken = true
    await assert.rejects(t.put(source(), digest), /disco/)
    assert.equal(t.staging().length, 1)
    await t.folder.sweep()
    assert.deepEqual([t.state.trashed.map(d => text(d, 'main.js')), t.staging()], [['minha mudança'], []])
    assert.equal(text(t.at('probe', digest, 'main.js')), 'export function activate() {}')
  })

  test('a name that is not ours, or a link, moves nothing and is not deleted', async () => {
    const t = setup()
    const digest = 'a'.repeat(16)
    const outside = newDir()
    mkdirSync(join(outside, digest))
    writeFileSync(join(outside, digest, 'x'), 'de fora')
    const old = `${randomUUID()}-old`
    for (const path of [['outra', 'probe', digest], ['x-old', 'probe', digest], [old, 'Probe!', digest], [old, 'probe', 'nada'], [old, 'con', digest]]) {
      mkdirSync(t.at(STAGING_DIR, ...path), { recursive: true })
      writeFileSync(t.at(STAGING_DIR, ...path, 'x'), 'fica')
    }
    symlinkSync(outside, t.at(STAGING_DIR, old, 'linked'), 'junction')
    symlinkSync(outside, t.at(STAGING_DIR, old, 'probe', digest), 'junction')
    const linkedCopy = randomUUID()
    symlinkSync(outside, t.at(STAGING_DIR, linkedCopy), 'junction')
    await t.folder.sweep()
    assert.deepEqual(readdirSync(t.at()), [STAGING_DIR])
    assert.deepEqual(t.staging().sort(), [old, 'outra', 'x-old'].sort())
    assert.deepEqual(readdirSync(t.at(STAGING_DIR, old)).sort(), ['Probe!', 'con', 'linked', 'probe'])
    assert.deepEqual([text(outside, digest, 'x'), t.state.trashed], ['de fora', []])
  })

  test('a staging area that is a link is left alone', async () => {
    const t = setup()
    const outside = newDir()
    mkdirSync(join(outside, randomUUID()))
    mkdirSync(t.at())
    symlinkSync(outside, t.at(STAGING_DIR), 'junction')
    await t.folder.sweep()
    assert.equal(readdirSync(outside).length, 1)
  })
})

describe('what a copy takes', () => {
  test('read-only, empty and larger than a chunk: the same content', async () => {
    const t = setup()
    const from = source()
    const big = Buffer.alloc(200_001, 'tether')
    writeFileSync(join(from, 'grande.bin'), big)
    writeFileSync(join(from, 'vazio.txt'), '')
    writeFileSync(join(from, 'travado.txt'), 'só leitura')
    chmodSync(join(from, 'travado.txt'), 0o444)
    const { token } = await t.stage(from)
    const copy = t.at(STAGING_DIR, token)
    assert.ok(readFileSync(join(copy, 'grande.bin')).equals(big))
    assert.deepEqual([text(copy, 'vazio.txt'), text(copy, 'travado.txt')], ['', 'só leitura'])
    await t.folder.discard(token)
    assert.deepEqual(t.staging(), [])
  })

  test('an alternate stream stays behind', { skip: !WINDOWS }, async () => {
    const t = setup()
    const from = source()
    writeFileSync(`${join(from, 'main.js')}:oculto`, 'escondido')
    assert.equal(text(`${join(from, 'main.js')}:oculto`), 'escondido', 'the disk has streams')
    const digest = await t.put(from)
    assert.equal(text(t.at('probe', digest, 'main.js')), 'export function activate() {}')
    assert.throws(() => text(`${t.at('probe', digest, 'main.js')}:oculto`), { code: 'ENOENT' })
  })

  test('an executable stays one', { skip: WINDOWS }, async () => {
    const t = setup()
    const from = source()
    chmodSync(join(from, 'main.js'), 0o755)
    const { token } = await t.stage(from)
    assert.equal(statSync(t.at(STAGING_DIR, token, 'main.js')).mode & 0o100, 0o100)
  })

  test('a write that fails closes both files and leaves no copy', async () => {
    const t = setup()
    const from = source()
    const probe = await open(join(from, 'main.js'))
    const proto = Object.getPrototypeOf(probe) as typeof probe
    await probe.close()
    const fds = new Set<unknown>()
    const { read: realRead } = proto
    const read = mock.method(proto, 'read', function (this: typeof probe, ...a: unknown[]) { fds.add(this); return Reflect.apply(realRead, this, a) as unknown })
    const write = mock.method(proto, 'writeFile', async function (this: typeof probe) { fds.add(this); throw Object.assign(new Error('cheio'), { code: 'ENOSPC' }) })
    try { await assert.rejects(t.folder.stage(from), { code: 'ENOSPC' }) } finally { read.mock.restore(); write.mock.restore() }
    assert.deepEqual([[...fds].map(h => (h as typeof probe).fd), t.staging()], [[-1, -1], []])
  })
})
