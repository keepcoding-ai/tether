// The extension model's static discovery (F9 §2.5): every extensions/<id>/ entry file (renderer.ts, main.ts,
// daemon.ts) must be listed in its host's committed index, the manifest's `hosts` must match the files, and the
// import rule holds (an extension never imports app/renderer/main.ts; the core imports extensions only through the
// indexes and the catalog, index.manifests.ts, which lists every manifest and nothing else; the probes' manifests, index.manifests.test-build.ts, only
// from the app's two bundled entries). Also the shared activation (app/shared/ext-activation.ts): each host's own entries
// by their state, order by `requires`, a failure is isolated.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { activateExtensions, activationOrder } from '../../app/shared/ext-activation.ts'
import type { ProductExtensions } from '../../app/shared/ext-product.ts'
import { resolveExtensions, type ExtensionChoices } from '../../app/shared/ext-state.ts'
import { DisposableStore, toDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import * as pollRules from '../../extensions/channels/rules.ts'
import * as remoteProjection from '../../src/remote/projection.ts'
import { HOSTS, type ExtensionEntry, type Host } from '../../extensions/types.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const extDir = join(root, 'extensions')

export interface ExtFolder { id: string; files: string[]; hosts?: readonly Host[] }

/** What is wrong with the indexes, given the folders and each host's index text. */
export function auditIndexes(folders: ExtFolder[], indexText: Record<Host, string>): string[] {
  const problems: string[] = []
  for (const f of folders) {
    if (!f.files.includes('manifest.ts')) problems.push(`${f.id}: sem manifest.ts`)
    for (const host of HOSTS) {
      const has = f.files.includes(`${host}.ts`)
      if (has && !indexText[host].includes(`'./${f.id}/${host}.ts'`)) problems.push(`${f.id}: ${host}.ts fora de index.${host}.ts`)
      if (!has && indexText[host].includes(`'./${f.id}/${host}.ts'`)) problems.push(`${f.id}: index.${host}.ts aponta para ${host}.ts inexistente`)
      if (f.hosts && has !== f.hosts.includes(host)) problems.push(`${f.id}: manifest.hosts e ${host}.ts não batem`)
    }
  }
  return problems
}

/** The only files that import the probes' manifests: bundled with the define that drops them. */
const TEST_BUILD_ENTRIES = ['app/main/main.ts', 'app/renderer/main.ts']

function realFolders(): ExtFolder[] {
  return readdirSync(extDir).filter(n => statSync(join(extDir, n)).isDirectory()).map(id => {
    const files = readdirSync(join(extDir, id))
    const manifest = files.includes('manifest.ts') ? readFileSync(join(extDir, id, 'manifest.ts'), 'utf8') : ''
    const m = /hosts:\s*\[([^\]]*)\]/.exec(manifest)
    const hosts = m ? (m[1]!.match(/'(renderer|main|daemon)'/g) ?? []).map(s => s.slice(1, -1) as Host) : undefined
    return { id, files, ...(hosts ? { hosts } : {}) }
  })
}

const indexes = (): Record<Host, string> => ({
  renderer: readFileSync(join(extDir, 'index.renderer.ts'), 'utf8'),
  main: readFileSync(join(extDir, 'index.main.ts'), 'utf8'),
  daemon: readFileSync(join(extDir, 'index.daemon.ts'), 'utf8'),
})

function tsFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts')).map(f => join(dir, f))
}

describe('extension indexes', () => {
  test('every extensions/<id>/ entry is in its host index and matches its manifest', () => {
    assert.deepEqual(auditIndexes(realFolders(), indexes()), [])
  })

  test('the audit catches a missing entry, a dangling one and a hosts mismatch', () => {
    const empty = { renderer: '', main: '', daemon: '' }
    assert.deepEqual(auditIndexes([{ id: 'note', files: ['manifest.ts', 'renderer.ts'], hosts: ['renderer'] }], empty), ['note: renderer.ts fora de index.renderer.ts'])
    assert.deepEqual(auditIndexes([{ id: 'note', files: ['manifest.ts', 'renderer.ts'], hosts: ['renderer'] }], { ...empty, renderer: `import * as x from './note/renderer.ts'` }), [])
    assert.deepEqual(auditIndexes([{ id: 'x', files: ['manifest.ts'], hosts: [] }], { ...empty, main: `'./x/main.ts'` }), ['x: index.main.ts aponta para main.ts inexistente'])
    assert.deepEqual(auditIndexes([{ id: 'y', files: ['manifest.ts', 'daemon.ts'], hosts: [] }], { ...empty, daemon: `'./y/daemon.ts'` }), ['y: manifest.hosts e daemon.ts não batem'])
    assert.deepEqual(auditIndexes([{ id: 'z', files: [] }], empty), ['z: sem manifest.ts'])
  })

  test('the catalog has every folder once, every id of the host indexes, and imports only manifests', () => {
    const ids = manifests.map(m => m.id)
    assert.deepEqual([...ids].sort(), realFolders().map(f => f.id).sort())
    const text = indexes()
    for (const host of HOSTS) {
      const inIndex = [...text[host].matchAll(/from '\.\/([^/']+)\/[^']+'/g)].map(m => m[1]!)
      assert.ok(inIndex.length > 0, host)
      assert.deepEqual(inIndex.filter(id => !ids.includes(id)), [], host)
    }
    const catalog = readFileSync(join(extDir, 'index.manifests.ts'), 'utf8')
    for (const [, spec] of catalog.matchAll(/from '([^']+)'/g)) assert.match(spec!, /^\.\/(types|[^/]+\/manifest)\.ts$/)
  })

  test('no extension imports the renderer entry; the core imports extensions only through the indexes and the catalog', () => {
    const importsOf = (file: string): string[] => [...readFileSync(file, 'utf8').matchAll(/from\s+'([^']+)'/g)].map(m => m[1]!)
    for (const file of tsFiles(extDir)) {
      for (const spec of importsOf(file)) assert.ok(!/app\/renderer\/main\.ts$/.test(spec), `${relative(root, file)} importa ${spec}`)
    }
    for (const dir of ['app', 'src']) {
      for (const file of tsFiles(join(root, dir)).filter(f => !f.includes('node_modules') && !f.includes(`${join('app', 'dist')}`))) {
        for (const spec of importsOf(file)) {
          if (!spec.includes('extensions/')) continue
          if (/extensions\/index\.manifests\.test-build\.ts$/.test(spec) && TEST_BUILD_ENTRIES.includes(relative(root, file).replaceAll('\\', '/'))) continue
          assert.match(spec, /extensions\/(index\.(renderer|main|daemon|manifests)|types)\.ts$/, `${relative(root, file)} importa ${spec}`)
        }
      }
    }
  })
})

test('the probes\' manifests are imported only by the two bundled entries', () => {
  const importers = ['app', 'src', 'extensions', 'bin'].flatMap(d => tsFiles(join(root, d)))
    .filter(f => !f.includes('node_modules') && /from\s+'[^']*index\.manifests\.test-build\.ts'/.test(readFileSync(f, 'utf8')))
    .map(f => relative(root, f).replaceAll('\\', '/'))
  assert.deepEqual(importers.sort(), TEST_BUILD_ENTRIES)
})

describe('extension activation', () => {
  const entry = (id: string, requires: string[] = [], activate: ExtensionEntry<string>['activate'] = () => []): ExtensionEntry<string> =>
    ({ manifest: { id, version: '0.0.1', displayName: id, hosts: ['renderer'], requires }, activate })

  const NONE: ProductExtensions = { builtin: [], default: [], companions: {} }
  /** The states of `list` (plus `elsewhere`, known but with no entry here), every one of them on by choice. */
  const allOn = (list: readonly ExtensionEntry<string>[], elsewhere: ExtensionEntry<string>[] = []) => {
    const catalog = [...list, ...elsewhere].map(e => e.manifest)
    return resolveExtensions(catalog, { enabled: catalog.map(m => m.id), disabled: [] }, NONE)
  }
  const activate = (list: readonly ExtensionEntry<string>[], states: ReturnType<typeof allOn>) => {
    const orig = console.error
    console.error = () => {}
    try { return activateExtensions(list, id => id, new DisposableStore(), states) } finally { console.error = orig }
  }

  test('each host activates its own entries by level and choice', () => {
    const product: ProductExtensions = { builtin: ['core'], default: ['for-agents', 'channels'], companions: { conductor: 'for-agents' } }
    const main = [entry('core'), entry('conductor', ['for-agents']), entry('efforts', ['channels'])]
    const renderer = [entry('for-agents'), entry('efforts', ['channels']), entry('channels')]
    const catalog = [...main, entry('for-agents'), entry('channels')].map(e => e.manifest)
    const run = (c: Partial<ExtensionChoices>) => {
      const states = resolveExtensions(catalog, { enabled: [], disabled: [], ...c }, product)
      return [main, renderer].map(list => { const r = activate(list, states); assert.deepEqual(r.failed, []); return [r.active, r.disabled] })
    }
    assert.deepEqual(run({}), [[['core', 'conductor'], ['efforts']], [['for-agents', 'channels'], ['efforts']]])
    assert.deepEqual(run({ enabled: ['efforts'] }), [[['core', 'conductor', 'efforts'], []], [['for-agents', 'channels', 'efforts'], []]], 'on, also where what it requires has no entry')
    assert.deepEqual(run({ disabled: ['core'] })[0], [['core', 'conductor'], ['efforts']], 'a builtin ignores the choice')
    assert.deepEqual(run({ disabled: ['for-agents'] }), [[['core'], ['conductor', 'efforts']], [['channels'], ['for-agents', 'efforts']]], 'the companion follows')
    assert.deepEqual(run({ enabled: ['efforts'], disabled: ['channels'] }), [[['core', 'conductor'], ['efforts']], [['for-agents'], ['efforts', 'channels']]], 'blocked is off, not failed')
  })

  test('a requirement that fails to activate here takes its dependents down; one with no entry here does not', () => {
    const bad = entry('bad', [], () => { throw new Error('quebrou') })
    const list = [entry('c', ['b']), entry('b', ['bad']), bad, entry('alone', ['elsewhere'])]
    assert.deepEqual(activate(list, allOn(list, [entry('elsewhere')])), {
      active: ['alone'], disabled: [],
      failed: [{ id: 'bad', error: 'quebrou' }, { id: 'b', error: 'requer bad, que não está ativa' }, { id: 'c', error: 'requer b, que não está ativa' }],
    })
  })

  test('an error of the rule, or an entry outside the catalog, fails with its reason', () => {
    const list = [entry('x', ['zz']), entry('y', ['x']), entry('loop', ['loop'])]
    assert.deepEqual(activate([...list, entry('stray')], allOn(list)).failed, [
      { id: 'x', error: 'requer zz, que não existe' },
      { id: 'y', error: 'requer x, que não está ativa' },
      { id: 'loop', error: 'dependência circular' },
      { id: 'stray', error: 'fora do catálogo de extensões' },
    ])
  })

  test('activation follows `requires`, stable by index; unknown or circular requirements fail', () => {
    const list = [entry('b', ['a']), entry('a'), entry('c', ['zz']), entry('d', ['e']), entry('e', ['d'])]
    const { ordered, failed } = activationOrder(list, allOn(list))
    assert.deepEqual(ordered.map(e => e.manifest.id), ['a', 'b'])
    assert.deepEqual(failed.map(f => f.id).sort(), ['c', 'd', 'e'])
  })

  test('a throwing activate is isolated and its disposables released; the rest activate; the store disposes them', () => {
    const log: string[] = []
    const store = new DisposableStore()
    const orig = console.error
    console.error = () => {}
    try {
      const list = [
        entry('ok', [], api => [toDisposable(() => log.push(`off ${api}`))]),
        entry('bad', [], () => { throw new Error('quebrou') }),
        { ...entry('dep', ['ok'], () => []), deactivate: () => { log.push('deactivate dep') } },
      ]
      const result = activateExtensions(list, id => `api:${id}`, store, allOn(list))
      assert.deepEqual(result.active, ['ok', 'dep'])
      assert.deepEqual(result.failed, [{ id: 'bad', error: 'quebrou' }])
    } finally { console.error = orig }
    store.dispose()
    assert.deepEqual(log.sort(), ['deactivate dep', 'off api:ok'])
  })
})

describe('poll limits copied into src/remote', () => {
  test('projection.ts keeps the same poll caps as channels/rules.ts', () => {
    for (const k of ['POLL_QUESTION_MAX', 'POLL_OPTION_MAX', 'POLL_REASON_MAX'] as const) assert.equal(remoteProjection[k], pollRules[k], k)
  })
})
