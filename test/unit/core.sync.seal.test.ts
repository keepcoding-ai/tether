import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { WEB_COMPONENT } from '../../extensions/browser/manifest.ts'
import {
  accountOf, decodeRing, encodeRing, ensureRing, exportKey, importKey, memoryKeyStore, systemKeyStore, type Runner,
} from '../../src/core/sync/keystore.ts'
import {
  BROWSER_COMPONENT, checkFiles, decodeKey, encodeKey, findClear, guardMessage, isSealed, LOCKED_NOTE, newKey, openEntity, openText,
  sealEntity, sealText, SealUnavailable, SEALED_KEY, type KeyRing,
} from '../../src/core/sync/seal.ts'

let root: string
before(() => { root = mkdtempSync(join(tmpdir(), 'tether-sync-seal-')) })
after(() => { rmSync(root, { recursive: true, force: true }) })

const URL_WITH_TOKEN = 'https://example.test/magic?token=s3cr3t-link-value'
const TITLE = 'Caixa de entrada (12) - pessoa@example.test'

function browserPane(id: string, url = URL_WITH_TOKEN, title = TITLE): Record<string, unknown> {
  return { id, contentComponent: 'browser-web', tabComponent: 'browser-web-tab', title, params: { tabId: `t-${id}`, ownerSlotId: 's1', url, title } }
}

function deskWith(panels: Record<string, unknown>, pads?: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'a1',
    name: 'Mesa A',
    frames: { grid: { root: { type: 'leaf', data: { id: 'f1' } } }, views: { f1: { grid: { root: { type: 'leaf', data: { views: Object.keys(panels) } } }, panels } } },
    ...(pads ? { pads } : {}),
  }
}

const terminal = { id: 's1', contentComponent: 'terminal', title: 'Alfa', params: { slotId: 's1', hint: { kind: 'claude' } } }
const ringOf = (...keys: ReturnType<typeof newKey>[]): KeyRing => ({ keys })

/** Every way the key could show up as text. */
function keyForms(ring: KeyRing): string[] {
  return ring.keys.flatMap((k) => [encodeKey(k), k.bytes.toString('hex'), k.bytes.toString('base64'), k.bytes.toString('base64url')])
}

describe('seal: the cipher', () => {
  test('the browser pane component matches the browser extension', () => {
    assert.equal(BROWSER_COMPONENT, WEB_COMPONENT)
  })

  test('(c) a value goes and comes back with the key; the ciphertext differs every time (random nonce)', () => {
    const key = newKey()
    const a = sealText(URL_WITH_TOKEN, 'browser.url', key)
    const b = sealText(URL_WITH_TOKEN, 'browser.url', key)
    assert.ok(a.startsWith('enc:v1:') && isSealed(a))
    assert.notEqual(a, b)
    assert.ok(!a.includes('s3cr3t'))
    assert.deepEqual(openText(a, 'browser.url', ringOf(key)), { ok: true, value: URL_WITH_TOKEN })
  })

  test('(c) without the key: no-key; another field name (AAD): bad', () => {
    const key = newKey()
    const sealed = sealText(TITLE, 'browser.title', key)
    assert.deepEqual(openText(sealed, 'browser.title', undefined), { ok: false, reason: 'no-key' })
    assert.deepEqual(openText(sealed, 'browser.title', ringOf(newKey())), { ok: false, reason: 'no-key' })
    assert.deepEqual(openText(sealed, 'browser.url', ringOf(key)), { ok: false, reason: 'bad' })
  })

  test('(d) a tampered ciphertext fails the GCM check', () => {
    const key = newKey()
    const sealed = sealText(URL_WITH_TOKEN, 'browser.url', key)
    const blob = Buffer.from(sealed.slice('enc:v1:'.length), 'base64url')
    for (const at of [4 + 12, 4 + 12 + 16, blob.length - 1, 5]) { // tag, ciphertext, last byte, nonce
      const bad = Buffer.from(blob)
      bad[at] = bad[at]! ^ 0x01
      assert.deepEqual(openText(`enc:v1:${bad.toString('base64url')}`, 'browser.url', ringOf(key)), { ok: false, reason: 'bad' }, `byte ${at}`)
    }
    assert.deepEqual(openText('enc:v1:!!', 'browser.url', ringOf(key)), { ok: false, reason: 'bad' })
    assert.deepEqual(openText('enc:v1:AAAA', 'browser.url', ringOf(key)), { ok: false, reason: 'bad' })
  })

  test('the key as text: tsk1 with a checksum; a wrong text is refused without being repeated', () => {
    const key = newKey()
    const text = encodeKey(key)
    assert.match(text, /^tsk1:[A-Za-z0-9_-]{43}:[0-9a-f]{8}$/)
    const back = decodeKey(text)
    assert.equal(back.kid, key.kid)
    assert.ok(back.bytes.equals(key.bytes))
    const typo = text.slice(0, 10) + (text[10] === 'A' ? 'B' : 'A') + text.slice(11)
    for (const bad of [typo, 'tsk1:abc:00000000', 'nada']) {
      assert.throws(() => decodeKey(bad), (e: Error) => !e.message.includes(bad) && !e.message.includes(text.slice(5, 20)))
    }
  })
})

describe('seal: the entities', () => {
  test('(c) a desk goes sealed: url and titles of the browser panes (also inside a frames pad); ids, paths and the rest stay readable', () => {
    const ring = ringOf(newKey())
    const pad = { frames: { grid: { root: { type: 'leaf', data: { id: 'pf' } } }, views: { pf: { grid: {}, panels: { w2: browserPane('w2', 'https://other.test/x', 'Outra') } } } } }
    const desk = deskWith({ s1: terminal, w1: browserPane('w1') }, { 'frame-pads.desk': pad })
    assert.deepEqual(findClear('desks', desk).sort(), [
      '/frames/views/f1/panels/w1/params/title', '/frames/views/f1/panels/w1/params/url', '/frames/views/f1/panels/w1/title', // secret-guard:allow
      '/pads/frame-pads.desk/frames/views/pf/panels/w2/params/title', '/pads/frame-pads.desk/frames/views/pf/panels/w2/params/url', '/pads/frame-pads.desk/frames/views/pf/panels/w2/title', // secret-guard:allow
    ])
    const before = structuredClone(desk)
    const out = sealEntity('desks', desk, ring) as typeof desk
    assert.deepEqual(desk, before, 'input not mutated')
    const text = JSON.stringify(out)
    assert.ok(!text.includes('s3cr3t') && !text.includes('example.test') && !text.includes('Caixa') && !text.includes('other.test'))
    assert.deepEqual(findClear('desks', out), [])
    assert.ok(text.includes('"tabId":"t-w1"') && text.includes('"ownerSlotId":"s1"') && text.includes('"Alfa"') && text.includes('"Mesa A"'))
    const opened = openEntity('desks', 'a1', out, ring)
    assert.deepEqual(opened, { value: desk, locked: [] })
    // other collections are not touched
    assert.deepEqual(sealEntity('settings', { url: 'https://x.test' }, ring), { url: 'https://x.test' })
  })

  test('an unchanged value keeps the folder copy\'s ciphertext (nothing to rewrite); a changed one gets a new one', () => {
    const ring = ringOf(newKey())
    const desk = deskWith({ w1: browserPane('w1') })
    const first = sealEntity('desks', desk, ring)
    assert.deepEqual(sealEntity('desks', desk, ring, first), first)
    const moved = deskWith({ w1: browserPane('w1', 'https://example.test/next') })
    const second = sealEntity('desks', moved, ring, first) as Record<string, any>
    const p1 = (first as Record<string, any>).frames.views.f1.panels.w1
    const p2 = second.frames.views.f1.panels.w1
    assert.notEqual(p2.params.url, p1.params.url)
    assert.equal(p2.params.title, p1.params.title)
    assert.equal(p2.title, p1.title)
  })

  test('(c) without the key the desk still opens: the pane shows no address and the note; the rest is intact; the ciphertext goes back unchanged', () => {
    const ring = ringOf(newKey())
    const sealed = sealEntity('desks', deskWith({ s1: terminal, w1: browserPane('w1') }), ring) as Record<string, any>
    const { value, locked } = openEntity('desks', 'a1', sealed, undefined) as { value: Record<string, any>; locked: unknown[] }
    const pane = value.frames.views.f1.panels.w1
    assert.equal(pane.params.url, undefined)
    assert.equal(pane.params.title, LOCKED_NOTE)
    assert.equal(pane.title, LOCKED_NOTE)
    assert.equal(pane.params.tabId, 't-w1')
    assert.equal(pane.params[SEALED_KEY].note, 'cifrado — esta máquina não tem a chave')
    assert.deepEqual(value.frames.views.f1.panels.s1, terminal)
    assert.equal(value.name, 'Mesa A')
    assert.deepEqual(locked, [
      { path: 'desks/a1/frames/views/f1/panels/w1/params/url', reason: 'no-key' }, // secret-guard:allow
      { path: 'desks/a1/frames/views/f1/panels/w1/params/title', reason: 'no-key' }, // secret-guard:allow
      { path: 'desks/a1/frames/views/f1/panels/w1/title', reason: 'no-key' }, // secret-guard:allow
    ])
    assert.deepEqual(findClear('desks', value), [], 'the note is not a value in clear')
    // the machine without the key sends it back exactly as it came, even with no ring at all
    assert.deepEqual(sealEntity('desks', value, undefined, sealed), sealed)
    assert.deepEqual(sealEntity('desks', value, ringOf(newKey()), sealed), sealed)
    // a new address typed here replaces the locked one
    pane.params.url = 'https://here.test/'
    const mine = ringOf(newKey())
    const again = sealEntity('desks', value, mine) as Record<string, any>
    const p = again.frames.views.f1.panels.w1
    assert.deepEqual(openText(p.params.url, 'browser.url', mine), { ok: true, value: 'https://here.test/' })
    assert.equal(p.title, sealed.frames.views.f1.panels.w1.title)
    assert.equal(p.params[SEALED_KEY], undefined)
  })

  test('(d) a tampered field opens as bad and the others still open', () => {
    const ring = ringOf(newKey())
    const sealed = sealEntity('desks', deskWith({ w1: browserPane('w1') }), ring) as Record<string, any>
    const pane = sealed.frames.views.f1.panels.w1
    const blob = Buffer.from(pane.params.url.slice(7), 'base64url')
    blob[blob.length - 1] = blob[blob.length - 1]! ^ 0x01
    pane.params.url = `enc:v1:${blob.toString('base64url')}`
    const { value, locked } = openEntity('desks', 'a1', sealed, ring) as { value: Record<string, any>; locked: unknown[] }
    assert.deepEqual(locked, [{ path: 'desks/a1/frames/views/f1/panels/w1/params/url', reason: 'bad' }]) // secret-guard:allow
    assert.equal(value.frames.views.f1.panels.w1.params.title, TITLE)
  })

  test('sealing with no ring throws SealUnavailable', () => {
    assert.throws(() => sealEntity('desks', deskWith({ w1: browserPane('w1') }), undefined), SealUnavailable)
    assert.deepEqual(sealEntity('desks', deskWith({ s1: terminal }), undefined), deskWith({ s1: terminal }))
  })
})

describe('seal: args of profiles and slots', () => {
  const ARGS = ['--mcp-config', 'https://mcp.example.test/sse?token=args-secret-42']

  test('(c) non-empty args go sealed whole and come back; empty args stay as they are', () => {
    const ring = ringOf(newKey())
    for (const [collection, entity] of [['profiles', { id: 'p1', name: 'P', agent: 'claude', args: ARGS }], ['slots', { slotId: 's1', agent: 'claude', args: ARGS, createdAt: 'x' }]] as const) {
      assert.deepEqual(findClear(collection, entity), ['/args'])
      const out = sealEntity(collection, entity, ring) as Record<string, unknown>
      assert.ok(isSealed(out.args))
      assert.ok(!JSON.stringify(out).includes('args-secret'))
      assert.deepEqual(findClear(collection, out), [])
      assert.deepEqual(openEntity(collection, 'x', out, ring), { value: entity, locked: [] })
      assert.deepEqual(sealEntity(collection, entity, ring, out), out, 'unchanged: same ciphertext')
      const empty = { ...entity, args: [] }
      assert.deepEqual(sealEntity(collection, empty, undefined), empty)
    }
  })

  test('(c) without the key the args are left out and reported; a tampered one is bad', () => {
    const ring = ringOf(newKey())
    const out = sealEntity('profiles', { id: 'p1', name: 'P', agent: 'claude', args: ARGS }, ring) as Record<string, unknown>
    assert.deepEqual(openEntity('profiles', 'p1', out, undefined), { value: { id: 'p1', name: 'P', agent: 'claude' }, locked: [{ path: 'profiles/p1/args', reason: 'no-key' }] })
    const blob = Buffer.from((out.args as string).slice(7), 'base64url')
    blob[blob.length - 1] = blob[blob.length - 1]! ^ 0x01
    const bad = { ...out, args: `enc:v1:${blob.toString('base64url')}` }
    assert.deepEqual(openEntity('profiles', 'p1', bad, ring).locked, [{ path: 'profiles/p1/args', reason: 'bad' }])
  })

  test('(b) the guard refuses args in clear', () => {
    const findings = checkFiles([
      { file: 'profiles/p1.json', text: JSON.stringify({ id: 'p1', args: ARGS }) },
      { file: 'slots/s1.json', text: JSON.stringify({ slotId: 's1', args: ARGS }) },
      { file: 'slots/s2.json', text: JSON.stringify({ slotId: 's2', args: [] }) },
    ])
    assert.deepEqual(findings, [{ file: 'profiles/p1.json', field: '/args' }, { file: 'slots/s1.json', field: '/args' }])
    assert.ok(!guardMessage(findings).includes('args-secret'))
  })
})

describe('seal: the guard', () => {
  test('(b) a sealed field in clear is refused with file and field, never the value', () => {
    const ring = ringOf(newKey())
    const files = [
      { file: 'desks/a1.json', text: JSON.stringify(deskWith({ w1: browserPane('w1') })) },
      { file: 'desks/a2.json', text: JSON.stringify(sealEntity('desks', deskWith({ w1: browserPane('w1') }), ring)) },
      { file: 'settings/settings.json', text: JSON.stringify({ home: URL_WITH_TOKEN }) },
      { file: 'desks/broken.json', text: 'not json' },
    ]
    const findings = checkFiles(files)
    assert.deepEqual(findings.map((f) => f.file), ['desks/a1.json', 'desks/a1.json', 'desks/a1.json'])
    const msg = guardMessage(findings)
    assert.match(msg, /pre-commit do tether/)
    assert.match(msg, /desks\/a1\.json → \/frames\/views\/f1\/panels\/w1\/params\/url/)
    assert.match(msg, /Próximo passo/)
    assert.ok(!msg.includes('s3cr3t') && !msg.includes('Caixa'))
  })
})

describe('keystore', () => {
  test('ring text round trip; ensureRing creates once; importKey adds and seals with the new key', async () => {
    const store = memoryKeyStore()
    const ring = await ensureRing(store)
    assert.equal(store.saves, 1)
    assert.equal((await ensureRing(store)).keys[0]!.kid, ring.keys[0]!.kid)
    assert.equal(store.saves, 1)
    assert.deepEqual(decodeRing(encodeRing(ring)).keys.map((k) => k.kid), ring.keys.map((k) => k.kid))
    const other = newKey()
    assert.equal(await importKey(store, encodeKey(other)), other.kid)
    const now = (await store.load())!
    assert.deepEqual(now.keys.map((k) => k.kid), [other.kid, ring.keys[0]!.kid])
    assert.equal(exportKey(now), encodeKey(other))
    await assert.rejects(importKey(store, 'tsk1:nope'), (e: Error) => !e.message.includes('nope'))
  })

  test('(e) macOS and Linux: the key goes to the helper only through stdin, never argv; one account per home', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const calls: { cmd: string; args: readonly string[]; input?: string }[] = []
      let saved: string | undefined
      const run: Runner = async (cmd, args, input) => {
        calls.push({ cmd, args, ...(input !== undefined ? { input } : {}) })
        const isSave = args.includes('store') || args[0] === '-i'
        if (isSave) { saved = platform === 'darwin' ? /-w (\S+)/.exec(input ?? '')![1] : input; return { code: 0, stdout: '' } }
        return saved ? { code: 0, stdout: saved + '\n' } : { code: platform === 'darwin' ? 44 : 1, stdout: '' }
      }
      const home = join(root, `home-${platform}`)
      const store = systemKeyStore(home, { platform, run })
      assert.equal(await store.load(), undefined)
      const ring = await ensureRing(store)
      assert.equal((await store.load())!.keys[0]!.kid, ring.keys[0]!.kid)
      for (const c of calls) {
        const argv = c.args.join(' ')
        for (const form of keyForms(ring)) assert.ok(!argv.includes(form), `${platform}: key in argv`)
        assert.ok(argv.includes(accountOf(home)) || (c.input ?? "").includes(accountOf(home)), `${platform}: account per home`)
      }
      assert.ok(calls.some((c) => c.input !== undefined), `${platform}: saved through stdin`)
      assert.equal(store.warning(), undefined)
      assert.notEqual(accountOf(home), accountOf(join(root, 'another-home')))
    }
  })

  test('Linux without secret-tool: a 0600 file and a warning', async () => {
    const home = join(root, 'home-nolibsecret')
    const run: Runner = async () => ({ code: null, stdout: '', missing: true })
    const store = systemKeyStore(home, { platform: 'linux', run })
    const ring = await ensureRing(store)
    assert.match(store.warning() ?? '', /sem libsecret.*0600/)
    assert.equal((await systemKeyStore(home, { platform: 'linux', run }).load())!.keys[0]!.kid, ring.keys[0]!.kid)
    assert.deepEqual(readdirSync(home), ['sync-key.secret'])
  })

  test('(e) Windows: DPAPI keeps the ring in the home, unreadable as text, and opens it back', { skip: process.platform !== 'win32' }, async () => {
    const home = join(root, 'home-dpapi')
    const store = systemKeyStore(home)
    assert.equal(await store.load(), undefined)
    const ring = await ensureRing(store)
    assert.deepEqual(readdirSync(home), ['sync-key.dpapi'])
    const blob = readFileSync(join(home, 'sync-key.dpapi'), 'utf8')
    const decoded = Buffer.from(blob.trim(), 'base64').toString('latin1')
    for (const form of keyForms(ring)) assert.ok(!blob.includes(form) && !decoded.includes(form), 'key readable in the DPAPI file')
    const again = await systemKeyStore(home).load()
    assert.ok(again!.keys[0]!.bytes.equals(ring.keys[0]!.bytes))
  })
})
