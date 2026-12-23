// The settings in the command palette (app/renderer/palette-settings.ts): what a query finds in each mode, over the real
// core and channels declarations; how a value reads; the box that changes one and what it writes.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { SettingEntry } from '../../app/shared/api.ts'
import { CORE_SETTINGS } from '../../app/shared/core-settings.ts'
import { ConfigurationRegistry, type SettingSchema, type SettingValue } from '../../app/shared/vscode-configuration-registry.ts'
import { editSetting, parseSettingText, PLAIN_SETTINGS_MAX, rankSettings, settingPick, TERMINAL_FONT_KEY, TERMINAL_THEME_KEY, terminalEntries, typedHint, valueLabel, type SettingAction } from '../../app/renderer/palette-settings.ts'
import { DEFAULT_APPEARANCE } from '../../app/shared/terminal-theme.ts'
import { manifest as channels } from '../../extensions/channels/manifest.ts'

const DELAY = 'extensions.channels.sendDelay'

function entries(file: unknown = {}): SettingEntry[] {
  const reg = new ConfigurationRegistry()
  reg.registerConfiguration(CORE_SETTINGS)
  reg.registerConfiguration({ id: channels.id, title: channels.displayName, properties: channels.contributes!.settings! })
  const titles = new Map(reg.getConfigurationNodes().map(n => [n.id, n.title ?? n.id]))
  return reg.properties().map(p => ({ key: p.key, node: p.node, nodeTitle: titles.get(p.node)!, schema: p.schema, value: reg.readAt(file, p.key)!, configured: reg.isConfigured(file, p.key) }))
}
const entry = (schema: SettingSchema, value: SettingValue = schema.default): SettingEntry => ({ key: 'x.y', node: 'x', nodeTitle: 'X', schema, value, configured: value !== schema.default })
const keys = (q: string, mode: 'default' | 'commands' = 'commands'): string[] => rankSettings(entries(), q, mode).map(r => r.entry.key)

describe('rankSettings', () => {
  test('"atraso" finds the send delay in both modes, with its value and the match highlighted', () => {
    for (const mode of ['default', 'commands'] as const) {
      const row = rankSettings(entries(), 'atraso', mode)[0]!
      assert.equal(row.entry.key, DELAY)
      assert.equal(row.group, 'Canais')
      assert.equal(row.value, valueLabel(row.entry.schema, row.entry.value))
      assert.deepEqual(row.titleRanges, [{ start: 10, end: 16 }])
    }
  })

  test('a group that only repeats the title is not shown', () => {
    const row = rankSettings([entry({ type: 'string', default: '', title: 'Tema', section: 'TEMA' })].map(e => ({ ...e, node: 'core' })), 'tema', 'commands')[0]!
    assert.equal(row.group, '')
    assert.deepEqual(row.groupRanges, [])
  })

  test('every declared setting is found by its title and by its key', () => {
    for (const e of entries()) {
      assert.ok(keys(e.schema.title).includes(e.key), e.schema.title)
      assert.ok(keys(e.key).includes(e.key), e.key)
    }
  })

  test('the default mode finds by title or group only, not by key or description', () => {
    assert.ok(keys('canais: atraso', 'default').includes(DELAY))
    assert.ok(rankSettings(entries(), 'canais', 'default').length > 0, 'by the group')
    assert.deepEqual(keys('senddelay', 'default'), [])
    assert.deepEqual(keys('nao entregue', 'default'), [])
  })

  test('group, description and key count; case and accents do not; every word must be found', () => {
    assert.ok(keys('CANAIS: envio').includes(DELAY))
    assert.ok(keys('nao entregue').includes(DELAY), 'only in the description')
    assert.ok(keys('senddelay').includes(DELAY))
    assert.deepEqual(keys('atraso xyzzy'), [])
  })

  test('a title match comes before a description match', () => {
    const inText: SettingEntry = { ...entry({ type: 'boolean', default: true, title: 'Outra', description: 'fala do tema' }), key: 'a' }
    const inTitle: SettingEntry = { ...entry({ type: 'boolean', default: true, title: 'Tema' }), key: 'b' }
    assert.deepEqual(rankSettings([inText, inTitle], 'tema', 'commands').map(r => r.entry.key), ['b', 'a'])
  })

  test('the default mode asks for 2 characters and shows a few; an empty command query shows none', () => {
    assert.deepEqual(keys('a', 'default'), [])
    assert.deepEqual(keys(' a ', 'default'), [])
    assert.equal(keys('gaveta', 'default').length, PLAIN_SETTINGS_MAX)
    assert.ok(keys('gaveta').length > PLAIN_SETTINGS_MAX)
    assert.deepEqual(keys(' '), [])
  })
})

describe('terminalEntries', () => {
  const all = [...entries(), ...terminalEntries({ ...DEFAULT_APPEARANCE, preset: 'vscode', font: 'jetbrains-mono', fontSize: 16 })]
  const find = (q: string, mode: 'default' | 'commands') => rankSettings(all, q, mode)

  test('"tema" and "fonte" find the terminal rows in both modes, with the value in force', () => {
    for (const mode of ['default', 'commands'] as const) {
      assert.equal(find('tema', mode).find(r => r.entry.key === TERMINAL_THEME_KEY)?.value, 'VS Code Modern')
      assert.ok(find('tema', mode).some(r => r.entry.key === 'theme'))
      assert.equal(find('fonte', mode).find(r => r.entry.key === TERMINAL_FONT_KEY)?.value, 'JetBrains Mono, 16 px')
    }
  })

  test('their keys are not the registry\'s', () => {
    assert.equal(new Set(all.map(e => e.key)).size, all.length)
  })
})

describe('parseSettingText', () => {
  const int: SettingSchema = { type: 'integer', default: 100, min: 50, max: 200, title: 'Zoom' }
  const num: SettingSchema = { type: 'number', default: 1, min: 0, title: 'N' }
  test('integers: bounds, no separators', () => {
    assert.equal(parseSettingText(int, ' 120 '), 120)
    for (const bad of ['49', '201', '120.5', '1.20', '1e2', 'abc', '']) assert.equal(parseSettingText(int, bad), undefined, bad)
  })
  test('numbers: a decimal point or comma', () => {
    assert.equal(parseSettingText(num, '1,5'), 1.5)
    assert.equal(parseSettingText(num, '1.5'), 1.5)
    assert.equal(parseSettingText(num, '-1'), undefined)
  })
  test('the hint says the bounds', () => {
    assert.equal(typedHint(int), 'número inteiro de 50 a 200')
    assert.equal(typedHint(num), 'número a partir de 0')
  })
})

describe('settingPick', () => {
  const labels = (e: SettingEntry): string[] => { const s = settingPick(e); return [s.featured!, ...(s.items as readonly { label: string }[])].map(i => i.label) }

  test('a boolean: two options, the current one on top; the default is offered only when it differs', () => {
    const s: SettingSchema = { type: 'boolean', default: true, title: 'B' }
    assert.deepEqual(labels(entry(s)), ['Ligado', 'Desligado'])
    assert.deepEqual(labels(entry(s, false)), ['Desligado', 'Ligado', 'Restaurar o padrão'])
    assert.equal(settingPick(entry(s)).featured!.detail, 'atual')
  })

  test('an enum: its labels', () => {
    const s: SettingSchema = { type: 'string', default: 'a', enum: ['a', 'b', 'c'], enumLabels: ['Á', 'Bê', 'Cê'], title: 'E' }
    assert.deepEqual(labels(entry(s, 'b')), ['Bê', 'Á', 'Cê', 'Restaurar o padrão'])
    assert.equal(settingPick(entry(s)).typed, undefined)
  })

  test('typed: the row made from the text sets it or says what is accepted', () => {
    const spec = settingPick(entry({ type: 'integer', default: 100, min: 50, max: 200, title: 'Zoom' }))
    assert.equal(spec.typed, true)
    assert.deepEqual(spec.create!('120'), { value: { do: 'set', value: 120 }, label: 'Usar 120' })
    assert.deepEqual(spec.create!('5'), { value: { do: 'invalid' }, label: 'Valor inválido: use número inteiro de 50 a 200' })
  })

  test('a text can be emptied', () => {
    assert.deepEqual(labels(entry({ type: 'string', default: '**/x', title: 'T' })), ['**/x', 'Deixar vazio'])
  })
})

describe('editSetting', () => {
  async function run(answers: (SettingAction | undefined)[], ok = true): Promise<string[]> {
    const log: string[] = []
    const written = async (what: string) => { log.push(what); return ok ? { ok } as const : { ok: false, message: 'não' } as const }
    await editSetting(entries().find(e => e.key === DELAY)!, {
      pick: async () => { log.push('pick'); return answers.shift() },
      set: (key, value) => written(`set ${key} ${String(value)}`),
      reset: key => written(`reset ${key}`),
      fail: message => { log.push(`fail ${message}`) },
    })
    return log
  }

  test('sets, resets, keeps, closes; an invalid text asks again; a refusal is told', async () => {
    assert.deepEqual(await run([{ do: 'set', value: '5' }]), ['pick', `set ${DELAY} 5`])
    assert.deepEqual(await run([{ do: 'reset' }]), ['pick', `reset ${DELAY}`])
    assert.deepEqual(await run([{ do: 'keep' }]), ['pick'])
    assert.deepEqual(await run([undefined]), ['pick'])
    assert.deepEqual(await run([{ do: 'invalid' }, undefined]), ['pick', 'pick'])
    assert.deepEqual(await run([{ do: 'reset' }], false), ['pick', `reset ${DELAY}`, 'fail não'])
  })
})
