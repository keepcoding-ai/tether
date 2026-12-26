// Installing, updating, going back and taking out an extension from outside (app/main/extension-install.ts over
// src/core/extension-install.ts), on a real home with the real file operations; the trash is a folder.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExtensionInstall } from '../../app/main/extension-install.ts'
import { ExternalBoot } from '../../app/main/external-boot.ts'
import { PaneRegistry, standInTypes, type PaneLayout, type StandInWhy } from '../../app/renderer/pane-registry.ts'
import type { InspectResult, InstallOutcome, OutsideList, Question, QuestionResult } from '../../app/shared/extension-install.ts'
import { EXTENSIONS_DIR, INSTALLED_FILE, readRegistry, type InstalledRegistry } from '../../app/shared/installed-extensions.ts'
import { chooseExtension, resolveExtensions, type ExtensionChoices } from '../../app/shared/ext-state.ts'
import type { ProductExtensions } from '../../app/shared/ext-product.ts'
import { MAX_BYTES, MAX_FILES, STAGING_DIR } from '../../src/core/extension-install.ts'
import { readInstalledExtensions, type InstalledExtensions } from '../../src/core/installed-extensions.ts'
import { Executor } from '../../src/exec/executor.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'

const base = mkdtempSync(join(tmpdir(), 'tether-ext-install-'))
const exec = new Executor({ mode: 'inline' })
after(async () => { await exec.close(); rmSync(base, { recursive: true, force: true }) })
let dirs = 0
const newDir = (): string => { const d = join(base, `d${dirs++}`); mkdirSync(d); return d }
const OURS: ExtensionManifest = { id: 'note', version: '1', displayName: 'Nota', hosts: ['renderer'] }
const PANE = { id: 'probe-pane', idPrefix: 'probe:', component: 'probe', tabComponent: 'probe-tab', remote: 'pc-only' }

/** Writes the folder of an extension, over what is there. */
function source(dir: string, change: Record<string, unknown> = {}, files: Record<string, string> = {}): string {
  const manifest = { id: 'probe', version: '1.0.0', displayName: 'Sonda', hosts: ['main'], engines: { tether: '^1.0' }, access: ['lê as notas'], contributes: { paneTypes: [PANE] }, ...change }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  for (const [name, text] of Object.entries({ 'main.js': 'export function activate() {}', ...files })) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

type Card = Extract<InspectResult, { kind: 'card' }>

/** An app started over `home`, with the choices of its settings.json. */
async function start(home: string, choices: ExtensionChoices = { enabled: [], disabled: [] }, opts: { settingsBroken?: boolean; ours?: readonly ExtensionManifest[]; product?: ProductExtensions } = {}) {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const ipc = { handle: (ch: string, fn: unknown) => { handlers.set(ch, fn as never) }, on: () => {} }
  const ours = [OURS, ...opts.ours ?? []]
  const installed: InstalledExtensions = await readInstalledExtensions(home, ours.map(m => m.id))
  const catalog = [...ours, ...installed.extensions.map(x => x.manifest)]
  const product: ProductExtensions = opts.product ?? { builtin: [], default: ['note'], companions: {} }
  const state = { choices, refuse: false, trashed: [] as string[] }
  const lines: string[] = []
  const setEnabled = (id: string, on: boolean): void => { if (!opts.settingsBroken) state.choices = chooseExtension(install.nextCatalog(catalog), state.choices, product, id, on) }
  const isOn = (id: string): boolean => resolveExtensions(install.nextCatalog(catalog), state.choices, product).get(id)?.state === 'on'
  const boot = new ExternalBoot({
    home, exec, ipc: ipc as never, log: m => { lines.push(m) }, isOn, turnOff: id => { setEnabled(id, false) },
    discard: () => {}, settled: async () => {}, reloadWindow: () => {},
  })
  const install: ExtensionInstall = new ExtensionInstall({
    home, exec, ipc: ipc as never, log: m => { lines.push(m) }, taken: ours.map(m => m.id),
    guard: { hold: async () => ({ live: () => true, release: () => {} }) }, // what it guards: ext.install-hold.test.ts
    trash: async path => {
      if (state.refuse) throw new Error('recusado')
      const to = join(newDir(), 'lixeira')
      renameSync(path, to)
      state.trashed.push(to)
    },
    choose: (id, on) => { setEnabled(id, on); if (on) boot.turnedOn(state.choices.enabled); return on === state.choices.enabled.includes(id) },
    choices: () => ({ catalog, choices: state.choices, product, faults: boot.report()?.faults.map(f => f.id) ?? [] }),
    replaced: (id, digest) => boot.replaced(id, digest),
  })
  if (installed.extensions.length) await boot.begin(installed)
  install.begin(installed)
  const ask = <T>(name: string, arg?: unknown): Promise<T> => Promise.resolve(handlers.get(`extensions:outside-${name}`)!({}, arg) as T)
  const card = async (a: { folder?: string; id?: string }): Promise<Card> => {
    const r = await ask<InspectResult>('inspect', a)
    assert.equal(r.kind, 'card', JSON.stringify(r))
    return r as Card
  }
  const put = async (a: { folder?: string; id?: string }): Promise<void> => { assert.deepEqual(await ask('confirm', (await card(a)).token), { ok: true }) }
  const open = async <A extends Question['act']>(act: A, id: unknown): Promise<{ token: string; question: Extract<Question, { act: A }> }> => {
    const q = await ask<QuestionResult>('ask', { act, id })
    assert.ok(q.ok, JSON.stringify(q))
    return q as never
  }
  /** Her yes to the question of it. */
  const yes = async (act: Question['act'], id: unknown): Promise<InstallOutcome> => { const q = await ask<QuestionResult>('ask', { act, id }); return q.ok ? ask('confirm', q.token) : q }
  return {
    boot, install, installed, state, lines, isOn, ask, card, put, open,
    list: () => ask<OutsideList>('list'),
    act: (name: 'confirm' | Question['act'], arg: unknown) => (name === 'confirm' ? ask<InstallOutcome>(name, arg) : yes(name, arg)),
  }
}
const newHome = (): string => newDir()
const at = (home: string, ...path: string[]): string => join(home, EXTENSIONS_DIR, ...path)
const registry = (home: string): InstalledRegistry => JSON.parse(readFileSync(at(home, INSTALLED_FILE), 'utf8')) as InstalledRegistry
const entryOf = (home: string) => registry(home).extensions[0]!
const staged = (home: string): string[] => (existsSync(at(home, STAGING_DIR)) ? readdirSync(at(home, STAGING_DIR)) : [])
const builds = (home: string): string[] => readdirSync(at(home, 'probe')).sort()

describe('looking before confirming', () => {
  test('a folder is copied and read from the copy; .git and node_modules stay out; nothing is installed yet', async () => {
    const home = newHome()
    const app = await start(home)
    const folder = source(newDir(), {}, { 'lib/a.js': '1', '.git/HEAD': 'x', 'node_modules/x/i.js': 'x', 'lib/node_modules/y.js': 'y' })
    const { token, card } = await app.card({ folder })
    assert.deepEqual(card, { id: 'probe', displayName: 'Sonda', version: '1.0.0', source: folder, hosts: ['main'], access: ['lê as notas'], adds: { commands: 0, keys: 0, pads: 0, panes: 1 } })
    assert.deepEqual(staged(home), [token])
    assert.deepEqual(readdirSync(at(home, STAGING_DIR, token), { recursive: true }).map(f => String(f).replaceAll('\\', '/')).sort(), ['lib', 'lib/a.js', 'main.js', 'manifest.json'])
    assert.ok(!existsSync(at(home, INSTALLED_FILE)))
    await app.ask('cancel', 'outro')
    assert.equal(staged(home).length, 1, 'another token drops nothing')
    await app.ask('cancel', token)
    assert.deepEqual(staged(home), [])
    assert.equal((await app.act('confirm', token)).ok, false)
  })

  test('what is confirmed is what was shown: the folder changed or gone meanwhile makes no difference, and the next start runs it', async () => {
    const home = newHome()
    const app = await start(home)
    const folder = source(newDir())
    const { token } = await app.card({ folder })
    source(folder, { version: '6.6.6' }, { 'main.js': 'trocado', 'novo.js': 'x' })
    assert.deepEqual(await app.act('confirm', token), { ok: true })
    const entry = entryOf(home)
    assert.deepEqual([entry.version, entry.source, Object.keys(entry.files), entry.paneTypes], ['1.0.0', folder, ['main.js', 'manifest.json'], [{ id: 'probe-pane', idPrefix: 'probe:', component: 'probe', tabComponent: 'probe-tab' }]])
    assert.match(entry.digest, /^[a-f0-9]{16}$/)
    assert.equal(readFileSync(at(home, 'probe', entry.digest, 'main.js'), 'utf8'), 'export function activate() {}')
    assert.equal(readFileSync(at(home, 'package.json'), 'utf8'), '{"type":"module"}')
    assert.deepEqual(staged(home), [])
    const next = await readInstalledExtensions(home, [OURS.id])
    assert.deepEqual([next.failed, next.extensions.map(x => [x.manifest.id, x.blocked, x.digest])], [[], [['probe', undefined, entry.digest]]])
  })

  test('a token is good once, only for the copy on screen, and not for a copy that was touched', async () => {
    const home = newHome()
    const app = await start(home)
    const one = await app.card({ folder: source(newDir()) })
    const two = await app.card({ folder: source(newDir(), { version: '2.0.0' }) })
    assert.deepEqual(staged(home), [two.token], 'the one left behind is dropped')
    for (const bad of [one.token, undefined, 7, {}]) assert.equal((await app.act('confirm', bad)).ok, false)
    assert.ok(!existsSync(at(home, INSTALLED_FILE)))
    assert.deepEqual(await app.act('confirm', two.token), { ok: true })
    const again = await app.act('confirm', two.token)
    assert.match((again as { message: string }).message, /já foi usada/)

    const third = await app.card({ folder: source(newDir(), { version: '3.0.0' }) })
    writeFileSync(at(home, STAGING_DIR, third.token, 'main.js'), 'outro código')
    assert.match((await app.act('confirm', third.token) as { message: string }).message, /mudaram antes de instalar/)
    assert.deepEqual([entryOf(home).version, staged(home)], ['2.0.0', []])
  })

  test('everything wrong with it is told at once, with its field, and there is no token', async () => {
    const home = newHome()
    const app = await start(home)
    const see = async (folder: string, id?: string) => {
      const r = await app.ask<InspectResult>('inspect', { folder, ...(id ? { id } : {}) })
      assert.equal(r.kind, 'problems', JSON.stringify(r))
      return (r as Extract<InspectResult, { kind: 'problems' }>)
    }
    const many = await see(source(newDir(), { version: '', access: undefined, hosts: ['main', 'renderer'], engines: { tether: '^9.0' } }))
    assert.deepEqual(many.problems.map(p => p.field), ['version', 'engines.tether', 'access', 'hosts'])
    assert.match(many.problems.at(-1)!.cause, /renderer\.js/)
    assert.equal(many.name, 'Sonda')
    const ours = await see(source(newDir(), { id: 'note', contributes: undefined }))
    assert.deepEqual([ours.problems.length, ours.problems[0]!.field, /do Tether/.test(ours.problems[0]!.cause)], [1, 'id', true])
    const torn = newDir()
    writeFileSync(join(torn, 'manifest.json'), '{')
    assert.match((await see(torn)).problems[0]!.cause, /JSON/)
    assert.deepEqual(staged(home), [])
  })

  test('a reserved name of Windows, and a name the product uses, are refused with the cause, and nothing is kept', async () => {
    const home = newHome()
    const app = await start(home)
    const see = async (change: Record<string, unknown>) => {
      const r = await app.ask<InspectResult>('inspect', { folder: source(newDir(), change) })
      assert.equal(r.kind, 'problems', JSON.stringify(r))
      return (r as Extract<InspectResult, { kind: 'problems' }>).problems.map(p => [p.field, p.cause])
    }
    assert.deepEqual(await see({ id: 'con', contributes: undefined }), [['id', '"con" é um nome reservado do Windows: escolha outro']])
    assert.deepEqual(await see({ id: 'terminal', contributes: undefined }), [['id', '"terminal" já é nome de uma guia do Tether: escolha outro']])
    const quick = { id: 'quick', contributes: { paneTypes: [{ id: 'quick', idPrefix: 'quick-actions:', component: 'quick', tabComponent: 'quick-tab', remote: 'pc-only' }] } }
    assert.deepEqual(await see(quick), [['contributes.paneTypes[0].idPrefix', '"quick-actions:" já é de uma guia do Tether: escolha outro']])
    assert.deepEqual(staged(home), [])
  })

  test('a link, a name that cannot be installed, too much, and a folder that is not one are refused', async () => {
    const home = newHome()
    const app = await start(home)
    const refused = async (folder: unknown): Promise<string> => {
      const r = await app.ask<InspectResult>('inspect', { folder })
      assert.equal(r.kind, 'error', JSON.stringify(r))
      assert.deepEqual(staged(home), [])
      return (r as { message: string }).message
    }
    const elsewhere = newDir()
    writeFileSync(join(elsewhere, 'segredo.txt'), 'x')
    const linked = source(newDir())
    symlinkSync(elsewhere, join(linked, 'img'), 'junction')
    assert.match(await refused(linked), /atalho.*\(img\)/)
    const root = join(newDir(), 'pasta')
    symlinkSync(source(newDir()), root, 'junction')
    assert.match(await refused(root), /atalho/)

    const modules = source(newDir())
    symlinkSync(elsewhere, join(modules, 'node_modules'), 'junction')
    await app.ask('cancel', (await app.card({ folder: modules })).token)

    const big = source(newDir())
    writeFileSync(join(big, 'a.bin'), Buffer.alloc(MAX_BYTES))
    assert.match(await refused(big), /50 MB/)
    const many = source(newDir())
    for (let i = 0; i < MAX_FILES; i++) writeFileSync(join(many, `${i}.txt`), '')
    assert.match(await refused(many), /2\.000 arquivos/)

    assert.match(await refused(newDir()), /manifest\.json/)
    assert.match(await refused(join(base, 'nada')), /não existe/)
    for (const bad of ['relativa', 7, undefined]) assert.match(await refused(bad), /Escolha uma pasta/)
  })

  test('copies a process that fell left waiting go at the next start', async () => {
    const home = newHome()
    const app = await start(home)
    await app.card({ folder: source(newDir()) })
    assert.equal(staged(home).length, 1)
    const next = await start(home)
    await next.install.settled()
    assert.deepEqual(staged(home), [])
  })
})

describe('installing', () => {
  test('it is on for the next start, with what it needs, whatever the choice was before', async () => {
    const home = newHome()
    const app = await start(home, { enabled: [], disabled: ['probe', 'note'] })
    await app.put({ folder: source(newDir(), { requires: ['note'], description: 'Uma sonda' }) })
    assert.deepEqual(app.state.choices, { enabled: ['probe', 'note'], disabled: [] })
    assert.deepEqual(await app.list(), { installed: [{ id: 'probe', displayName: 'Sonda', version: '1.0.0', description: 'Uma sonda', hosts: ['main'], requires: ['note'], source: entryOf(home).source, run: 'new' }], removed: [], apart: [] })
    const next = await start(home, app.state.choices)
    assert.equal((await next.list()).installed[0]!.run, 'same')
  })

  test('a settings.json that cannot be written is told: installed, and off', async () => {
    const app = await start(newHome(), undefined, { settingsBroken: true })
    const r = await app.act('confirm', (await app.card({ folder: source(newDir()) })).token) as { ok: true; note?: string }
    assert.ok(r.ok)
    assert.match(r.note!, /ficou desligada/)
  })

  test('the acts run one at a time, in order', async () => {
    const home = newHome()
    const app = await start(home)
    const { token } = await app.card({ folder: source(newDir()) })
    const other = source(newDir(), { id: 'other', displayName: 'Outra', contributes: undefined })
    const [a, b, c, d] = await Promise.all([app.act('confirm', token), app.act('confirm', token), app.card({ folder: other }), app.act('remove', 'probe')])
    assert.deepEqual([a.ok, b.ok, c.card.id, d.ok], [true, false, 'other', true])
    assert.deepEqual([registry(home).extensions, registry(home).removed!.map(r => r.id)], [[], ['probe']])
  })
})

describe('what an extension needs goes on only as the card said', () => {
  const FAR: ExtensionManifest = { id: 'far', version: '1', displayName: 'Longe', hosts: ['main'], requires: ['note'] }
  const ours = [FAR]
  const NOTE_OFF = { id: 'note', displayName: 'Nota', off: 'person' } as const, FAR_OFF = { id: 'far', displayName: 'Longe' } as const
  /** An app with version 1.0.0, that needs nothing, since an earlier start. */
  async function withOne(choices: ExtensionChoices) {
    const home = newHome(), folder = source(newDir())
    await (await start(home)).put({ folder })
    return { home, folder, app: await start(home, choices, { ours }) }
  }

  test('installing: all of it, also what the needed one needs, and what the person had turned off', async () => {
    const app = await start(newHome(), { enabled: [], disabled: ['note'] }, { ours })
    const { token, card } = await app.card({ folder: source(newDir(), { requires: ['far'] }) })
    assert.deepEqual(card.alsoOn, [NOTE_OFF, FAR_OFF])
    assert.deepEqual(app.state.choices, { enabled: [], disabled: ['note'] }, 'showing it turns nothing on')
    assert.deepEqual(await app.act('confirm', token), { ok: true })
    assert.deepEqual([...app.state.choices.enabled].sort(), ['far', 'note', 'probe'])
    assert.deepEqual(app.state.choices.disabled, [])
  })

  test('what is on already, and what does not exist, are not in the card', async () => {
    const app = await start(newHome(), undefined, { ours })
    assert.equal((await app.card({ folder: source(newDir(), { requires: ['note', 'nowhere'] }) })).card.alsoOn, undefined)
  })

  test('an update that needs something more: shown and turned on, for one that is on', async () => {
    const { folder, app } = await withOne({ enabled: ['probe'], disabled: ['note'] })
    source(folder, { version: '2.0.0', requires: ['far'] })
    const { token, card } = await app.card({ id: 'probe' })
    assert.deepEqual(card.alsoOn, [NOTE_OFF, FAR_OFF])
    assert.deepEqual(await app.act('confirm', token), { ok: true })
    assert.deepEqual([app.isOn('probe'), app.isOn('far'), app.isOn('note')], [true, true, true])
  })

  test('an update of one that a fault had turned off: the same', async () => {
    const { folder, app } = await withOne({ enabled: ['probe'], disabled: ['note'] })
    app.boot.activated([{ id: 'probe', error: 'quebrou' }])
    assert.equal(app.isOn('probe'), false)
    source(folder, { version: '2.0.0', requires: ['note'] })
    const { token, card } = await app.card({ id: 'probe' })
    assert.deepEqual(card.alsoOn, [NOTE_OFF])
    assert.deepEqual(await app.act('confirm', token), { ok: true })
    assert.deepEqual([app.isOn('probe'), app.isOn('note')], [true, true])
  })

  test('an update of one the person has off: it stays off, nothing goes on, and the card says nothing of it', async () => {
    const { folder, app } = await withOne({ enabled: [], disabled: ['probe', 'note'] })
    source(folder, { version: '2.0.0', requires: ['far'] })
    const { token, card } = await app.card({ id: 'probe' })
    assert.equal(card.alsoOn, undefined)
    assert.deepEqual(await app.act('confirm', token), { ok: true })
    assert.deepEqual(app.state.choices, { enabled: [], disabled: ['probe', 'note'] })
  })

  test('a needed one that the tether turned off for a fault is told as such', async () => {
    const { app } = await withOne({ enabled: ['probe'], disabled: [] })
    app.boot.activated([{ id: 'probe', error: 'quebrou' }])
    const { card } = await app.card({ folder: source(newDir(), { id: 'user', contributes: undefined, requires: ['probe'] }) })
    assert.deepEqual(card.alsoOn, [{ id: 'probe', displayName: 'Sonda', off: 'fault' }])
  })

  test('the choices changed while she looked: nothing is installed, and the next card is right', async () => {
    const home = newHome()
    const app = await start(home, undefined, { ours })
    const folder = source(newDir(), { requires: ['note'] })
    const { token, card } = await app.card({ folder })
    assert.equal(card.alsoOn, undefined)
    app.state.choices = { enabled: [], disabled: ['note'] }
    const r = await app.act('confirm', token)
    assert.match((r as { message: string }).message, /^Nada foi instalado.*Escolha a pasta de novo/)
    assert.deepEqual([(await app.list()).installed, staged(home), app.state.choices], [[], [], { enabled: [], disabled: ['note'] }])
    const again = await app.card({ folder })
    assert.deepEqual(again.card.alsoOn, [NOTE_OFF])
    assert.deepEqual(await app.act('confirm', again.token), { ok: true })
  })

  test('going back turns nothing else on: it waits, and says for what', async () => {
    for (const fault of [false, true]) {
      const home = newHome(), folder = source(newDir(), { requires: ['far'] })
      const first = await start(home, undefined, { ours })
      await first.put({ folder })
      source(folder, { version: '2.0.0', requires: undefined })
      await first.put({ folder })
      const app = await start(home, { enabled: ['probe'], disabled: ['note'] }, { ours })
      if (fault) app.boot.activated([{ id: 'probe', error: 'quebrou' }])
      const before = app.state.choices
      const r = await app.act('revert', 'probe') as { ok: true; note: string }
      assert.equal(r.ok, true)
      assert.match(r.note, fault ? /fica desligada: precisa de Nota e Longe.*e depois ela\.$/ : /fica parada: precisa de Nota e Longe, que estão desligadas.*ligue aqui Nota e Longe\.$/)
      assert.deepEqual(app.state.choices, before)
      assert.equal(entryOf(home).version, '1.0.0')
    }
  })

  test('going back for one the person has off says nothing', async () => {
    const home = newHome(), folder = source(newDir(), { requires: ['note'] })
    const first = await start(home)
    await first.put({ folder })
    source(folder, { version: '2.0.0', requires: undefined })
    await first.put({ folder })
    const app = await start(home, { enabled: [], disabled: ['probe', 'note'] })
    assert.deepEqual(await app.act('revert', 'probe'), { ok: true })
    assert.deepEqual(app.state.choices, { enabled: [], disabled: ['probe', 'note'] })
  })

  test('turning on: the question names exactly what its yes turns on', async () => {
    const home = newHome(), folder = source(newDir(), { requires: ['far'] })
    await (await start(home, undefined, { ours })).put({ folder })
    const app = await start(home, { enabled: [], disabled: ['probe', 'note'] }, { ours })
    const { token, question } = await app.open('turn-on', 'probe')
    assert.deepEqual(question.alsoOn, [NOTE_OFF, FAR_OFF])
    assert.deepEqual(app.state.choices, { enabled: [], disabled: ['probe', 'note'] }, 'asking turns nothing on')
    assert.deepEqual(await app.act('confirm', token), { ok: true })
    assert.deepEqual([[...app.state.choices.enabled].sort(), app.state.choices.disabled], [['far', 'note', 'probe'], []])
    const alone = await start(home, { enabled: ['far'], disabled: ['probe'] }, { ours })
    assert.deepEqual((await alone.open('turn-on', 'probe')).question.alsoOn, [])
  })

  test('turning on: what it needs is read of the build updated now, and what a fault turned off is told as such', async () => {
    const { app } = await withOne({ enabled: ['probe'], disabled: [] })
    app.boot.activated([{ id: 'probe', error: 'quebrou' }])
    await app.put({ folder: source(newDir(), { id: 'user', contributes: undefined }) })
    app.state.choices = { enabled: [], disabled: ['probe', 'user'] }
    await app.put({ folder: source(newDir(), { id: 'user', version: '2.0.0', contributes: undefined, requires: ['probe'] }) })
    assert.deepEqual((await app.open('turn-on', 'user')).question.alsoOn, [{ id: 'probe', displayName: 'Sonda', off: 'fault' }])
    assert.deepEqual(await app.act('turn-on', 'probe'), { ok: true })
    assert.deepEqual([app.isOn('probe'), app.boot.report()!.faults], [true, []], 'its fault goes')
  })

  test('turning on: the choices changed while she looked, or settings.json cannot be written: nothing goes on, and it says so', async () => {
    const home = newHome()
    await (await start(home, undefined, { ours })).put({ folder: source(newDir(), { requires: ['note'] }) })
    const off = { enabled: [], disabled: ['probe', 'note'] }
    const app = await start(home, { enabled: [], disabled: ['probe'] }, { ours })
    const { token } = await app.open('turn-on', 'probe')
    app.state.choices = off
    assert.match((await app.act('confirm', token) as { message: string }).message, /^Nada foi ligado: o que está ligado ou desligado.*mudou/)
    assert.deepEqual(app.state.choices, off)
    const broken = await start(home, off, { ours, settingsBroken: true })
    assert.match((await broken.act('turn-on', 'probe') as { message: string }).message, /^Nada foi ligado: o settings\.json tem erros/)
  })

  test('turning on one of the product names the ones from outside that run again, and its yes turns it on', async () => {
    const home = newHome()
    await (await start(home, undefined, { ours })).put({ folder: source(newDir(), { requires: ['note'] }) })
    const stopped = { enabled: ['probe'], disabled: ['note'] }
    const app = await start(home, stopped, { ours })
    const wakes = [{ id: 'probe', displayName: 'Sonda' }]
    const { token, question } = await app.open('turn-on', 'note')
    assert.deepEqual(question, { act: 'turn-on', outside: false, alsoOn: [], wakes })
    await app.ask('cancel', token)
    assert.equal((await app.act('confirm', token)).ok, false)
    assert.deepEqual([app.state.choices, app.isOn('probe')], [stopped, false], 'cancelled: nothing goes on')
    assert.deepEqual((await app.open('turn-on', 'far')).question, { act: 'turn-on', outside: false, alsoOn: [NOTE_OFF], wakes }, 'also by what goes on with it')
    assert.deepEqual(await app.act('turn-on', 'note'), { ok: true })
    assert.deepEqual([app.state.choices, app.isOn('note'), app.isOn('probe')], [{ enabled: ['probe', 'note'], disabled: [] }, true, true])
  })

  test('turning on one from outside names another from outside that runs again, also one installed now; not one taken out', async () => {
    const { app } = await withOne({ enabled: ['probe'], disabled: [] })
    await app.put({ folder: source(newDir(), { id: 'user', displayName: 'Usa', contributes: undefined, requires: ['probe'] }) })
    app.state.choices = { enabled: ['user'], disabled: ['probe'] }
    assert.deepEqual((await app.open('turn-on', 'probe')).question, { act: 'turn-on', outside: true, alsoOn: [], wakes: [{ id: 'user', displayName: 'Usa' }] })
    assert.deepEqual(await app.act('remove', 'user'), { ok: true })
    app.state.choices = { enabled: ['user'], disabled: ['probe'] }
    assert.deepEqual((await app.open('turn-on', 'probe')).question.wakes, [])
  })

  test('turning on one of the product: who runs again changed while she looked, so nothing goes on', async () => {
    const home = newHome()
    await (await start(home)).put({ folder: source(newDir(), { requires: ['note'] }) })
    for (const [before, after] of [[['probe'], []], [[], ['probe']]] as const) {
      const app = await start(home, { enabled: [...before], disabled: ['note'] })
      const { token } = await app.open('turn-on', 'note')
      const changed = { enabled: [...after], disabled: ['note'] }
      app.state.choices = changed
      assert.match((await app.act('confirm', token) as { message: string }).message, /^Nada foi ligado: o que está ligado ou desligado.*mudou/)
      assert.deepEqual(app.state.choices, changed)
    }
  })

  test('one of the product that takes no choice is refused with the reason, and none of them goes back or is taken out', async () => {
    const product = { builtin: ['far'], default: ['note'], companions: { comp: 'note' } }
    const app = await start(newHome(), { enabled: [], disabled: ['note'] }, { ours: [...ours, { ...FAR, id: 'comp' }], product })
    for (const id of ['far', 'comp']) assert.match((await app.act('turn-on', id) as { message: string }).message, /faz parte do Tether/, id)
    for (const act of ['revert', 'remove'] as const) assert.match((await app.act(act, 'note') as { message: string }).message, /não está mais instalada/, act)
    assert.deepEqual([app.state.choices, app.state.trashed], [{ enabled: [], disabled: ['note'] }, []])
  })

  test('turning on is asked only for one that exists', async () => {
    const { app } = await withOne({ enabled: [], disabled: ['probe', 'note'] })
    for (const id of ['nowhere', 7]) assert.equal((await app.act('turn-on', id)).ok, false, String(id))
    assert.equal((await app.ask<QuestionResult>('ask', { act: 'apagar', id: 'probe' })).ok, false)
    await app.act('remove', 'probe')
    assert.match((await app.act('turn-on', 'probe') as { message: string }).message, /não está mais instalada/)
    assert.deepEqual(app.state.choices, { enabled: [], disabled: ['probe', 'note'] })
  })

  test('an update whose needs could not be written says it stays stopped', async () => {
    const { home, folder } = await withOne({ enabled: ['probe'], disabled: [] })
    const app = await start(home, { enabled: ['probe'], disabled: ['note'] }, { ours, settingsBroken: true })
    source(folder, { version: '2.0.0', requires: ['note'] })
    assert.match((await app.act('confirm', (await app.card({ id: 'probe' })).token) as { note: string }).note, /ficar parada/)
  })
})

describe('updating and going back', () => {
  /** An app whose home has version 1.0.0 since an earlier start, from `folder`. */
  async function withOne(choices?: ExtensionChoices) {
    const home = newHome()
    const folder = source(newDir())
    const first = await start(home)
    await first.put({ folder })
    const app = await start(home, choices ?? first.state.choices)
    return { home, folder, app, v1: entryOf(home) }
  }

  test('from the folder it came from, or by "Instalar": the same card, against the version installed; the one before is kept', async () => {
    const { home, folder, app, v1 } = await withOne()
    assert.deepEqual(await app.ask('inspect', { id: 'probe' }), { kind: 'same', source: folder, name: 'Sonda', version: '1.0.0' })
    assert.deepEqual(staged(home), [])
    source(folder, { version: '2.0.0', hosts: ['main', 'renderer'], access: ['usa a internet'] }, { 'renderer.js': '' })
    const from = { version: '1.0.0', hosts: ['main'], access: ['lê as notas'] }
    assert.deepEqual((await app.card({ folder })).card.from, from)
    const { token, card } = await app.card({ id: 'probe' })
    assert.deepEqual([card.version, card.from], ['2.0.0', from])
    assert.deepEqual(await app.act('confirm', token), { ok: true })
    const v2 = entryOf(home)
    assert.deepEqual([v2.version, v2.previous, builds(home)], ['2.0.0', v1, [v1.digest, v2.digest].sort()])
    const [view] = (await app.list()).installed
    assert.deepEqual([view!.version, view!.previous, view!.run], ['2.0.0', '1.0.0', 'changed'])

    assert.deepEqual(await app.act('revert', 'probe'), { ok: true })
    const back = entryOf(home)
    assert.deepEqual([back.version, back.digest, back.previous!.version], ['1.0.0', v1.digest, '2.0.0'])
    assert.equal((await app.list()).installed[0]!.run, 'same', 'back to what this app runs')
    assert.deepEqual(await app.act('revert', 'probe'), { ok: true })
    assert.deepEqual([entryOf(home).digest, entryOf(home).previous!.digest], [v2.digest, v1.digest], 'and forth')
  })

  test('the folder is gone: another is asked for, and it has to be of the same extension', async () => {
    const { home, folder, app } = await withOne()
    rmSync(folder, { recursive: true })
    assert.deepEqual(await app.ask('inspect', { id: 'probe' }), { kind: 'gone', source: folder })
    const other = await app.ask<InspectResult>('inspect', { id: 'probe', folder: source(newDir(), { id: 'other', contributes: undefined }) })
    assert.equal(other.kind, 'problems')
    assert.match((other as Extract<InspectResult, { kind: 'problems' }>).problems[0]!.cause, /a atualizar é "probe"/)
    await app.put({ id: 'probe', folder: source(newDir(), { version: '2.0.0' }) })
    assert.equal(entryOf(home).version, '2.0.0')
  })

  test('the choice on or off is kept, unless a fault had turned it off; the fault goes in both ways', async () => {
    const off = await withOne({ enabled: [], disabled: ['probe'] })
    source(off.folder, { version: '2.0.0' })
    await off.app.put({ id: 'probe' })
    assert.equal(off.app.isOn('probe'), false)

    for (const way of ['update', 'revert'] as const) {
      const { home, folder, app: before } = await withOne()
      source(folder, { version: '2.0.0' })
      await before.put({ id: 'probe' })
      const app = await start(home, before.state.choices)
      app.boot.activated([{ id: 'probe', error: 'quebrou' }])
      assert.equal(app.isOn('probe'), false, 'the fault turned it off')
      if (way === 'revert') assert.deepEqual(await app.act('revert', 'probe'), { ok: true })
      else { source(folder, { version: '3.0.0' }); await app.put({ id: 'probe' }) }
      assert.equal(app.isOn('probe'), true, way)
      assert.deepEqual(app.boot.report()!.faults, [])
      // What still runs is the build that left: it no longer turns the extension off.
      app.boot.daemonTold([{ id: 'probe', error: 'de novo', digest: app.installed.extensions[0]!.digest, at: new Date(Date.now() + 60_000).toISOString() }])
      assert.equal(app.isOn('probe'), true)
      assert.deepEqual(JSON.parse(await exec.run('readText', [at(home, 'faults.json')])).faults, {})
    }
  })

  test('the same files are worth installing again only when the installed ones changed', async () => {
    const { home, app, v1 } = await withOne()
    writeFileSync(at(home, 'probe', v1.digest, 'main.js'), 'mexido')
    await app.put({ id: 'probe' })
    const now = entryOf(home)
    assert.deepEqual([now.digest, now.previous, builds(home)], [v1.digest, undefined, [v1.digest]])
    assert.equal((await readInstalledExtensions(home, [])).extensions[0]!.blocked, undefined)
  })

  test('going back with nothing to go back to, or to files that changed, changes nothing', async () => {
    const { home, folder, app, v1 } = await withOne()
    assert.match((await app.act('revert', 'probe') as { message: string }).message, /Não há versão anterior/)
    source(folder, { version: '2.0.0' })
    await app.put({ id: 'probe' })
    writeFileSync(at(home, 'probe', v1.digest, 'main.js'), 'mexido')
    assert.match((await app.act('revert', 'probe') as { message: string }).message, /sumiram ou mudaram/)
    assert.equal(entryOf(home).version, '2.0.0')
  })

  test('going back: the question has the version it goes to, and refuses when the one kept is another by then', async () => {
    const { home, folder, app } = await withOne()
    source(folder, { version: '2.0.0' })
    await app.put({ id: 'probe' })
    const { token, question } = await app.open('revert', 'probe')
    assert.deepEqual(question, { act: 'revert', version: '1.0.0', turnsOn: false })
    source(folder, { version: '3.0.0' })
    await (await start(home)).put({ folder }) // another app over the same home
    assert.match((await app.act('confirm', token) as { message: string }).message, /agora é outra\. Nada foi trocado/)
    assert.equal(entryOf(home).version, '3.0.0')
    const later = await start(home, { enabled: ['probe'], disabled: [] })
    later.boot.activated([{ id: 'probe', error: 'quebrou' }])
    assert.deepEqual((await later.open('revert', 'probe')).question, { act: 'revert', version: '2.0.0', turnsOn: true })
  })

  test('the next start drops the builds before the previous one, but for what a living process runs, and not before tetherd says', async () => {
    const { home, folder, app, v1 } = await withOne()
    for (const version of ['2.0.0', '3.0.0', '4.0.0']) { source(folder, { version }); await app.put({ id: 'probe' }) }
    assert.equal(builds(home).length, 4)
    mkdirSync(at(home, 'desconhecida', v1.digest), { recursive: true })
    const { digest, previous } = entryOf(home)
    const next = await start(home)
    next.install.tetherdUses(undefined)
    await next.install.settled()
    assert.equal(builds(home).length, 4, 'an older tetherd does not say what it runs')
    next.install.tetherdUses({ probe: v1.digest })
    await next.install.settled()
    assert.deepEqual(builds(home), [digest, previous!.digest, v1.digest].sort())
    assert.ok(existsSync(at(home, 'desconhecida', v1.digest)), 'what the registry does not name is left alone')
    const last = await start(home)
    last.install.tetherdUses({ probe: digest })
    await last.install.settled()
    assert.deepEqual(builds(home), [digest, previous!.digest].sort())
  })
})

describe('taking out', () => {
  test('the folder goes to the trash, the identity of its panes stays, it goes off; installed again, what stayed goes', async () => {
    const home = newHome()
    const folder = source(newDir())
    const first = await start(home)
    await first.put({ folder })
    const app = await start(home, first.state.choices)
    assert.deepEqual(await app.act('remove', 'probe'), { ok: true })
    assert.ok(existsSync(join(app.state.trashed[0]!, app.installed.extensions[0]!.digest, 'main.js')))
    assert.ok(!existsSync(at(home, 'probe')))
    assert.deepEqual(await app.list(), { installed: [], removed: ['probe'], apart: [] })
    assert.equal(app.state.choices.enabled.includes('probe'), false)
    assert.equal((await app.act('remove', 'probe')).ok, false)

    const next = await readInstalledExtensions(home, [OURS.id])
    assert.deepEqual([next.extensions, next.failed], [[], []], 'in no catalog')
    const pane = next.removed![0]!.contributes!.paneTypes![0]!
    assert.deepEqual([next.removed![0]!.displayName, pane.id, pane.idPrefix, typeof pane.optionsOf], ['Sonda', 'probe-pane', 'probe:', 'function'])

    const again = await start(home)
    await again.put({ folder })
    assert.deepEqual([registry(home).removed, again.isOn('probe')], [undefined, true])
    assert.equal((await readInstalledExtensions(home, [OURS.id])).removed, undefined)
  })

  test('a trash that refuses loses nothing, and says so', async () => {
    const home = newHome()
    const app = await start(home)
    await app.put({ folder: source(newDir()) })
    const before = readFileSync(at(home, INSTALLED_FILE), 'utf8')
    app.state.refuse = true
    assert.match((await app.act('remove', 'probe') as { message: string }).message, /Lixeira.*Nada foi tirado/)
    assert.equal(readFileSync(at(home, INSTALLED_FILE), 'utf8'), before)
    assert.equal(app.isOn('probe'), true)
    assert.equal((await readInstalledExtensions(home, [])).extensions[0]!.blocked, undefined)
  })

  test('one whose id became the product\'s is taken out without touching the switch of ours', async () => {
    const home = newHome()
    const app = await start(home)
    await app.put({ folder: source(newDir()) })
    const text = readFileSync(at(home, INSTALLED_FILE), 'utf8').replaceAll('"probe', '"note')
    writeFileSync(at(home, INSTALLED_FILE), text)
    cpSync(at(home, 'probe'), at(home, 'note'), { recursive: true })
    const next = await start(home, { enabled: ['note'], disabled: [] })
    assert.deepEqual(await next.list(), { installed: [], removed: [], apart: ['note'] })
    assert.deepEqual(await next.act('remove', 'note'), { ok: true })
    assert.deepEqual([next.state.choices.enabled, registry(home).removed, existsSync(at(home, 'note'))], [['note'], undefined, false])
  })
})

describe('panes of other builds', () => {
  const OTHER = { id: 'probe-list', idPrefix: 'probe-list:', component: 'probe-list', tabComponent: 'probe-list-tab', remote: 'pc-only' }
  const own = ({ remote: _remote, ...identity }: typeof PANE): Omit<typeof PANE, 'remote'> => identity
  const former = (home: string): unknown => registry(home).extensions[0]!.formerPanes
  /** What takes a saved pane in the window: the types in use, then the stand-ins of what they no longer have. */
  const window = async (home: string): Promise<PaneRegistry<PaneLayout>> => {
    const { extensions, removed } = await readInstalledExtensions(home, [OURS.id])
    const types = new PaneRegistry<PaneLayout>()
    const add = (m: ExtensionManifest | undefined, why?: StandInWhy): void => {
      const panes = m?.contributes?.paneTypes ?? []
      for (const t of why ? standInTypes(types, panes, why) : panes) types.register({ ...t, hasSlot: why === undefined })
    }
    types.register({ id: 'terminal', idPrefix: '', component: 'terminal', tabComponent: 'tab', hasSlot: true, remote: 'direct', optionsOf: p => ({ id: p.id, component: 'terminal' }) })
    for (const x of extensions) add(x.manifest)
    for (const x of extensions) add(x.former, 'former')
    for (const m of removed ?? []) add(m, 'removed')
    return types
  }

  test('an update, and going back, keep who the panes left behind are; a build that has them again answers for them', async () => {
    const home = newHome()
    const app = await start(home)
    const folder = source(newDir(), { contributes: { paneTypes: [PANE, OTHER] } })
    await app.put({ folder })
    assert.equal(former(home), undefined)
    await app.put({ folder: source(folder, { version: '2.0.0' }) })
    assert.deepEqual(former(home), [own(OTHER)])
    const types = await window(home)
    assert.equal(types.bySaved({ id: 'probe-list:1' })?.id, 'probe-list')
    assert.equal(types.byComponent('probe-list')?.id, 'probe-list')
    assert.deepEqual([types.isSlotless('probe-list:1'), types.isSlotless('probe:1')], [true, false], 'a stand-in for one, the type itself for the other')

    await app.put({ folder: source(folder, { version: '3.0.0', contributes: {} }) })
    assert.deepEqual(former(home), [own(PANE), own(OTHER)], 'of every build, not only of the one before')
    assert.deepEqual(await app.act('revert', 'probe'), { ok: true })
    assert.deepEqual(former(home), [own(OTHER)])
    await app.put({ folder: source(folder, { version: '4.0.0', contributes: { paneTypes: [OTHER] } }) })
    assert.deepEqual(await app.act('revert', 'probe'), { ok: true })
    assert.deepEqual([registry(home).extensions[0]!.version, former(home)], ['2.0.0', [own(OTHER)]])
  })

  test('a type that kept its id and changed its prefix or its component leaves the old one a stand-in', async () => {
    const home = newHome()
    const app = await start(home)
    const folder = source(newDir())
    await app.put({ folder })
    await app.put({ folder: source(folder, { contributes: { paneTypes: [{ ...PANE, idPrefix: 'probe-new:' }] } }) })
    await app.put({ folder: source(folder, { contributes: { paneTypes: [{ ...PANE, idPrefix: 'probe-new:', component: 'probe-new' }] } }) })
    const types = await window(home)
    assert.equal(new Set(types.all().map(t => t.id)).size, 4, 'the terminal, the type in use and two stand-ins, each with its id')
    assert.deepEqual([types.bySaved({ id: 'probe-new:1' })?.id, types.byComponent('probe-new')?.id], ['probe-pane', 'probe-pane'])
    assert.deepEqual([types.isSlotless('probe:1'), types.byComponent('probe')?.hasSlot], [true, false])
  })

  test('they go through taking out and installing again', async () => {
    const home = newHome()
    const app = await start(home)
    const folder = source(newDir(), { contributes: { paneTypes: [PANE, OTHER] } })
    await app.put({ folder })
    await app.put({ folder: source(folder, { version: '2.0.0' }) })
    assert.deepEqual(await app.act('remove', 'probe'), { ok: true })
    assert.deepEqual(registry(home).removed![0]!.paneTypes, [own(PANE), own(OTHER)])
    assert.equal((await window(home)).isSlotless('probe-list:1'), true)
    const again = await start(home)
    await again.put({ folder: source(folder, { version: '3.0.0', contributes: {} }) })
    assert.deepEqual([former(home), registry(home).removed], [[own(PANE), own(OTHER)], undefined])
  })

  test('a list that does not hold is left out, and the original is kept beside', () => {
    const entry = { id: 'probe', version: '1', displayName: 'Sonda', hosts: ['main'], paneTypes: [], digest: 'a'.repeat(16), source: '', installedAt: '', files: {} }
    const read = (formerPanes: unknown): unknown => { const r = readRegistry(JSON.stringify({ v: 1, extensions: [{ ...entry, formerPanes }] })); return [r.entries[0]?.formerPanes, r.lossy] }
    assert.deepEqual(read([own(PANE)]), [[own(PANE)], false])
    for (const bad of [7, [7], [{ ...PANE, idPrefix: 'note:' }]]) assert.deepEqual(read(bad), [undefined, true])
  })
})

describe('a registry that is not understood', () => {
  const kept = (home: string): string[] => readdirSync(join(home, EXTENSIONS_DIR)).filter(f => f.endsWith('.bak.json')).map(f => readFileSync(at(home, f), 'utf8'))

  test('the original is kept beside before a new one is written; an entry that does not hold stays in it', async () => {
    for (const text of ['{ quebrado', '{"v":2,"extensions":[{"id":"x"}]}', '{"v":1,"extensions":[],"later":1}', '{"v":1,"extensions":[],"removed":[7]}']) {
      const home = newHome()
      mkdirSync(join(home, EXTENSIONS_DIR))
      writeFileSync(at(home, INSTALLED_FILE), text)
      const app = await start(home)
      await app.put({ folder: source(newDir()) })
      assert.deepEqual([kept(home), registry(home).extensions.map(e => e.id)], [[text], ['probe']], text)
    }
    const home = newHome()
    mkdirSync(join(home, EXTENSIONS_DIR))
    writeFileSync(at(home, INSTALLED_FILE), '{"v":1,"extensions":[{"id":"torta","digest":7}]}')
    const app = await start(home)
    assert.deepEqual((await app.list()).apart, ['torta'])
    await app.put({ folder: source(newDir()) })
    assert.deepEqual([kept(home), registry(home).extensions.map(e => e.id)], [[], ['probe', 'torta']], 'nothing was lost: nothing to keep apart')
    assert.deepEqual(await app.act('remove', 'torta'), { ok: true })
    assert.deepEqual([kept(home).length, registry(home).extensions.map(e => e.id)], [1, ['probe']])
  })
})

test('the list tells a folder that is gone, with where the installed copy is, from one that is there', async () => {
  const [home, from] = [newHome(), source(newDir())]
  const app = await start(home)
  await app.put({ folder: from })
  const seen = async () => { const [v] = (await app.list()).installed; return [v!.onlyCopy, v!.mayBeElsewhere] }
  assert.deepEqual(await seen(), [undefined, undefined])
  renameSync(from, `${from}-foi`)
  assert.deepEqual(await seen(), [at(home, 'probe', entryOf(home).digest), undefined])
  renameSync(at(home, 'probe', entryOf(home).digest), join(newDir(), 'x'))
  assert.deepEqual(await seen(), [undefined, true], 'with no copy there is nothing to keep')
})
