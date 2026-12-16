// The registry of the installed extensions (app/shared/installed-extensions.ts) and its reader (src/core/installed-extensions.ts):
// what is wrong is left out, or blocked, with a reason, the rest stays, and reading never throws.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readInstalledExtensions } from '../../src/core/installed-extensions.ts'
import { EXTENSION_API } from '../../app/shared/ext-manifest.ts'
import { EXTENSIONS_DIR, INSTALLED_FILE, isExternalId, isFilePath, parseInstalled, type InstalledEntry } from '../../app/shared/installed-extensions.ts'
import { EXTERNAL_PROBE, installExternal } from '../install-external-ext.ts'

const base = mkdtempSync(join(tmpdir(), 'tether-installed-'))
after(() => rmSync(base, { recursive: true, force: true }))
let homes = 0
const newHome = (): string => { const h = join(base, `h${homes++}`); mkdirSync(h); return h }
const SUM = 'a'.repeat(64)

/** A copy of the probe whose manifest is changed (undefined takes the key away). */
function variant(change: Record<string, unknown>, files: Record<string, string> = {}): string {
  const dir = newHome()
  const manifest = { id: 'other-probe', version: '1.0.0', displayName: 'Outra', hosts: ['main'], engines: { tether: '^1.0' }, access: ['nada'], ...change }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  copyFileSync(join(EXTERNAL_PROBE, 'main.js'), join(dir, 'main.js'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  return dir
}

describe('the registry of the installed extensions', () => {
  test('ids and paths: what could leave the folder, or not be a host, is refused', () => {
    for (const id of ['note', 'a', 'pomodoro-mesa', 'x1-2']) assert.ok(isExternalId(id), id)
    for (const id of ['', '1a', '0x1', 'A', 'a_b', 'a.b', '../a', 'a/b', 'a-', '-a', 'xn--a', 'enabled', 'disabled', 'core', 'a'.repeat(64), 7, undefined]) assert.ok(!isExternalId(id), String(id))
    for (const p of ['main.js', 'lib/a b.js', 'img/ação.svg', '.keep', 'a..b']) assert.ok(isFilePath(p), p)
    for (const p of ['', '/a', 'a/', 'a//b', '..', '../a', 'a/../b', './a', 'a\\b', 'C:/a', 'a:b', 'a.', 'a ', 'a\u0000b', 'a*']) assert.ok(!isFilePath(p), JSON.stringify(p))
  })

  test('a file that is not a registry, or of another format, gives none and says so', () => {
    for (const text of ['{', '[]', 'null', '{}', '{"v":2,"extensions":[]}', '{"v":1}', '{"v":1,"extensions":{}}']) {
      const r = parseInstalled(text)
      assert.deepEqual(r.entries, [], text)
      assert.deepEqual(r.failed.map(f => f.id), [INSTALLED_FILE], text)
    }
    assert.deepEqual(parseInstalled('{"v":1,"extensions":[]}'), { entries: [], failed: [] })
  })

  test('a wrong entry is left out, the others stay', () => {
    const good = { id: 'ok', version: '1', displayName: 'Ok', hosts: ['main'], paneTypes: [{ id: 'ok-pane', idPrefix: 'ok:', component: 'ok', tabComponent: 'ok-tab' }], digest: 'b'.repeat(16), source: 'C:/x', installedAt: '', files: { 'manifest.json': SUM } }
    const r = parseInstalled(JSON.stringify({ v: 1, extensions: [
      good, 7, { ...good, id: '../fora' }, { ...good, id: 'a', digest: '..' }, { ...good, id: 'b', files: { '../x.js': SUM } }, { ...good, id: 'c', files: { 'x.js': 'curto' } },
      { ...good, id: 'd', files: undefined }, { ...good, id: 'e', source: 1 }, { ...good, displayName: undefined, id: 'f' }, { ...good, id: 'g', hosts: ['janela'] }, { ...good, id: 'h', paneTypes: undefined },
      { ...good, id: 'i' }, { ...good, later: true },
    ] }))
    assert.deepEqual(r.entries, [good])
    assert.deepEqual(r.failed.map(f => f.id), ['?', '../fora', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'ok'])
    assert.match(r.failed.find(f => f.id === 'i')!.error, /guia inválida no registro: id precisa ser "i"/, 'a pane that is not its own')
    assert.equal(r.failed.at(-1)!.displayName, 'Ok', 'its row can be named')
    assert.equal(r.failed.at(-1)!.error, 'aparece duas vezes no registro')
  })
})

describe('reading the installed extensions', () => {
  const read = (home: string, taken: string[] = ['note']) => readInstalledExtensions(home, taken)
  const errorOf = async (home: string, taken?: string[]): Promise<string> => {
    const r = await read(home, taken)
    assert.deepEqual(r.extensions, [])
    assert.equal(r.failed.length, 1)
    return r.failed[0]!.error
  }
  /** Why the one installed is kept in the catalog with nothing to run; its manifest comes from the registry. */
  const blockedOf = async (home: string): Promise<string> => {
    const r = await read(home)
    assert.deepEqual(r.failed, [])
    assert.equal(r.extensions.length, 1)
    const [x] = r.extensions
    assert.deepEqual([x!.dir, x!.files, Object.keys(x!.manifest.contributes!)], ['', {}, ['paneTypes']])
    return x!.blocked!
  }

  test('without a registry there are none, and nothing is said', async () => {
    assert.deepEqual(await read(newHome()), { extensions: [], failed: [] })
    assert.deepEqual(await read(join(base, 'nowhere')), { extensions: [], failed: [] })
  })

  test('a good one comes with its manifest, its folder and its files', async () => {
    const home = newHome()
    const { entry } = installExternal(home, EXTERNAL_PROBE)
    const r = await read(home)
    assert.deepEqual(r.failed, [])
    const [x] = r.extensions
    assert.equal(x!.manifest.id, 'external-probe')
    assert.equal(x!.digest, entry.digest)
    assert.ok(x!.dir.endsWith(join(EXTENSIONS_DIR, 'external-probe', entry.digest)))
    assert.deepEqual(Object.keys(x!.files).sort(), ['daemon.js', 'lib/line.js', 'main.js', 'manifest.json', 'renderer.js', 'style.css'])
  })

  test('a malformed registry is told, never thrown', async () => {
    const home = newHome()
    mkdirSync(join(home, EXTENSIONS_DIR))
    writeFileSync(join(home, EXTENSIONS_DIR, INSTALLED_FILE), '{ nada')
    assert.match(await errorOf(home), /não é um JSON válido/)
  })

  test('an id the catalog has is refused; the other extension stays', async () => {
    const home = newHome()
    installExternal(home, variant({ id: 'note' }))
    installExternal(home, variant({}))
    const r = await read(home)
    assert.deepEqual(r.extensions.map(x => x.manifest.id), ['other-probe'])
    assert.deepEqual(r.failed, [{ id: 'note', error: 'este id já é de uma extensão do Tether', displayName: 'Outra' }])
    assert.deepEqual([r.apart?.map(m => m.id), r.removed], [['note'], undefined])
  })

  test('a wrong manifest, another id in it, a missing host file or folder: each with its reason', async () => {
    const cases: [string, RegExp, ((e: InstalledEntry) => InstalledEntry)?][] = [
      [variant({ displayName: undefined }), /manifest\.json inválido: displayName: precisa de um texto$/],
      [variant({ engines: { tether: '^2.0' } }), new RegExp(`engines\\.tether: ela foi feita para a versão 2\\.0 das extensões, e este Tether tem a ${EXTENSION_API.major}\\.${EXTENSION_API.minor}`)],
      [variant({ hosts: ['main', 'daemon'] }), /falta o arquivo daemon\.js/],
      [variant({}), /o id é other-probe/, e => ({ ...e, id: 'third-probe' })],
      [variant({}), /arquivo ausente ou fora da pasta: sumiu\.js/, e => ({ ...e, files: { ...e.files, 'sumiu.js': SUM } })],
      [variant({}), /a pasta instalada não existe/, e => ({ ...e, digest: 'f'.repeat(16) })],
      [variant({}), /registro sem manifest\.json/, e => ({ ...e, files: { 'main.js': SUM } })],
    ]
    for (const [source, reason, change] of cases) {
      const home = newHome()
      const { entry, dir } = installExternal(home, source, change)
      if (entry.id === 'third-probe') { // its own folder, so that only the manifest is wrong
        mkdirSync(join(home, EXTENSIONS_DIR, entry.id))
        copyVariant(dir, join(home, EXTENSIONS_DIR, entry.id, entry.digest))
      }
      assert.match(await blockedOf(home), reason)
    }
  })

  test('a file changed after the install: nothing of it is used, and its name, hosts and panes come from the registry', async () => {
    const home = newHome()
    const type = { id: 'other-probe-pane', idPrefix: 'other-probe:', component: 'other-probe', tabComponent: 'other-probe-tab', remote: 'pc-only' }
    const { dir } = installExternal(home, variant({ contributes: { paneTypes: [type] } }))
    assert.equal((await read(home)).extensions[0]!.blocked, undefined)
    writeFileSync(join(dir, 'main.js'), 'export const activate = () => {}\n')
    writeFileSync(join(dir, 'manifest.json'), '{}')
    assert.match(await blockedOf(home), /^mudou desde que foi instalada \((main\.js|manifest\.json)\)$/)
    const { manifest } = (await read(home)).extensions[0]!
    assert.deepEqual([manifest.id, manifest.displayName, manifest.hosts], ['other-probe', 'Outra', ['main']])
    const { optionsOf: _optionsOf, ...pane } = manifest.contributes!.paneTypes![0]!
    assert.deepEqual(pane, type)
  })

  test('opened without the ones from outside: all blocked by that reason, and no file of theirs is read', async () => {
    const home = newHome()
    installExternal(home, variant({}), e => ({ ...e, digest: 'f'.repeat(16) })) // a folder that is not there
    const r = await readInstalledExtensions(home, [], 'sem as de fora')
    assert.deepEqual(r.extensions.map(x => x.blocked), ['sem as de fora'])
  })

  test('a link that leaves the folder is refused, be it inside it or the folder itself', async () => {
    const outside = newHome()
    writeFileSync(join(outside, 'x.js'), '')
    const home = newHome()
    const { dir } = installExternal(home, variant({}), e => ({ ...e, files: { ...e.files, 'out/x.js': SUM } }))
    symlinkSync(outside, join(dir, 'out'), 'junction')
    assert.match(await blockedOf(home), /arquivo ausente ou fora da pasta: out\/x\.js/)

    const other = newHome()
    const linked = installExternal(other, variant({}), e => ({ ...e, digest: 'e'.repeat(16) }))
    symlinkSync(linked.dir, join(other, EXTENSIONS_DIR, 'other-probe', 'e'.repeat(16)), 'junction')
    assert.match(await blockedOf(other), /a pasta instalada leva para outro lugar/)
  })
})

/** The two files of a variant in another folder (a link to it would be refused for being one). */
function copyVariant(from: string, to: string): void {
  mkdirSync(to)
  for (const f of ['manifest.json', 'main.js']) copyFileSync(join(from, f), join(to, f))
}

describe('names Windows keeps, and names the product uses', () => {
  test('a reserved name is no id and no part of a path, in any case, with or without an extension', () => {
    for (const id of ['con', 'prn', 'aux', 'nul', 'com0', 'com1', 'com9', 'lpt0', 'lpt9']) assert.ok(!isExternalId(id), id)
    for (const id of ['console', 'nullable', 'com10', 'con-x', 'lpt']) assert.ok(isExternalId(id), id)
    for (const p of ['con', 'CON', 'nul.txt', 'NUL .js', 'a/Aux/b.js', 'lib/com1.tar.gz', 'com\u00b9', 'LPT\u00b2.x', 'COM\u00b3', 'conin$', 'CONOUT$.log', 'lpt0', 'com5.', 'prn  .a']) assert.ok(!isFilePath(p), p)
    for (const p of ['console.js', 'nullable.js', 'com10.js', 'lib/aux-a/b.js', 'xcon', 'con-a.js', 'lpt.js', 'a.nul', 'com\u2074']) assert.ok(isFilePath(p), p)
  })

  test('the registry says which part of a path is reserved', () => {
    const entry = { id: 'ok', version: '1', displayName: 'Ok', hosts: ['main'], paneTypes: [], digest: 'b'.repeat(16), source: 'C:/x', installedAt: '', files: { 'lib/NUL.txt': SUM } }
    const [failed] = parseInstalled(JSON.stringify({ v: 1, extensions: [entry] })).failed
    assert.equal(failed!.error, 'caminho recusado: lib/NUL.txt ("NUL.txt" é um nome reservado do Windows)')
  })

  test('on loading, an extension whose id or panes the product uses is left out with the cause, and the others stay', async () => {
    const pane = (t: Record<string, string>) => ({ id: 'quick', idPrefix: 'quick:', component: 'quick', tabComponent: 'quick-tab', remote: 'pc-only', ...t })
    const home = newHome()
    installExternal(home, variant({ id: 'quick', contributes: { paneTypes: [pane({ idPrefix: 'quick-actions:' })] } }))
    installExternal(home, variant({ id: 'terminal' }))
    installExternal(home, variant({ id: 'fine', contributes: { paneTypes: [{ ...pane({ id: 'fine', idPrefix: 'fine:', component: 'fine', tabComponent: 'fine-tab' }) }] } }))
    const r = await readInstalledExtensions(home, ['note'])
    assert.deepEqual(r.extensions.map(x => x.manifest.id), ['fine'])
    assert.deepEqual(r.failed.map(f => f.id).sort(), ['quick', 'terminal'])
    assert.match(r.failed.find(f => f.id === 'quick')!.error, /"quick-actions:" já é de uma guia do Tether/)
    assert.match(r.failed.find(f => f.id === 'terminal')!.error, /"terminal" já é nome de uma guia do Tether/)
  })

  test('one left out gives the identity of its panes, of any build, whichever the clash; a tether without it gives the extension back', async () => {
    const identity = (name: string) => ({ id: name, idPrefix: `${name}:`, component: name, tabComponent: `${name}-tab` })
    const former = (names: string[]) => (e: InstalledEntry): InstalledEntry => ({ ...e, formerPanes: names.map(identity) })
    const home = newHome()
    installExternal(home, variant({ id: 'fine', displayName: 'Fina', contributes: { paneTypes: [{ ...identity('fine'), remote: 'pc-only' }] } }), former(['fine-old']))
    installExternal(home, variant({ id: 'quick', contributes: { paneTypes: [{ ...identity('quick'), idPrefix: 'quick-actions:', remote: 'pc-only' }] } }), former(['quick-old']))
    const r = await readInstalledExtensions(home, ['fine'])
    assert.deepEqual([r.extensions, r.failed.map(f => f.id).sort(), r.removed], [[], ['fine', 'quick'], undefined])
    assert.deepEqual(r.apart!.map(m => [m.id, m.displayName, m.contributes!.paneTypes!.map(t => t.idPrefix)]), [['fine', 'Fina', ['fine:', 'fine-old:']], ['quick', 'Outra', ['quick-actions:', 'quick-old:']]])
    const back = await readInstalledExtensions(home, [])
    assert.deepEqual([back.extensions.map(x => [x.manifest.id, x.blocked]), back.apart!.map(m => m.id)], [[['fine', undefined]], ['quick']])
  })

  test('the panes an older build declared are not read against the product: they only keep their place', async () => {
    const home = newHome()
    installExternal(home, variant({ id: 'fine' }), e => ({ ...e, formerPanes: [{ id: 'fine-old', idPrefix: 'fine-old:', component: 'fine-old', tabComponent: 'fine-old-tab' }] }))
    const r = await readInstalledExtensions(home, ['note'])
    assert.deepEqual([r.failed, r.extensions.length, r.extensions[0]!.former?.contributes?.paneTypes?.length], [[], 1, 1])
  })
})
