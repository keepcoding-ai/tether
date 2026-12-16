// The signed release of the web client (debt A-5): the build with a release key writes the manifest, sign-release.mjs signs
// it offline, and the REAL built sw.js (run here in a sandbox with a made-up origin) installs a release that verifies and
// refuses one that does not: a wrong signature, a file with other bytes, no manifest, another key, another version. The key
// pair is ephemeral, made by the test in a temporary folder of the system; no real key is read or written.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { runInNewContext } from 'node:vm'
import { after, before, describe, test } from 'node:test'
import { encodeManifest, releaseMessage, sha256Hex, verifyRelease, type ReleaseManifest } from '../../remote/web/src/release.ts'
// @ts-expect-error a plain .mjs module of the build, with no types
import { repoRoot, webDir } from '../../remote/web/bundle.mjs'

const dir = webDir as string
const root = repoRoot as string
let tmp = ''
let signed = ''
let unsigned = ''
let priv = ''
let pub = ''
let unsignedStderr = ''

const node = (args: string[]): { code: number; out: string; err: string } => {
  const r = spawnSync(process.execPath, args, { encoding: 'utf8' })
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr }
}
const bytes = (b: Buffer): Uint8Array<ArrayBuffer> => new Uint8Array(b)

function walk(base: string, at = base): string[] {
  return readdirSync(at).flatMap(n => {
    const p = join(at, n)
    return statSync(p).isDirectory() ? walk(base, p) : [relative(base, p).replaceAll('\\', '/')]
  })
}

before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'tether-web-release-'))
  priv = join(tmp, 'release.pem')
  const pubFile = join(tmp, 'release.pub')
  const g = node([join(dir, 'sign-release.mjs'), 'keygen', '--private', priv, '--public', pubFile])
  assert.equal(g.code, 0, g.err)
  pub = readFileSync(pubFile, 'utf8').trim()
  assert.ok(!g.out.includes('PRIVATE'), 'keygen never prints the private key')
  signed = join(tmp, 'signed')
  execFileSync(process.execPath, [join(dir, 'build.mjs'), '--out', signed, '--release-key', pubFile], { stdio: 'pipe' })
  const s = node([join(dir, 'sign-release.mjs'), 'sign', '--key', priv, '--dir', signed])
  assert.equal(s.code, 0, s.err)
  unsigned = join(tmp, 'unsigned')
  const u = spawnSync(process.execPath, [join(dir, 'build.mjs'), '--out', unsigned], { encoding: 'utf8', env: { ...process.env, REMOTE_WEB_RELEASE_KEY: '' } })
  assert.equal(u.status, 0, u.stderr)
  unsignedStderr = u.stderr
})
after(() => { rmSync(tmp, { recursive: true, force: true }) })

const SCOPE = 'https://tether.example/app/'

/** Runs the built sw.js's install over the files of `from` (with `over` replacing or, with `null`, removing some). */
async function install(from: string, over: Record<string, Uint8Array<ArrayBuffer> | null> = {}): Promise<{ ok: boolean; put: string[]; errors: string[]; asked: string[] }> {
  const files = new Map<string, Uint8Array<ArrayBuffer>>(walk(from).map(f => [f, bytes(readFileSync(join(from, f)))]))
  for (const [k, v] of Object.entries(over)) { if (v === null) files.delete(k); else files.set(k, v) }
  const listeners = new Map<string, (e: unknown) => void>()
  const put: string[] = []
  const errors: string[] = []
  const asked: string[] = []
  const ctx = {
    self: { registration: { scope: SCOPE }, addEventListener: (t: string, fn: (e: unknown) => void) => { listeners.set(t, fn) } },
    caches: {
      open: async () => ({
        put: async (u: string, r: Response) => {
          // The kept copy carries the origin's headers, but not the encoding and length of a body that is no longer encoded.
          assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin')
          assert.equal(r.headers.get('content-encoding'), null)
          await r.arrayBuffer()
          put.push(u.slice(SCOPE.length))
        },
        match: async () => undefined,
      }),
      keys: async () => [], delete: async () => true,
    },
    fetch: async (req: { url: string }) => {
      const p = req.url.slice(SCOPE.length)
      asked.push(p)
      const b = files.get(p)
      return b ? new Response(b, { status: 200, headers: { 'content-type': 'application/octet-stream', 'cross-origin-opener-policy': 'same-origin', 'content-encoding': 'gzip' } }) : new Response('não encontrado', { status: 404 })
    },
    Request: class { url: string; constructor(u: string) { this.url = u } },
    Response, Headers, URL, TextEncoder, TextDecoder, atob, Uint8Array, crypto: globalThis.crypto,
    console: { error: (s: unknown) => { errors.push(String(s)) }, warn: () => undefined, log: () => undefined },
  }
  runInNewContext(readFileSync(join(from, 'sw.js'), 'utf8'), ctx)
  let p: Promise<unknown> | undefined
  listeners.get('install')?.({ waitUntil: (x: Promise<unknown>) => { p = x } })
  assert.ok(p, 'the worker waits on its install')
  try { await p; return { ok: true, put, errors, asked } } catch { return { ok: false, put, errors, asked } }
}

// The launch screens (splash/) are published but are not the shell: iOS asks for them by itself when the installed app opens, the
// worker neither keeps nor lists them (megabytes) and the manifest does not sign them (pictures the page never runs).
const OUTSIDE_SHELL = ['sw.js', 'release.json', 'release.sig']
const shellOf = (d: string): string[] => walk(d).filter(f => !OUTSIDE_SHELL.includes(f) && !f.startsWith('splash/')).sort()
const manifestOf = (d: string): ReleaseManifest => JSON.parse(readFileSync(join(d, 'release.json'), 'utf8')) as ReleaseManifest
const signWith = (pem: string | Buffer, m: string): Uint8Array<ArrayBuffer> => bytes(sign(null, releaseMessage(new TextEncoder().encode(m)), createPrivateKey(pem)))

describe('the signed build', () => {
  test('writes a manifest of every file of the shell and of sw.js, and a 64-byte signature that verifies', async () => {
    const m = manifestOf(signed)
    assert.equal(m.v, 1)
    assert.equal(m.key, pub)
    assert.deepEqual(Object.keys(m.files).sort(), shellOf(signed))
    for (const [f, h] of Object.entries(m.files)) assert.equal(h, await sha256Hex(bytes(readFileSync(join(signed, f)))), f)
    assert.equal(m.worker, await sha256Hex(bytes(readFileSync(join(signed, 'sw.js')))))
    assert.ok(readFileSync(join(signed, 'sw.js'), 'utf8').includes(JSON.stringify(pub)), 'sw.js embeds the public key')
    const sig = readFileSync(join(signed, 'release.sig'))
    assert.equal(sig.length, 64)
    const v = await verifyRelease({ key: pub, manifest: bytes(readFileSync(join(signed, 'release.json'))), signature: bytes(sig), expect: { version: m.version, files: shellOf(signed) } })
    assert.ok(v.ok)
    const c = node([join(dir, 'sign-release.mjs'), 'verify', '--release-key', pub, '--dir', signed])
    assert.equal(c.code, 0, c.err)
    assert.match(c.out, /confere/)
  })

  test('every published file outside the shell is a known one or a launch screen that index.html links: a new unsigned file never passes in silence', () => {
    const html = readFileSync(join(signed, 'index.html'), 'utf8')
    const linked = new Set([...html.matchAll(/<link rel="apple-touch-startup-image" href="([^"]+)"/g)].map(x => x[1]))
    const outside = walk(signed).filter(f => !shellOf(signed).includes(f))
    assert.ok(linked.size > 0 && outside.some(f => f.startsWith('splash/')))
    for (const f of outside) {
      assert.ok(OUTSIDE_SHELL.includes(f) || (/^splash\/\d+x\d+\.png$/.test(f) && linked.has(f)), `${f}: published outside the shell, neither known nor a linked launch screen`)
    }
  })

  test('the built worker installs it, keeping every file of the shell', async () => {
    const r = await install(signed)
    assert.deepEqual(r.errors, [])
    assert.ok(r.ok)
    assert.deepEqual([...r.put].sort(), shellOf(signed))
    assert.ok(r.asked.includes('release.json') && r.asked.includes('release.sig'))
  })
})

describe('the built worker refuses to install, keeps nothing and says why', () => {
  const refused = async (over: Record<string, Uint8Array<ArrayBuffer> | null>, why: RegExp): Promise<void> => {
    const r = await install(signed, over)
    assert.equal(r.ok, false)
    assert.deepEqual(r.put, [])
    assert.equal(r.errors.length, 1)
    assert.match(r.errors[0] ?? '', /a versão [0-9a-f]{12} do aplicativo foi recusada/)
    assert.match(r.errors[0] ?? '', why)
  }
  const sig = (): Uint8Array<ArrayBuffer> => bytes(readFileSync(join(signed, 'release.sig')))

  test('a wrong signature', async () => {
    const s = sig()
    s[10] = (s[10] ?? 0) ^ 1
    await refused({ 'release.sig': s }, /assinatura não confere/)
    await refused({ 'release.sig': sig().slice(0, 63) }, /assinatura com tamanho errado/)
  })

  test('a file whose bytes are not the manifest\'s', async () => {
    const js = readFileSync(join(signed, 'app.js'), 'utf8')
    await refused({ 'app.js': new TextEncoder().encode(`${js}\n;fetch("https://evil.example")`) }, /app\.js não confere com o manifesto/)
    await refused({ 'icons/icon-192.png': new Uint8Array([1, 2, 3]) }, /icon-192\.png não confere/)
  })

  test('no manifest, or no signature', async () => {
    await refused({ 'release.json': null }, /release\.json: 404/)
    await refused({ 'release.sig': null }, /release\.sig: 404/)
  })

  test('a manifest signed by another key', async () => {
    const other = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' })
    const text = readFileSync(join(signed, 'release.json'), 'utf8')
    await refused({ 'release.sig': signWith(other, text) }, /assinatura não confere/)
    // Even a manifest that names that other key, consistently, is refused: the trust is the key in sw.js, not the manifest's.
    const k = generateKeyPairSync('ed25519')
    const m2 = encodeManifest({ ...manifestOf(signed), key: k.publicKey.export({ format: 'jwk' }).x as string })
    await refused({ 'release.json': new TextEncoder().encode(m2), 'release.sig': signWith(k.privateKey.export({ format: 'pem', type: 'pkcs8' }), m2) }, /assinatura não confere/)
  })

  test('a validly signed manifest of another version or of another list of files', async () => {
    const key = readFileSync(priv)
    const m = manifestOf(signed)
    const other = encodeManifest({ ...m, version: '000000000000' })
    await refused({ 'release.json': new TextEncoder().encode(other), 'release.sig': signWith(key, other) }, /manifesto da versão 000000000000/)
    const fewer = { ...m.files }
    delete fewer['term.js']
    const m2 = encodeManifest({ ...m, files: fewer })
    await refused({ 'release.json': new TextEncoder().encode(m2), 'release.sig': signWith(key, m2) }, /outra lista de arquivos/)
  })
})

describe('the unsigned build (development, the bench, the E2E)', () => {
  test('works as before, says it is not signed, and its worker never asks for a manifest', async () => {
    assert.match(unsignedStderr, /versão NÃO assinada/)
    assert.ok(!existsSync(join(unsigned, 'release.json')) && !existsSync(join(unsigned, 'release.sig')))
    assert.ok(readFileSync(join(unsigned, 'sw.js'), 'utf8').length > 0)
    const r = await install(unsigned)
    assert.ok(r.ok)
    assert.deepEqual([...r.put].sort(), shellOf(unsigned))
    assert.ok(!r.asked.includes('release.json') && !r.asked.includes('release.sig'))
  })
})

describe('the signing script', () => {
  test('never reads a private key from inside the repository', () => {
    const inRepo = join(root, 'remote', 'web', 'no-such-release.pem')
    const s = node([join(dir, 'sign-release.mjs'), 'sign', '--key', inRepo, '--dir', signed])
    assert.equal(s.code, 2)
    assert.match(s.err, /dentro do repositório/)
    const g = node([join(dir, 'sign-release.mjs'), 'keygen', '--private', inRepo, '--public', join(tmp, 'x.pub')])
    assert.equal(g.code, 2)
    assert.match(g.err, /dentro do repositório/)
    assert.ok(!existsSync(inRepo))
  })

  test('refuses another key than the build\'s, and a folder changed after the build', () => {
    const other = join(tmp, 'other.pem')
    writeFileSync(other, generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }))
    const a = node([join(dir, 'sign-release.mjs'), 'sign', '--key', other, '--dir', signed])
    assert.equal(a.code, 2)
    assert.match(a.err, /foi feito para a chave/)
    const copy = join(tmp, 'changed')
    cpSync(signed, copy, { recursive: true })
    writeFileSync(join(copy, 'index.html'), `${readFileSync(join(copy, 'index.html'), 'utf8')}<!-- x -->`)
    const b = node([join(dir, 'sign-release.mjs'), 'sign', '--key', priv, '--dir', copy])
    assert.equal(b.code, 2)
    assert.match(b.err, /a pasta mudou depois do build: index\.html/)
    const c = node([join(dir, 'sign-release.mjs'), 'verify', '--release-key', pub, '--dir', copy])
    assert.equal(c.code, 2)
    assert.match(c.err, /index\.html não confere/)
  })
})

describe('verifyRelease, the pure rule', () => {
  test('refuses before verifying what has the wrong shape', async () => {
    const m = new TextEncoder().encode('{}')
    assert.deepEqual(await verifyRelease({ key: 'x', manifest: m, signature: new Uint8Array(64) }), { ok: false, why: 'chave de release inválida' })
    assert.deepEqual(await verifyRelease({ key: pub, manifest: new Uint8Array(0), signature: new Uint8Array(64) }), { ok: false, why: 'manifesto vazio ou grande demais' })
    assert.deepEqual(await verifyRelease({ key: pub, manifest: new Uint8Array(64 * 1024 + 1), signature: new Uint8Array(64) }), { ok: false, why: 'manifesto vazio ou grande demais' })
    assert.deepEqual(await verifyRelease({ key: pub, manifest: m, signature: new Uint8Array(65) }), { ok: false, why: 'assinatura com tamanho errado' })
  })
})
