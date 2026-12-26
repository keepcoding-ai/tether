// The settings as functions (app/main/functions/settings.ts), over the real registry with a memory in the place of the file.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { settingsFunctions } from '../../app/main/functions/settings.ts'
import { CORE_SETTINGS } from '../../app/shared/core-settings.ts'
import { ConfigurationRegistry, isValidSetting } from '../../app/shared/vscode-configuration-registry.ts'
import { setSettingText, parseSettings } from '../../app/shared/settings-file.ts'
import { isFunctionId } from '../../app/shared/functions.ts'

const HIDDEN = 'palavras que ninguem le'

function setup(saved = true) {
  const registry = new ConfigurationRegistry()
  registry.registerConfiguration(CORE_SETTINGS)
  registry.registerConfiguration({ id: 'demo', title: 'Demo', properties: { apiKey: { type: 'string', default: '', title: 'Chave', secret: true }, reach: { type: 'boolean', default: false, title: 'Alcance', houseEffect: 'Every agent gets it.' }, mode: { type: 'string', default: 'a', enum: ['a', 'b'], title: 'Modo' } } })
  let text = ''
  const steps: string[] = []
  const file = () => parseSettings(text).value
  const functions = () => settingsFunctions({
    list: () => ({ errors: [], entries: registry.properties().map(p => ({ key: p.key, node: p.node, nodeTitle: p.node, schema: p.schema, value: registry.readAt(file(), p.key)!, configured: registry.isConfigured(file(), p.key) })) }),
    write: (key, value, reset) => {
      if (!reset && !isValidSetting(registry.schemaAt(key)!, value)) return { ok: false, message: 'inválido' }
      const r = setSettingText(text, key.split('.'), [], reset ? undefined : value)
      if (!r.ok) return { ok: false, message: 'erros' }
      text = r.text
      steps.push('write')
      return { ok: true }
    },
    saved: async () => { steps.push('saved'); return saved },
  })
  /** The output, or the error with its code. */
  const run = async (id: string, input: Record<string, unknown> = {}): Promise<any> => {
    try { return await functions().find(f => f.id === id)!.run(input) } catch (e) { return { code: (e as { code?: string }).code, message: (e as Error).message } }
  }
  return { run, functions, steps, registry }
}

test('one function per key, and the generic four', () => {
  const { functions, registry } = setup()
  const ids = functions().map(f => f.id)
  assert.deepEqual(ids, ['settings.list', 'settings.get', 'settings.set', 'settings.reset', ...registry.properties().map(p => `setting.${p.key}`)])
  assert.ok(ids.every(isFunctionId))
  assert.equal(new Set(ids).size, ids.length)
})

test('read, set and reset, by key and by the generic ones; the answer comes after the file', async () => {
  const { run, steps } = setup()
  assert.deepEqual(await run('setting.ui.deskLine', { value: false }), { key: 'ui.deskLine', done: 'set', set: true })
  assert.deepEqual(steps, ['write', 'saved'])
  assert.equal((await run('setting.ui.deskLine')).value, false)
  assert.equal((await run('settings.get', { key: 'ui.deskLine' })).set, true)
  assert.deepEqual(await run('settings.reset', { key: 'ui.deskLine' }), { key: 'ui.deskLine', done: 'reset', set: false })
  await run('settings.set', { key: 'extensions.demo.mode', value: 'b' })
  assert.equal((await run('setting.extensions.demo.mode')).value, 'b')
  await run('setting.extensions.demo.mode', { reset: true })
  assert.equal((await run('setting.extensions.demo.mode')).value, 'a')
})

test('refusals say what is allowed, the nearest key, and what was not saved', async () => {
  const { run, steps } = setup()
  const bad = await run('settings.set', { key: 'extensions.demo.mode', value: 'zz' })
  assert.equal(bad.code, 'invalid-value')
  assert.match(bad.message, /one of "a", "b"/)
  assert.match((await run('settings.set', { key: 'ui.zoom', value: 1.5 })).message, /whole number from \d+ to \d+/)
  const unknown = await run('settings.get', { key: 'ui.deskLin' })
  assert.equal(unknown.code, 'unknown-setting')
  assert.match(unknown.message, /ui\.deskLine/)
  assert.equal((await run('setting.ui.deskLine', { value: true, reset: true })).code, 'invalid-input')
  assert.deepEqual(steps, [])
  assert.equal((await setup(false).run('setting.ui.deskLine', { value: false })).code, 'not-saved')
})

test('the list filters by words and goes on from where it stopped', async () => {
  const { run } = setup()
  const first = await run('settings.list', { limit: 2 })
  assert.equal(first.settings.length, 2)
  assert.equal((await run('settings.list', { limit: 2, from: first.next })).settings[0].key !== first.settings[0].key, true)
  assert.deepEqual((await run('settings.list', { text: 'CONFIGURACAO-que-nao-ha' })).total, 0)
  assert.ok((await run('settings.list', { text: 'atualizacoes canal' })).settings.some((s: { key: string }) => s.key === 'update.channel'))
})

test('what affects the whole house, or is a secret, is changed only by its own function, which carries the warning', async () => {
  const { run, functions, steps } = setup()
  for (const key of ['extensions.demo.reach', 'extensions.demo.apiKey']) {
    for (const id of ['settings.set', 'settings.reset']) {
      const r = await run(id, { key, ...(id === 'settings.set' ? { value: HIDDEN } : {}) })
      assert.equal(r.code, 'own-function')
      assert.ok(r.message.includes(`setting.${key}`) && !r.message.includes(HIDDEN))
    }
  }
  assert.deepEqual(steps, [])
  assert.equal((await run('setting.extensions.demo.reach', { value: true })).set, true)
  assert.equal(functions().find(f => f.id === 'setting.extensions.demo.reach')!.houseEffect, 'Every agent gets it.')
  assert.equal((await run('settings.get', { key: 'extensions.demo.reach' })).houseEffect, 'Every agent gets it.')
  assert.deepEqual(functions().filter(f => f.id.startsWith('settings.') && f.houseEffect), [])
})

test('a secret is never told, only whether it is filled', async () => {
  const { run, functions } = setup()
  for (const key of ['extensions.demo.apiKey', 'update.url']) {
    const said = [
      await run(`setting.${key}`, { value: HIDDEN }), await run('settings.set', { key, value: HIDDEN }), await run(`setting.${key}`), await run('settings.get', { key }), await run('settings.list', { limit: 100 }),
      await run('settings.set', { key: 'ui.zoom', value: HIDDEN }), await run('settings.set', { key: 'nope', value: HIDDEN }), functions().map(({ run: _run, ...f }) => f),
    ]
    assert.ok(!JSON.stringify(said).includes(HIDDEN))
    assert.deepEqual([said[2].secret, said[2].filled, 'value' in said[2]], [true, true, false])
    assert.equal(functions().find(f => f.id === `setting.${key}`)!.secret, true)
  }
  assert.equal((await setup().run('setting.extensions.demo.apiKey')).filled, false)
})
