// "Quem conduz" in the derived agent's form: the real manager (profiles.ts, derived-conductor.ts) on the stand-in page. An agent
// with a conductor is read and given back as it was, also signed out; a new one picks from the account; a plain one is as before.
import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'esbuild'
import { handsProblem, type HandsAccountState } from '../../src/agents/hands-account.ts'
import type { AgentConductor, DerivedAgent, DerivedAgentInput } from '../../src/agents/derived-data.ts'
import { FakeElement, loadView, page } from './support/channel-dom.ts'

interface Manager { startDerive(base: string, from?: DerivedAgent): void; editAgent(id: string): void }
interface Bundle {
  ProfileManager: new (host: unknown) => Manager
  conductorChoices(state: HandsAccountState | undefined, saved?: AgentConductor): AgentConductor[]
  conductorNote(state: HandsAccountState | undefined): string | undefined
  selectOf(e: FakeElement | null): { options: { value: string; label: string; hint?: string }[]; value: string; disabled: boolean; onChange?: (v: string) => void } | undefined
  applyDerivedAgents(list: DerivedAgent[]): void
  registerAgentUi(ui: unknown): void
  claudeUi: unknown
}
let bundle: Bundle
/** The profiles list asks the terminal's module for two labels only (as support/empty-dom.ts). */
const slim: Plugin = {
  name: 'slim',
  setup(build) {
    build.onResolve({ filter: /\/panel\.ts$/ }, args => (/app[\\/]renderer/.test(args.importer) ? { path: fileURLToPath(new URL('../../app/renderer/slot-text.ts', import.meta.url)) } : undefined))
  },
}
before(async () => {
  bundle = await loadView<Bundle>('test/unit/support/derived-entry.ts', [slim])
  bundle.registerAgentUi(bundle.claudeUi)
})

const ADDRESS = 'https://agentes.suaempresa.com'
const SARA = { address: ADDRESS, agentId: 'ag-1', agentName: 'Sara' }
const LED: DerivedAgent = { id: 'sara-code', base: 'claude', name: 'Sara no projeto', icon: 'scales', command: '', conductor: SARA, args: ['--model', 'opus'] }
const PLAIN: DerivedAgent = { id: 'meu', base: 'claude', name: 'Meu', icon: 'scales', command: 'C:\\x\\agent.exe', configDir: 'C:\\x\\cfg' }
const inside: HandsAccountState = { state: 'in', address: ADDRESS, agents: [{ id: 'ag-1', name: 'Sara' }, { id: 'ag-2', name: 'Bento' }] }

/** The manager over made-up elements: the ids it asks for, and the fields of the agent's form by name. */
function manager(state: HandsAccountState | undefined) {
  const ids = new Map<string, FakeElement>()
  const byId = (id: string): FakeElement => { let e = ids.get(id); if (!e) { e = new FakeElement('div'); e.id = id; ids.set(id, e) } return e }
  const formOf = (id: string): Record<string, FakeElement> => {
    const fields: Record<string, FakeElement> = {}
    const form = byId(id) as FakeElement & { elements?: unknown }
    form.elements = { namedItem: (n: string) => (fields[n] ??= new FakeElement('input')) }
    return fields
  }
  const fields = formOf('form-derived')
  formOf('form-profile')
  const agents = new FakeElement('span'); agents.className = 'row agents'; byId('form-profile').append(agents)
  for (const f of ['general', 'name', 'command']) { const e = new FakeElement('span'); e.className = 'field-error'; e.dataset.for = f; byId('form-derived').append(e) }
  byId('form-derived').append(byId('derived-conductor'))
  const save = new FakeElement('span')
  Object.assign(page, { getElementById: byId, querySelector: () => save })
  ;(globalThis as { FormData?: unknown }).FormData = class {
    get(name: string): string | null {
      const all = [byId('derived-icons'), byId('derived-colors')].flatMap(h => h.querySelectorAll('input')) as (FakeElement & { name?: string; checked?: boolean })[]
      return all.find(i => i.name === name && i.checked)?.value ?? null
    }
  }
  const saved: DerivedAgentInput[] = []
  let tell = (): void => {}
  const account = { state, opened: async () => {}, onDidChange: (l: () => void) => { tell = l; return () => {} } }
  const m = new bundle.ProfileManager({
    profiles: () => [], problem: () => undefined, slots: () => [], account,
    saveAgent: async (i: DerivedAgentInput) => { saved.push(JSON.parse(JSON.stringify(i)) as DerivedAgentInput); return { ok: false, message: 'parou aqui' } },
  })
  const host = byId('derived-conductor')
  const radios = host.querySelectorAll('input') as (FakeElement & { checked?: boolean })[]
  return {
    m, saved, fields, host, byId,
    select: () => bundle.selectOf(host.querySelector('.tsel'))!,
    pick: (which: 'self' | 'agent') => { for (const r of radios) r.checked = r.value === which; radios.find(r => r.value === which)!.fire('change') },
    submit: async () => { byId('form-derived').fire('submit'); await new Promise(r => setImmediate(r)) },
    account: (s: HandsAccountState) => { account.state = s; tell() },
    error: () => host.querySelector('.field-error')!,
  }
}

describe('the choices', () => {
  test('the one saved comes first and untouched, also when the account has it under another name', () => {
    const old = { ...SARA, agentName: 'Sara antiga' }
    assert.equal(bundle.conductorChoices(inside, old)[0], old)
    assert.deepEqual(bundle.conductorChoices(inside, old).map(c => c.agentName), ['Sara antiga', 'Bento'])
    assert.deepEqual(bundle.conductorChoices(undefined, old), [old])
    assert.deepEqual(bundle.conductorChoices({ state: 'out' }), [])
    assert.equal(bundle.conductorChoices({ ...inside, address: 'https://outra.com' } as HandsAccountState, old).length, 3, 'the same id at another organization is another agent')
  })
  test('why the list is not there, for each state', () => {
    assert.match(bundle.conductorNote(undefined)!, /entre na sua conta em Nova guia/)
    assert.match(bundle.conductorNote({ ...inside, problem: handsProblem('expired') } as HandsAccountState)!, /A sua entrada venceu/)
    assert.match(bundle.conductorNote({ state: 'in', address: ADDRESS, agents: [] })!, /Nenhum agente nesta conta/)
    assert.equal(bundle.conductorNote(inside), undefined)
  })
})

describe('the form', () => {
  test('a new agent: Claude Code itself by default; with one of the agents, no command and no config folder', async () => {
    const f = manager(inside)
    f.m.startDerive('claude')
    assert.equal(f.host.querySelector('.derived-conductor-pick')!.hidden, true)
    assert.deepEqual([f.byId('derived-command-field').hidden, f.byId('derived-config-field').hidden], [false, false])
    f.fields.name!.value = 'Sara no projeto'
    f.fields.command!.value = 'C:\\x.exe'
    f.fields.configDir!.value = 'C:\\cfg'
    f.pick('agent')
    assert.deepEqual([f.byId('derived-command-field').hidden, f.byId('derived-config-field').hidden], [true, true])
    await f.submit()
    assert.deepEqual([f.saved.length, f.error().hidden, f.error().textContent], [0, false, 'escolha qual dos seus agentes vai conduzir o Claude Code'])
    assert.deepEqual(f.select().options.map(o => o.label), ['Sara', 'Bento'])
    f.select().onChange!(f.select().options[1]!.value)
    assert.match(f.byId('derived-preview').textContent, /com Bento/)
    await f.submit()
    assert.deepEqual(f.saved[0]!.conductor, { address: ADDRESS, agentId: 'ag-2', agentName: 'Bento' })
    assert.ok(!('command' in f.saved[0]!) && !('configDir' in f.saved[0]!))
  })

  test('editing one that has a conductor, signed out: its name shows and it goes back intact', async () => {
    bundle.applyDerivedAgents([LED])
    const f = manager({ state: 'out' })
    f.m.editAgent('sara-code')
    assert.deepEqual([f.select().options.map(o => o.label), f.select().disabled], [['Sara'], false])
    assert.match(f.host.textContent, /entre na sua conta em Nova guia/)
    await f.submit()
    f.account(inside)
    await f.submit()
    for (const s of f.saved) assert.deepEqual([s.id, s.conductor, s.args, 'command' in s], ['sara-code', SARA, ['--model', 'opus'], false])
    assert.equal(f.saved.length, 2)
    f.m.startDerive('claude', LED)
    await f.submit()
    assert.deepEqual([f.saved[2]!.id, f.saved[2]!.conductor], [undefined, SARA], '"Duplicar" keeps it')
    f.pick('self')
    f.fields.command!.value = 'C:\\x.exe'
    await f.submit()
    assert.deepEqual([f.saved[3]!.conductor, f.saved[3]!.command], [undefined, 'C:\\x.exe'], 'back to Claude Code itself')
  })

  test('one without a conductor is saved as before, and nobody of the last agent stays', async () => {
    bundle.applyDerivedAgents([LED, PLAIN])
    const f = manager(inside)
    f.m.editAgent('sara-code')
    f.m.editAgent('meu')
    await f.submit()
    assert.deepEqual(f.saved, [{ base: 'claude', name: 'Meu', icon: 'scales', command: PLAIN.command, id: 'meu', configDir: PLAIN.configDir }])
    f.m.editAgent('claude')
    assert.equal(f.host.hidden, true, 'an agent that comes with the tether has no such choice')
  })
})
