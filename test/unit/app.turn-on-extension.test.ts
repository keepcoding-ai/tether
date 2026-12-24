// Turning an extension on with no restart, main's side (app/main/ext-host.ts turnOnLive), over the real catalog and fakes of
// tetherd and settings.json: what is written, when it counts as on, and why it did not go.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { MainExtensionHost, type MainHostDeps } from '../../app/main/ext-host.ts'
import { extensionRows } from '../../app/renderer/extensions-list.ts'
import type { MainExtensionsList } from '../../app/shared/api.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { resolveExtensions, type ExtensionChoices } from '../../app/shared/ext-state.ts'
import { readExtensionsSettings } from '../../app/shared/vscode-configuration-registry.ts'
import { manifests } from '../../extensions/index.manifests.ts'

type Answer = Awaited<ReturnType<NonNullable<MainHostDeps['daemonTurnOn']>>>

function setup(answer: Answer, initial: Partial<ExtensionChoices> = {}, writes = true, mark?: MainHostDeps['markBySignIn']) {
  let stored = readExtensionsSettings(initial)
  const steps: string[] = []
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const host = new MainExtensionHost([], {
    catalog: manifests, home: 'H', userDir: 'H', dist: 'D', broadcast: () => {}, window: () => undefined, log: () => {},
    ipc: { handle: (c: string, fn: (...a: unknown[]) => unknown) => { handlers.set(c, fn) }, on: () => {} } as unknown as MainHostDeps['ipc'],
    readSettings: () => stored, writeSettings: s => { steps.push('write'); if (writes) stored = s }, readFile: () => ({}), writeFile: () => {},
    settingsSaved: async () => { steps.push('saved') },
    daemonTurnOn: async () => { steps.push('tetherd'); return answer },
    ...(mark ? { markBySignIn: async id => { steps.push(`mark ${id}`); return mark(id) } } : {}),
  })
  host.activate()
  const list = (): MainExtensionsList => handlers.get('extensions:list')!({}) as MainExtensionsList
  return { turnOn: (id: unknown, bySignIn?: unknown) => handlers.get('extensions:turn-on')!({}, id, bySignIn), stored: () => stored, steps, list }
}

/** The row of the "Extensões" screen, for a window that activated what main answered. */
function rowOf(list: MainExtensionsList) {
  const states = (c: ExtensionChoices) => resolveExtensions(manifests, c, PRODUCT_EXTENSIONS)
  return extensionRows(manifests, [], states(list.choices), states(list.activeChoices!), states(list.activeChoices!)).find(r => r.id === 'hands')!
}

describe('extensions:turn-on', () => {
  test('writes, waits for the file, asks tetherd, and counts as on: no restart is asked in "Extensões"', async () => {
    const t = setup(['claude', 'hands', 'conductor-hands'], { disabled: ['hands'] })
    const r = await t.turnOn('hands') as { ok: true; ids: string[] }
    assert.equal(r.ok, true)
    assert.deepEqual(r.ids.sort(), ['conductor-hands', 'hands'])
    assert.deepEqual(t.steps, ['write', 'saved', 'tetherd'])
    assert.deepEqual([t.stored().enabled, t.stored().disabled], [['hands'], []])
    const row = rowOf(t.list())
    assert.deepEqual([row.state, row.wanted, row.pending], ['enabled', true, undefined])
    assert.deepEqual(await t.turnOn('hands'), { ok: true, ids: [] }, 'again: nothing left to turn on')
  })

  test('an older tetherd, or one that did not activate it: refused, the choice stays for the next start and the screen says so', async () => {
    for (const [answer, why] of [['old', 'old-tetherd'], [['claude'], 'failed'], [undefined, 'failed']] as [Answer, string][]) {
      const t = setup(answer)
      assert.deepEqual(await t.turnOn('hands'), { ok: false, why })
      assert.deepEqual(t.stored().enabled, ['hands'])
      const row = rowOf(t.list())
      assert.equal(row.state, 'disabled')
      assert.match(row.pending!, /Liga depois de/)
    }
  })

  test('an older tetherd that started with it needs nothing', async () => {
    assert.deepEqual(await setup('old', { enabled: ['hands'] }).turnOn('hands'), { ok: true, ids: [] })
  })

  test('one that has to wait, an unknown id, a file that does not take the choice: refused before tetherd', async () => {
    for (const id of ['soul', 'nada', 7]) {
      const t = setup(['soul'])
      assert.deepEqual([await t.turnOn(id), t.steps], [{ ok: false, why: 'next-start' }, []])
    }
    const t = setup(['hands'], {}, false)
    assert.deepEqual([await t.turnOn('hands'), t.steps], [{ ok: false, why: 'not-saved' }, ['write']])
  })

  test('"Entrar" marks what it turned on, once; not when it was on, asked from "Extensões", or not turned on', async () => {
    const on = ['hands', 'conductor-hands']
    const yes = async (): Promise<boolean> => true
    const t = setup(on, {}, true, yes)
    assert.equal((await t.turnOn('hands', true) as { bySignIn?: true }).bySignIn, true)
    assert.deepEqual(await t.turnOn('hands', true), { ok: true, ids: [] }, 'again: it was on')
    assert.deepEqual(t.steps.filter(s => s.startsWith('mark')), ['mark hands'])
    for (const [other, bySignIn] of [[setup(on, { enabled: ['hands'] }, true, yes), true], [setup(on, {}, true, yes), undefined], [setup('old', {}, true, yes), true]] as const) {
      assert.ok(!('bySignIn' in (await other.turnOn('hands', bySignIn) as object)))
      assert.ok(!other.steps.some(s => s.startsWith('mark')))
    }
  })

  test('the mark that could not be written does not hold the sign-in', async () => {
    for (const mark of [async () => false, async () => { throw new Error('disk') }]) {
      const r = await setup(['hands', 'conductor-hands'], {}, true, mark).turnOn('hands', true) as { ok: boolean }
      assert.deepEqual([r.ok, 'bySignIn' in r], [true, false])
    }
  })
})
