// The one validation of a manifest.json from outside (app/shared/ext-manifest.ts): each rule with its field and cause, all the
// problems at once, and the range of the API it was made for.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { EXTENSION_API, engineProblem, manifestOf, manifestProblems } from '../../app/shared/ext-manifest.ts'

const base = (): Record<string, unknown> => ({ id: 'probe', version: '1.0.0', displayName: 'Sonda', hosts: ['renderer'], engines: { tether: '^1.0' }, access: ['Lê a pasta do projeto, para listar as notas'] })
const pane = { id: 'probe-pane', idPrefix: 'probe:', component: 'probe', tabComponent: 'probe-tab', remote: 'pc-only' }
const command = { command: 'probe.show', title: 'Mostrar', category: 'Sonda', icon: 'note' }
const pad = { id: 'probe.pad', title: 'Sonda', icon: 'note', defaultSide: 'right', scope: 'global' }
const recipe = { id: 'r', label: 'R', command: 'node', args: ['x'], lease: { duration: '24h', reason: 'teste' } }
const setting = { type: 'boolean', title: 'Ligar', default: true }
const full = {
  ...base(), description: 'Uma sonda', requires: ['note'],
  contributes: {
    commands: [{ ...command, when: 'probe.open && !probe.busy' }], keybindings: [{ key: 'ctrl+alt+p', command: 'probe.show', where: ['window'] }],
    pads: [pad], status: [{ id: 'probe.status', icon: 'note' }], systemDesks: [{ id: 'probe.desk', title: 'Mesa' }],
    menus: { app: [{ command: 'probe.show', group: '1_a', kind: 'checkbox', toggled: 'on' }, { command: 'pad.toggle.probe.pad', group: '1_a' }, { command: 'desk.system.probe.desk', group: '1_a' }] },
    panePills: [{ id: 'probe.pill', command: 'probe.show', title: 'T', icon: 'note', paneId: 'probe:1' }],
    paneTypes: [pane, { ...pane, id: 'probe-log', idPrefix: 'probe-log:', remote: 'item', remoteTitle: 'Log', remoteIcon: 'note' }],
    chooser: { groups: [{ id: 'g', label: 'G', icon: 'note' }], items: [{ id: 'probe-new', group: 'g', name: 'Sonda', hint: 'h', icon: 'note', keywords: ['s'], button: { verb: 'create', name: 'sonda' } }] },
    settings: { on: setting }, procRecipes: [recipe], remote: [{ id: 'r', use: 'item', title: 'R' }],
  },
}
const says = (data: unknown): string[] => manifestProblems(data).map(p => `${p.field}: ${p.cause}`)
const contributes = (c: unknown): unknown => ({ ...base(), contributes: c })

describe('a good manifest', () => {
  test('the smallest and one with every contribution have no problem', () => {
    assert.deepEqual(says(base()), [])
    assert.deepEqual(says(full), [])
    assert.equal(manifestOf(full).id, 'probe')
  })
})

describe('a wrong manifest', () => {
  const cases: [name: string, data: unknown, field: string, cause: RegExp][] = [
    ['not an object', [], 'manifest.json', /precisa ser um objeto/],
    ['an id that could leave the folder', { ...base(), id: '../x' }, 'id', /letras minúsculas/],
    ['no version', { ...base(), version: undefined }, 'version', /texto/],
    ['a host that is none', { ...base(), hosts: ['janela'] }, 'hosts', /"renderer"/],
    ['no hosts', { ...base(), hosts: [] }, 'hosts', /lista/],
    ['requires that is not a list', { ...base(), requires: 'note' }, 'requires', /lista de ids/],
    ['no engines', { ...base(), engines: undefined }, 'engines.tether', /\^1\.0/],
    ['another major', { ...base(), engines: { tether: '^2.0' } }, 'engines.tether', /foi feita para a versão 2\.0/],
    ['no access', { ...base(), access: undefined }, 'access', /o que ela usa e por quê/],
    ['an empty access', { ...base(), access: [] }, 'access', /por quê/],
    ['a blank line in access', { ...base(), access: ['rede', ' '] }, 'access', /por quê/],
    ['a long text in access', { ...base(), access: ['x'.repeat(201)] }, 'access', /até 200/],
    ['devOnly', { ...base(), devOnly: true }, 'devOnly', /próprio Tether/],
    ['daemonWhen', { ...base(), daemonWhen: 'x' }, 'daemonWhen', /próprio Tether/],
    ['migrations', contributes({ migrations: [] }), 'contributes.migrations', /próprio Tether/],
    ['a contribution that does not exist', contributes({ temas: [] }), 'contributes.temas', /não existe/],
    ['contributes that is not an object', contributes([]), 'contributes', /objeto/],
    ['a list that is not one', contributes({ pads: {} }), 'contributes.pads', /lista/],
    ['an item that is not an object', contributes({ remote: [null] }), 'contributes.remote[0]', /objeto/],
    ['a command of someone else', contributes({ commands: [{ ...command, command: 'note.show' }] }), 'contributes.commands[0].command', /começar por "probe\."/],
    ['an id that only starts alike', contributes({ pads: [{ ...pad, id: 'probes.pad' }] }), 'contributes.pads[0].id', /"probe\."/],
    ['a pad of someone else', contributes({ pads: [{ ...pad, id: 'pad' }] }), 'contributes.pads[0].id', /"probe\."/],
    ['a status of someone else', contributes({ status: [{ id: 'status', icon: 'note' }] }), 'contributes.status[0].id', /"probe\."/],
    ['a system desk of someone else', contributes({ systemDesks: [{ id: 'kanban.desk', title: 'M' }] }), 'contributes.systemDesks[0].id', /"probe\."/],
    ['a pill of someone else', contributes({ commands: [command], panePills: [{ id: 'pill', command: 'probe.show', title: 'T', icon: 'note', paneId: 'x' }] }), 'contributes.panePills[0].id', /"probe\."/],
    ['an id twice', contributes({ pads: [pad, pad] }), 'contributes.pads[1].id', /duas vezes/],
    ['a pad with no side', contributes({ pads: [{ ...pad, defaultSide: 'top' }] }), 'contributes.pads[0].defaultSide', /"left" ou "right"/],
    ['a when that does not read', contributes({ commands: [{ ...command, when: 'a &&' }] }), 'contributes.commands[0].when', /./],
    ['a pane prefix of someone else', contributes({ paneTypes: [{ ...pane, idPrefix: 'term:' }] }), 'contributes.paneTypes[0].idPrefix', /"probe:" ou "probe-…:"/],
    ['an empty pane prefix', contributes({ paneTypes: [{ ...pane, idPrefix: '' }] }), 'contributes.paneTypes[0].idPrefix', /"probe:"/],
    ['a pane component of someone else', contributes({ paneTypes: [{ ...pane, component: 'term' }] }), 'contributes.paneTypes[0].component', /"probe"/],
    ['a tab component of someone else', contributes({ paneTypes: [{ ...pane, tabComponent: 'term' }] }), 'contributes.paneTypes[0].tabComponent', /"probe"/],
    ['a pane that says nothing of the phone', contributes({ paneTypes: [{ ...pane, remote: undefined }] }), 'contributes.paneTypes[0].remote', /"pc-only"/],
    ['a pane of the phone with no title', contributes({ paneTypes: [{ ...pane, remote: 'chat', remoteIcon: 'note' }] }), 'contributes.paneTypes[0].remoteTitle', /falta o nome/],
    ['a pane of the phone with no icon', contributes({ paneTypes: [{ ...pane, remote: 'item', remoteTitle: 'T' }] }), 'contributes.paneTypes[0].remoteIcon', /ícone/],
    ['a key for a command that is not its own', contributes({ keybindings: [{ key: 'ctrl+alt+p', command: 'note.new' }] }), 'contributes.keybindings[0].command', /"note\.new" não está em contributes\.commands/],
    ['a menu item for a command it lacks', contributes({ menus: { app: [{ command: 'probe.gone', group: 'a' }] } }), 'contributes.menus.app[0].command', /não está em/],
    ['a checkbox of a setting it lacks', contributes({ commands: [command], menus: { app: [{ command: 'probe.show', group: 'a', toggled: 'on' }] } }), 'contributes.menus.app[0].toggled', /boolean/],
    ['a pill for a command it lacks', contributes({ panePills: [{ id: 'probe.pill', command: 'probe.gone', title: 'T', icon: 'note', paneId: 'x' }] }), 'contributes.panePills[0].command', /não está em/],
    ['a setting with a wrong default', contributes({ settings: { on: { ...setting, default: 'sim' } } }), 'contributes.settings.on', /default/],
    ['a setting that is not an object', contributes({ settings: { on: 1 } }), 'contributes.settings.on', /objeto/],
    ['a chooser with no lists', contributes({ chooser: { items: [] } }), 'contributes.chooser.groups', /lista/],
    ['a recipe with no lease', contributes({ procRecipes: [{ ...recipe, lease: undefined }] }), 'contributes.procRecipes[0].lease', /duration/],
  ]
  for (const [name, data, field, cause] of cases) {
    test(name, () => {
      const problems = manifestProblems(data)
      assert.deepEqual(problems.map(p => p.field), [field], JSON.stringify(problems))
      assert.match(problems[0]!.cause, cause)
    })
  }

  test('everything wrong is told at once, and manifestOf throws it all', () => {
    const data = { ...base(), version: 1, access: [], contributes: { pads: [{ ...pad, id: 'x', icon: 3 }] } }
    assert.deepEqual(manifestProblems(data).map(p => p.field), ['version', 'access', 'contributes.pads[0].icon', 'contributes.pads[0].id'])
    assert.throws(() => manifestOf(data), /^Error: manifest\.json inválido: version: precisa de um texto; access: .+; contributes\.pads\[0\]\.icon: /)
  })

  test('nothing makes it throw', () => {
    for (const v of [null, undefined, 7, 'x', { id: {} }, contributes({ paneTypes: [{}], menus: 3, chooser: 3, settings: [], procRecipes: [{}], keybindings: [{}] })]) assert.ok(manifestProblems(v).length > 0)
  })
})

test('the API: the same major and a minor that is not newer', () => {
  const { major, minor } = EXTENSION_API
  for (const ok of [`^${major}.${minor}`, `^${major}.0`]) assert.equal(engineProblem(ok), undefined, ok)
  for (const bad of [`^${major}.${minor + 1}`, `^${major + 1}.0`, '^0.9', '1.0', '^1', '^1.0.0', '>=1.0', '*', '', 1, undefined]) assert.ok(engineProblem(bad), String(bad))
})
