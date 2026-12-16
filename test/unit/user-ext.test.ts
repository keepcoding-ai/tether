import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverUserExtensions, loadUserExtensions, readUserExtensionsSettings, type UserExtCandidate, type UserExtModule } from '../../app/shared/user-ext.ts'

function scratch(): { root: string; ext(parent: string, name: string, manifest: unknown, entry?: string | null): string; done(): void } {
  const root = mkdtempSync(join(tmpdir(), 'tether-user-ext-'))
  return {
    root,
    ext(parent, name, manifest, entry = 'main.ts') {
      const dir = join(root, parent, name)
      mkdirSync(dir, { recursive: true })
      if (manifest !== undefined) writeFileSync(join(dir, 'manifest.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest))
      if (entry) writeFileSync(join(dir, entry), 'export function activate() {}\n')
      return dir
    },
    done: () => rmSync(root, { recursive: true, force: true }),
  }
}
const m = (id: string) => ({ id, version: '1.0.0', displayName: id })
const on = (...enabled: string[]) => ({ enabled, dirs: [] as string[] })

test('discovers <userDir>/extensions/* and the setting dirs; main.ts wins over main.mjs', async () => {
  const s = scratch()
  try {
    s.ext('home/extensions', 'a', m('alpha'), 'main.mjs')
    const b = s.ext('home/extensions', 'b', m('beta'))
    writeFileSync(join(b, 'main.mjs'), '')
    const extra = s.ext('elsewhere', 'c', m('gamma'))
    const r = await discoverUserExtensions(join(s.root, 'home'), { enabled: ['alpha', 'beta', 'gamma'], dirs: [extra] })
    assert.deepEqual(r.active.map(c => c.id), ['alpha', 'beta', 'gamma'])
    assert.match(r.active[1]!.entry, /main\.ts$/)
    assert.deepEqual(r.refused, [])
  } finally { s.done() }
})

test('only ids in the allowlist are active; the others are listed as off', async () => {
  const s = scratch()
  try {
    s.ext('home/extensions', 'a', m('alpha'))
    s.ext('home/extensions', 'b', m('beta'))
    const r = await discoverUserExtensions(join(s.root, 'home'), on('beta'))
    assert.deepEqual(r.active.map(c => c.id), ['beta'])
    assert.deepEqual(r.off.map(c => c.id), ['alpha'])
  } finally { s.done() }
})

test('an invalid manifest or entry is refused with a reason, the rest go on', async () => {
  const s = scratch()
  try {
    s.ext('home/extensions', 'nomanifest', undefined)
    s.ext('home/extensions', 'badjson', '{nope')
    s.ext('home/extensions', 'badid', m('Bad Id'))
    s.ext('home/extensions', 'noversion', { id: 'nv', displayName: 'x' })
    s.ext('home/extensions', 'noentry', m('noentry'), null)
    s.ext('home/extensions', 'ok', m('ok'))
    const r = await discoverUserExtensions(join(s.root, 'home'), on('ok', 'nv', 'noentry'))
    assert.deepEqual(r.active.map(c => c.id), ['ok'])
    assert.equal(r.refused.length, 5)
    assert.match(r.refused.find(x => x.folder.endsWith('nomanifest'))!.reason, /sem manifest/)
    assert.match(r.refused.find(x => x.folder.endsWith('badjson'))!.reason, /inválido/)
    assert.match(r.refused.find(x => x.folder.endsWith('badid'))!.reason, /id/)
    assert.match(r.refused.find(x => x.id === 'nv')!.reason, /version/)
    assert.match(r.refused.find(x => x.id === 'noentry')!.reason, /sem main/)
  } finally { s.done() }
})

test('a duplicated id refuses every folder that claims it', async () => {
  const s = scratch()
  try {
    s.ext('home/extensions', 'a', m('same'))
    const other = s.ext('elsewhere', 'b', m('same'))
    const r = await discoverUserExtensions(join(s.root, 'home'), { enabled: ['same'], dirs: [other] })
    assert.deepEqual(r.active, [])
    assert.equal(r.refused.length, 2)
    assert.match(r.refused[0]!.reason, /duplicado/)
  } finally { s.done() }
})

test('an entry that resolves outside its folder is refused', async (t) => {
  const s = scratch()
  try {
    const dir = s.ext('home/extensions', 'a', m('alpha'), null)
    const outside = join(s.root, 'outside.ts')
    writeFileSync(outside, '')
    try { symlinkSync(outside, join(dir, 'main.ts')) } catch { t.skip('symlinks not allowed here'); return }
    const r = await discoverUserExtensions(join(s.root, 'home'), on('alpha'))
    assert.deepEqual(r.active, [])
    assert.match(r.refused[0]!.reason, /fora da pasta/)
  } finally { s.done() }
})

test('readUserExtensionsSettings is tolerant', async () => {
  assert.deepEqual(readUserExtensionsSettings(undefined), { enabled: [], dirs: [] })
  assert.deepEqual(readUserExtensionsSettings({ userExtensions: { enabled: ['a', 'a', 3, ''], dirs: 'x' } }), { enabled: ['a'], dirs: [] })
})

const cand = (id: string): UserExtCandidate => ({ id, version: '1', displayName: id, folder: `/f/${id}`, entry: `/f/${id}/main.ts` })

test('a failing import or activate (throw or timeout) is isolated; logs go to [user:<id>]; dispose runs', async () => {
  const logs: string[] = []
  const disposed: string[] = []
  const mods: Record<string, UserExtModule | Error> = {
    good: { activate: main => { main.log('oi'); main.state.update('k', 1); return { dispose: () => { disposed.push('good') } } } },
    nomod: new Error('boom import'),
    throws: { activate: () => { throw new Error('boom activate') } },
    slow: { activate: () => new Promise(() => {}) },
    last: { activate: () => {}, deactivate: () => { disposed.push('last') } },
  }
  const memory = new Map<string, unknown>()
  const r = await loadUserExtensions(['good', 'nomod', 'throws', 'slow', 'last'].map(cand), {
    log: m => logs.push(m),
    stateOf: id => ({ get: <T>(k: string) => memory.get(`${id}.${k}`) as T | undefined, update: (k, v) => { memory.set(`${id}.${k}`, v) } }),
    importer: async entry => { const v = mods[entry.split('/')[2]!]!; if (v instanceof Error) throw v; return v },
    timeoutMs: 20,
  })
  assert.deepEqual(r.active, ['good', 'last'])
  assert.deepEqual(r.failed.map(f => f.id), ['nomod', 'throws', 'slow'])
  assert.match(r.failed[0]!.error, /import: boom import/)
  assert.match(r.failed[1]!.error, /activate: boom activate/)
  assert.match(r.failed[2]!.error, /passou de 20 ms/)
  assert.deepEqual(logs, ['[user:good] oi'])
  assert.equal(memory.get('good.k'), 1)
  r.dispose()
  assert.deepEqual(disposed, ['last', 'good'])
})

test('loadUserExtensions gives each extension the desks feed (inert by default)', async () => {
  const seen: unknown[] = []
  const mod: UserExtModule = { activate: main => { seen.push(main.desks.active()) } }
  const cand = { id: 'd', version: '1', displayName: 'd', folder: '/d', entry: '/d/main.ts' }
  const hub = { active: () => ({ id: 'z', name: 'Z', color: null, special: true, hex: '#aaaaaa' }), onDidChangeActive: () => ({ dispose() {} }) }
  const deps = { log() {}, stateOf: () => ({ get: () => undefined, update() {} }), importer: async () => mod }
  await loadUserExtensions([cand], deps)
  await loadUserExtensions([cand], { ...deps, desks: hub })
  assert.deepEqual(seen, [undefined, { id: 'z', name: 'Z', color: null, special: true, hex: '#aaaaaa' }])
})
