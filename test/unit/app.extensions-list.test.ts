// The rows and texts of the "Extensões" screen (app/renderer/extensions-list.ts), over the rule of app/shared/ext-state.ts.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { extensionRows, nextCatalog, pendingLabel, stateText, withAlsoOn, type ExtensionRow } from '../../app/renderer/extensions-list.ts'
import type { ExternalReport } from '../../app/shared/external-faults.ts'
import { NOTHING_OUTSIDE, type OutsideView } from '../../app/shared/extension-install.ts'
import { PRODUCT_EXTENSIONS, type ProductExtensions } from '../../app/shared/ext-product.ts'
import { chooseExtension, resolveExtensions, type ExtensionChoices } from '../../app/shared/ext-state.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'

const manifest = (id: string, extra: Partial<ExtensionManifest> = {}): ExtensionManifest => ({ id, version: '0.1.0', displayName: id.toUpperCase(), hosts: ['renderer', 'main'], ...extra })
type Choices = Partial<ExtensionChoices>
type Failed = { id: string; error: string }[]

const LATER_ON = 'Liga depois de "Reiniciar o app".'
const LATER_OFF = 'Desliga depois de "Reiniciar o app".'
const LATER_ON_DAEMON = 'Liga depois de "Reiniciar o tetherd…" e "Reiniciar o app".'
const LATER_OFF_DAEMON = 'Desliga depois de "Reiniciar o tetherd…" e "Reiniciar o app".'

/** The rows by id, for the choices now, the window's (default: the same) and main's (default: not told). */
function screen(list: readonly ExtensionManifest[], product: ProductExtensions) {
  const at = (c: Choices) => resolveExtensions(list, { enabled: [], disabled: [], ...c }, product)
  return (now: Choices, inWindow: Choices = now, inMain?: Choices, failed: Failed = []): Map<string, ExtensionRow> =>
    new Map(extensionRows(list, failed, at(now), at(inWindow), inMain && at(inMain)).map(r => [r.id, r]))
}
const says = (r: ExtensionRow | undefined) => r && [r.state, r.wanted, r.pending, r.reason]

describe('the text of how an extension runs now', () => {
  for (const [state, wanted, text] of [
    ['enabled', true, undefined],
    ['disabled', false, undefined],
    ['disabled', true, 'Parada'],
    ['enabled', false, 'Ainda em execução'],
    ['failed', true, 'Falhou ao ativar'],
    ['failed', false, 'Falhou ao ativar'],
    ['unloaded', true, 'Não carregou'],
    ['fault', false, 'Desligada por falha'],
  ] as const) test(`${state}, ${wanted ? 'wanted' : 'not wanted'}: ${text ?? 'no text'}`, () => assert.equal(stateText({ state, wanted }), text))
})

describe('the "Extensões" screen rows', () => {
  const rows = screen(manifests, PRODUCT_EXTENSIONS)

  test('the choosable extensions of the catalog, whatever their hosts, sorted by name; no builtin, no companion', () => {
    const all = rows({})
    const hidden = [...PRODUCT_EXTENSIONS.builtin, ...Object.keys(PRODUCT_EXTENSIONS.companions)]
    assert.deepEqual([...all.keys()].sort(), manifests.map(m => m.id).filter(id => !hidden.includes(id)).sort())
    const names = [...all.values()].map(r => r.displayName)
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'pt-BR')))
    assert.ok([...all.values()].every(r => r.choosable && !r.pending && !r.reason))
    for (const id of ['regency', 'efforts']) assert.deepEqual(says(all.get(id)), ['disabled', false, undefined, undefined])
    for (const host of ['renderer', 'main', 'daemon'] as const) {
      const one = screen([manifest('d', { hosts: [host] })], { builtin: [], default: ['d'], companions: {} })
      assert.deepEqual(says(one({}).get('d')), ['enabled', true, undefined, undefined], host)
    }
  })

  test('a builtin or a companion that failed says why and has no switch; one of the others keeps its switch', () => {
    const all = rows({}, {}, {}, [{ id: 'note', error: 'boom' }, { id: 'note', error: 'second' }, { id: 'pause', error: 'x' }, { id: 'conductor-claude', error: 'y' }, { id: 'browser', error: 'z' }])
    assert.deepEqual(['note', 'pause', 'conductor-claude', 'browser'].map(id => [all.get(id)?.choosable, all.get(id)?.state, all.get(id)?.reason]), [
      [false, 'failed', 'Motivo: boom'], [false, 'failed', 'Motivo: x'], [false, 'failed', 'Motivo: y'], [true, 'failed', 'Motivo: z'],
    ])
    assert.ok([...all.values()].every(r => !r.pending), 'a failure alone asks for no restart')
    assert.ok(!all.has('skills') && !all.has('conductor-codex'))
  })

  test('what an older tetherd says of an extension that is off in the app is not shown', () => {
    const failed = [{ id: 'browser', error: 'old' }, { id: 'conductor-claude', error: 'old' }]
    const all = rows({ disabled: ['browser', 'for-agents'] }, undefined, undefined, failed)
    assert.deepEqual(says(all.get('browser')), ['disabled', false, undefined, undefined])
    assert.ok(!all.has('conductor-claude'))
  })

  test('blocked now: the switch stays on, what is missing is named, no restart; the switch takes the choice back', () => {
    const c: ExtensionChoices = { enabled: ['efforts'], disabled: ['channels'] }
    assert.deepEqual(says(rows(c).get('efforts')), ['disabled', true, undefined, 'Precisa de Canais, que está desligada.'])
    const off = chooseExtension(manifests, c, PRODUCT_EXTENSIONS, 'efforts', false)
    assert.deepEqual(says(rows(off, c).get('efforts')), ['disabled', false, undefined, undefined], 'only the wish changed')
    const many = screen([manifest('a', { requires: ['b', 'c'] }), manifest('b'), manifest('c')], { builtin: [], default: ['a'], companions: {} })
    assert.equal(many({}).get('a')?.reason, 'Precisa de B e C, que estão desligadas.')
    assert.equal(many({}, { enabled: ['b', 'c'] }).get('a')?.reason, 'Depois de reiniciar, B e C estarão desligadas, e esta extensão precisa delas.')
  })

  test('blocked only from the next start on: the text does not contradict what runs now', () => {
    const c: Choices = { enabled: ['efforts'], disabled: ['channels'] }
    const reason = 'Depois de reiniciar, Canais estará desligada, e esta extensão precisa dela.'
    const on = rows(c, { enabled: ['efforts'] })
    assert.deepEqual(says(on.get('channels')), ['enabled', false, LATER_OFF_DAEMON, undefined])
    assert.deepEqual(says(on.get('efforts')), ['enabled', true, LATER_OFF_DAEMON, reason])
    assert.deepEqual(says(rows(c, {}).get('efforts')), ['disabled', true, undefined, reason], 'off now and then: no restart of its own')
    const failed = rows(c, { enabled: ['efforts'] }, undefined, [{ id: 'efforts', error: 'boom' }])
    assert.deepEqual(says(failed.get('efforts')), ['failed', true, LATER_OFF_DAEMON, `Motivo: boom. ${reason}`])
  })

  test('a requirement that comes back brings the blocked one; turning one on brings its requirements', () => {
    const back = rows({ enabled: ['efforts', 'channels'] }, { enabled: ['efforts'], disabled: ['channels'] })
    const before: ExtensionChoices = { enabled: [], disabled: ['channels'] }
    const on = rows(chooseExtension(manifests, before, PRODUCT_EXTENSIONS, 'efforts', true), before)
    for (const all of [back, on]) for (const id of ['channels', 'efforts']) assert.deepEqual(says(all.get(id)), ['disabled', true, LATER_ON_DAEMON, undefined], id)
  })

  test('a choice that changes nothing asks for no restart', () => {
    assert.ok([...rows({ enabled: ['channels'], disabled: ['note', 'efforts'] }, {}).values()].every(r => !r.pending))
  })

  test('a window made again has the new choices, but main keeps its own: the restart is still asked for', () => {
    const off: Choices = { disabled: ['browser'] }
    assert.deepEqual(says(rows(off, off, {}).get('browser')), ['enabled', false, LATER_OFF_DAEMON, undefined])
    assert.deepEqual(says(rows({}, {}, off).get('browser')), ['disabled', true, LATER_ON_DAEMON, undefined])
    assert.deepEqual(says(rows({}, off, {}).get('browser')), ['disabled', true, LATER_ON_DAEMON, undefined], 'chosen back: only the window is behind')
    const blocked: Choices = { enabled: ['efforts'], disabled: ['channels'] }
    assert.equal(rows(blocked, blocked, { enabled: ['efforts'] }).get('efforts')?.pending, LATER_OFF_DAEMON, 'dependents too')
    assert.deepEqual(says(rows(off, off).get('browser')), ['disabled', false, undefined, undefined], 'a main that does not say: the window\'s')
    const pads: Choices = { disabled: ['frame-pads'] }
    assert.deepEqual(says(rows(pads, pads, {}).get('frame-pads')), ['disabled', false, undefined, undefined], 'renderer only: the new window already applied it')
  })

  test('one in error says why by name, also when no process reported it; its switch turns it off', () => {
    const list = [manifest('a', { requires: ['missing'] }), manifest('b', { requires: ['a'] }), manifest('c', { requires: ['c'] })]
    const broken = screen(list, { builtin: ['b'], default: [], companions: {} })
    const on: Choices = { enabled: ['a', 'c'] }
    const missing = 'Motivo: precisa de missing, que não existe.'
    const now = broken(on)
    assert.deepEqual(says(now.get('a')), ['failed', true, undefined, missing])
    assert.deepEqual([now.get('b')?.choosable, now.get('b')?.reason], [false, 'Motivo: precisa de A, que falhou.'])
    assert.equal(now.get('c')?.reason, 'Motivo: depende de si mesma.')
    assert.deepEqual(says(broken({}, on).get('a')), ['failed', false, LATER_OFF, missing])
    assert.deepEqual(says(broken(on, {}).get('a')), ['disabled', true, 'Vai falhar ao ligar depois de "Reiniciar o app".', missing])
  })
})

describe('pendingLabel', () => {
  test('an extension with a daemon part asks for the tetherd restart too', () => {
    assert.equal(pendingLabel('on', ['renderer', 'daemon']), 'Liga depois de "Reiniciar o tetherd…" e "Reiniciar o app".')
    assert.equal(pendingLabel('off', ['daemon']), 'Desliga depois de "Reiniciar o tetherd…" e "Reiniciar o app".')
  })
  test('without a daemon part the text is the app restart only', () => {
    assert.equal(pendingLabel('on', ['renderer', 'main']), LATER_ON)
    assert.equal(pendingLabel('error', ['main']), 'Vai falhar ao ligar depois de "Reiniciar o app".')
  })
})

describe('the extensions from outside', () => {
  const list = [manifest('whole', { hosts: ['renderer', 'daemon'] }), manifest('part', { hosts: ['renderer'] }), manifest('user', { hosts: ['renderer'], requires: ['part'] })]
  const at = (...enabled: string[]) => resolveExtensions(list, { enabled, disabled: [] }, { builtin: [], default: [], companions: {} })
  const report = (change: Partial<ExternalReport> = {}): ExternalReport => ({ ids: ['whole', 'part', 'user'], blocked: [], faults: [], apart: [], ...change })
  const row = (id: string, failed: Failed, now: string[], then: string[], external: ExternalReport) => says(extensionRows(list, failed, at(...now), at(...then), at(...then), external).find(r => r.id === id))

  test('one that cannot run as it is installed says why, on or off', () => {
    const external = report({ blocked: [{ id: 'part', error: 'mudou desde que foi instalada' }] })
    const failed = [{ id: 'part', error: 'falhou ao ativar: mudou' }]
    assert.deepEqual(row('part', failed, ['part'], ['part'], external), ['unloaded', true, undefined, 'Motivo: mudou desde que foi instalada'])
    assert.deepEqual(row('part', [], [], [], external), ['disabled', false, undefined, 'Motivo: mudou desde que foi instalada'])
  })

  test('one the tether turned off says so now and after a restart; what still runs of it is said', () => {
    const external = report({ faults: [{ id: 'whole', error: 'caiu' }, { id: 'part', error: 'caiu' }] })
    const failed = [{ id: 'whole', error: 'x' }, { id: 'part', error: 'x' }]
    assert.deepEqual(row('part', failed, [], ['part'], external), ['fault', false, undefined, 'Motivo: caiu'])
    assert.deepEqual(row('part', [], [], [], external), ['fault', false, undefined, 'Motivo: caiu'])
    assert.deepEqual(row('whole', failed, [], ['whole'], external), ['fault', false, 'O que resta dela para depois de "Reiniciar o tetherd…" e "Reiniciar o app".', 'Motivo: caiu'])
  })

  test('turned on again in the same run, it waits for the restart', () => {
    assert.deepEqual(row('part', [{ id: 'part', error: 'x' }], ['part'], ['part'], report()), ['failed', true, LATER_ON, 'Motivo: x'])
  })

  test('one that needs a faulted one says what it lacks', () => {
    const [state, , , reason] = row('user', [], ['user'], [], report({ faults: [{ id: 'part', error: 'caiu' }] }))!
    assert.deepEqual([state, reason], ['disabled', 'Precisa de PART, que está desligada.'])
  })

  test('one out of the catalog has a row of its own, with no switch, beside ours of the same id', () => {
    const rows = extensionRows(list, [], at('part'), at('part'), at('part'), report({ apart: [{ id: 'part', error: 'este id já é de uma extensão do Tether', displayName: 'Outra' }, { id: '?', error: 'x' }] }))
    assert.equal(new Set(rows.map(r => r.key)).size, rows.length)
    const [ours, theirs] = rows.filter(r => r.id === 'part').sort(r => (r.choosable ? -1 : 1))
    assert.deepEqual(says(ours), ['enabled', true, undefined, undefined])
    assert.deepEqual([theirs!.displayName, theirs!.choosable, theirs!.reason, stateText(theirs!)], ['Outra', false, 'Motivo: este id já é de uma extensão do Tether', 'Não carregou'])
  })
})

describe('what the switch of one from outside also turns on', () => {
  const list = [manifest('probe', { requires: ['far', 'computer'] }), manifest('far', { displayName: 'Longe', requires: ['base'] }), manifest('computer', { displayName: 'Uso do computador' }), manifest('base'), manifest('dev', { devOnly: true }), manifest('ours', { requires: ['far'] })]
  const product: ProductExtensions = { builtin: [], default: ['base', 'computer'], companions: {} }
  const view = (o: Partial<OutsideView> = {}): OutsideView => ({ id: 'probe', displayName: 'PROBE', version: '0.1.0', hosts: ['renderer', 'main'], source: 'C:\\x', requires: ['far', 'computer'], run: 'same', ...o })
  /** The line of `id`, and what its switch turns on besides it: the other switches that go from off to on. */
  function line(c: Choices, o: { id?: string; view?: Partial<OutsideView>; faults?: string[] } = {}): [string | undefined, string[]] {
    const { id = 'probe', faults = [] } = o
    const choices: ExtensionChoices = { enabled: [], disabled: [], ...c }
    const outside = { ...NOTHING_OUTSIDE, installed: [view(o.view)] }
    const now = { catalog: nextCatalog(list, outside), choices, product, faults, fromSource: false }
    const at = (x: ExtensionChoices) => resolveExtensions(now.catalog, x, product, { fromSource: false })
    const external: ExternalReport = { ids: ['probe'], blocked: [], faults: faults.map(f => ({ id: f, error: 'caiu' })), apart: [] }
    const rows = withAlsoOn(extensionRows(list, [], at(choices), at(choices), at(choices), external, outside), now)
    const after = at(chooseExtension(now.catalog, choices, product, id, true, { fromSource: false }))
    return [rows.find(r => r.id === id)!.alsoOn, [...after].filter(([x, s]) => x !== id && s.wanted && !at(choices).get(x)!.wanted).map(([x]) => x)]
  }
  const named = (text: string | undefined): string[] => [...(text ?? '').matchAll(/\(([a-z]+)\)/g)].map(m => m[1]!)

  test('each one by name and id, with who had turned it off: the person, the tether, or nobody', () => {
    assert.equal(line({})[0], 'Ligar também liga: Longe (far).')
    assert.equal(line({ disabled: ['computer'] })[0], 'Ligar também liga: Longe (far); Uso do computador (computer), que você desligou.')
    assert.equal(line({ enabled: ['far'], disabled: ['computer'] }, { faults: ['computer'] })[0], 'Ligar também liga: Uso do computador (computer), que o Tether desligou por falha.')
    assert.equal(line({ disabled: ['probe'] }, { faults: ['probe'] })[0], 'Ligar também liga: Longe (far).', 'its own switch, off for a fault')
  })

  test('it names exactly what the switch turns on, what a requirement requires included', () => {
    for (const c of [{}, { disabled: ['computer'] }, { disabled: ['base', 'computer', 'far', 'probe'] }, { enabled: ['far'], disabled: ['base'] }, { enabled: ['far'] }]) {
      const [text, turned] = line(c)
      assert.deepEqual(named(text).sort(), turned.sort(), JSON.stringify(c))
    }
  })

  test('an update that now requires another is read as the next start has it', () => {
    assert.equal(line({ enabled: ['far'] })[0], undefined)
    assert.equal(line({ enabled: ['far'], disabled: ['ours'] }, { view: { run: 'changed', requires: ['ours'] } })[0], 'Ligar também liga: OURS (ours), que você desligou.')
    assert.equal(line({}, { view: { run: 'changed', requires: [] } })[0], undefined, 'and one that requires it no more')
  })

  test('no line with the switch on, with nothing else to turn on, or in one of the product', () => {
    assert.equal(line({ enabled: ['probe'], disabled: ['computer'] })[0], undefined)
    assert.equal(line({ enabled: ['far'] })[0], undefined)
    assert.deepEqual(line({}, { id: 'ours' }), [undefined, ['far']])
  })
})
