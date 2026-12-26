// "Na outra máquina, quem comanda é Knot." and "Dar a ele aqui" (#84): what the menus and the inventory pad show of an owner of the
// person's other machine, and the click, which is hers alone: what was forbidden there is written first and the owner last. Pure, but the
// click, which runs over a `ui` that records every write; the pad draws on the page of support/channel-dom.ts.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import type { DialogSpec } from '../../app/shared/dialog.ts'
import { manifest } from '../../extensions/for-agents/manifest.ts'
import { capabilityOn, type Inventory, type Ownership } from '../../extensions/for-agents/rules.ts'
import { LIMITS, mergeOwners, meaningOf, ownersDoc, plainName, readOwners, type AwayState } from '../../extensions/for-agents/travel-rules.ts'
import { awayFeed, awayOwners } from '../../extensions/for-agents/renderer/away-feed.ts'
import { gestures, giveAway } from '../../extensions/for-agents/renderer/gestures.ts'
import { INVENTORY_PAD, inventoryPad } from '../../extensions/for-agents/renderer/inventory-pad.ts'
import { deskMenu, paneMenu, readFacts, rowIdOf, type Row } from '../../extensions/for-agents/renderer/menus.ts'
import { FakeElement, page } from './support/channel-dom.ts'

Object.assign(globalThis, { document: page, CSS: { escape: (s: string) => s } })
Object.assign(page, { createElementNS: (_ns: string, tag: string) => new FakeElement(tag) })

const NOW = Date.parse('2026-12-26T12:00:00.000Z')
const T = '2026-12-20T10:00:00.000Z'
/** Nobody's: it only has the shape. */
const TOKEN = `ghp_${'a1B2'.repeat(9)}`
const own = (owner: string, since = T): Ownership => ({ owner, since, givenBy: 'user' })

interface There { machine?: string; label?: string; desks?: Record<string, { owner: string; off?: Inventory; panes?: string[]; since?: string }>; panes?: Record<string, Ownership>; inv?: Record<string, Inventory>; names?: Record<string, string> }
const NAMES: Record<string, string> = { K: 'Knot', N: 'Nilo' }
const fileOf = (o: There): string => {
  const desks = Object.entries(o.desks ?? {})
  return JSON.stringify(ownersDoc({
    desks: desks.map(([name, d], i) => ({ id: `d${i}`, name: name.replace(/#\d$/, ''), kind: 'queue', panes: (d.panes ?? []).map((id) => ({ id })) })),
    deskOwner: (id) => { const d = desks[Number(id.slice(1))]![1]; return own(d.owner, d.since) }, deskInventory: (id) => desks[Number(id.slice(1))]![1].off,
    paneOwners: Object.entries(o.panes ?? {}), paneInventory: (id) => o.inv?.[id], nameOf: (id) => (o.names ?? NAMES)[id] ?? id, label: o.label,
  }))
}
const awayFrom = (...all: There[]): AwayState => mergeOwners(all.map((o, i) => ({ machine: o.machine ?? `m${i}`, owners: readOwners(fileOf(o), NOW)! })))

/** An app with desk d1 "Site" (c1, c2), d2 "Loja", the loose pane "solta" and the agents given; every write is recorded. */
function appWith(o: { agents?: string[]; names?: Record<string, string>; objects?: [string, string, string, unknown][]; desks?: { id: string; name: string; panes: string[]; agent?: boolean }[]; fail?: (key: string) => boolean; answer?: (spec: DialogSpec) => Promise<string> | string } = {}) {
  const data = new Map<string, unknown>((o.objects ?? []).map(([k, id, key, v]) => [`${k}|${id}|${key}`, v]))
  const log: string[] = []
  const asked: DialogSpec[] = []
  const handlers = new Map<string, (s?: unknown, arg?: unknown) => unknown>()
  let pad: { create(host: unknown): { element: FakeElement } } | undefined
  const agents = o.agents ?? ['K']
  const names = { ...NAMES, ...o.names }
  const desks = o.desks ?? [{ id: 'd1', name: 'Site', panes: ['c1', 'c2'] }, { id: 'd2', name: 'Loja', panes: [] }]
  const none = { dispose() {} }
  const ui = {
    objects: {
      get: (k: string, id: string, key: string) => data.get(`${k}|${id}|${key}`),
      set: async (k: string, id: string, key: string, v: unknown) => {
        if (o.fail?.(`${k}:${id}:${key}`)) throw new Error('o disco recusou')
        log.push(`${k}:${id}:${key}=${JSON.stringify(key === 'owner' && v ? { ...(v as Ownership), since: '' } : v)}`)
        if (v === undefined) data.delete(`${k}|${id}|${key}`); else data.set(`${k}|${id}|${key}`, v)
      },
      entries: (k: string, key: string) => [...data].filter(([x]) => x.startsWith(`${k}|`) && x.endsWith(`|${key}`)).map(([x, v]) => [x.split('|')[1], v]),
      onDidChange: () => none,
    },
    desks: { list: () => desks, activeId: () => 'd1', menu: () => none, onDidChange: () => none },
    panes: { all: () => [...new Set([...desks.flatMap(d => d.panes), 'solta', ...agents])].map(id => ({ id, type: 'terminal', cwd: `/x/${id}`, agent: {} })), activeId: () => 'solta', slotFacts: () => undefined, personEmblem: () => undefined, tabMenu: () => none, reveal() {} },
    agents: { get: (id: string) => (agents.includes(id) ? { slotId: id, kind: 'claude', name: names[id] ?? id, alive: false } : undefined), list: () => [], nameOf: (id: string) => names[id] ?? id, onDidChange: () => none, focus() {} },
    commands: { registerCommand: (id: string, run: () => unknown) => { handlers.set(id, run); return none }, run: async () => {} },
    dialogs: { ask: async (spec: DialogSpec) => { asked.push(spec); return { choice: await (o.answer?.(spec) ?? 'give'), remember: false } } },
    pick: { list: async () => undefined },
    pads: { register: (p: typeof pad) => { pad = p; return none }, open() {} },
    test: { expose() {} },
  } as unknown as TetherUi
  return { ui, data, log, asked, handlers, drawPad: (): FakeElement => { inventoryPad(ui); return pad!.create({ setContext() {}, menuChanged() {} }).element } }
}
const labels = (rows: readonly Row[]): string[] => rows.map(r => (r.kind === 'info' ? `# ${r.text}` : r.kind === 'item' ? r.label : '---'))
const DESK = { kind: 'desk', id: 'd1' } as const
const PANE = { kind: 'pane', id: 'solta' } as const

beforeEach(() => { awayOwners.set({ desks: [], panes: [] }) })

describe('what is shown', () => {
  const SITE: There = { desks: { Site: { owner: 'K' } }, panes: { solta: own('K') } }
  test('the desk and the loose pane, with the button when that agent has a pane here, running or not', () => {
    awayOwners.set(awayFrom(SITE))
    const f = readFacts(appWith().ui)
    assert.deepEqual(labels(deskMenu(f, 'd1')), ['# Na outra máquina, quem comanda é Knot.', 'Dar a ele aqui', 'Dar a mesa a um agente…'])
    assert.deepEqual(labels(paneMenu(f, 'solta')).slice(0, 3), ['# Na outra máquina, quem comanda é Knot.', 'Dar a ele aqui', 'Dar esta guia a um agente…'])
    assert.deepEqual(labels(deskMenu(f, 'd2')), ['Dar a mesa a um agente…'], 'another desk says nothing')
  })
  test('without his pane here only the words', () => {
    awayOwners.set(awayFrom(SITE))
    const f = readFacts(appWith({ agents: [] }).ui)
    assert.deepEqual(labels(deskMenu(f, 'd1')), ['# Na outra máquina, quem comanda é Knot.', 'Dar a mesa a um agente…'])
    assert.equal(labels(paneMenu(f, 'solta')).includes('Dar a ele aqui'), false)
  })
  test('nothing is said where somebody commands here', () => {
    awayOwners.set(awayFrom(SITE))
    const f = readFacts(appWith({ objects: [['desk', 'd1', 'owner', own('N')], ['pane', 'solta', 'owner', own('N')]] }).ui)
    assert.equal([...labels(deskMenu(f, 'd1')), ...labels(paneMenu(f, 'solta'))].some(l => l.includes('outra máquina')), false)
  })
  test('an agent that commands itself there', () => {
    awayOwners.set(awayFrom({ panes: { solta: own('solta') } }))
    assert.deepEqual(labels(paneMenu(readFacts(appWith({ agents: ['solta'] }).ui), 'solta')).slice(0, 2), ['# Na outra máquina, este agente comanda a si mesmo.', 'Dar a ele aqui'])
  })
  test('a repeated name, here or there, is said and not guessed', () => {
    const want = ['# Na outra máquina, quem comanda é Knot.', '# Há mais de uma mesa Site: escolha você a quem dar.', 'Dar a mesa a um agente…']
    awayOwners.set(awayFrom(SITE))
    assert.deepEqual(labels(deskMenu(readFacts(appWith({ desks: [{ id: 'd1', name: 'Site', panes: [] }, { id: 'd2', name: 'Site', panes: [] }] }).ui), 'd1')), want)
    awayOwners.set(awayFrom({ desks: { 'Site#1': { owner: 'K' }, 'Site#2': { owner: 'N' } } }))
    assert.deepEqual(labels(deskMenu(readFacts(appWith().ui), 'd1')), want)
  })
  test('more than two machines: the last one to give, with its name when it has one', () => {
    const old: There = { label: 'sala', desks: { Site: { owner: 'N', since: '2026-12-19T10:00:00.000Z' } } }
    awayOwners.set(awayFrom({ label: 'note', desks: { Site: { owner: 'K' } } }, old))
    assert.equal(labels(deskMenu(readFacts(appWith().ui), 'd1'))[0], '# Na máquina note, quem comanda é Knot.')
    awayOwners.set(awayFrom(old, { desks: { Site: { owner: 'K' } } }))
    assert.equal(labels(deskMenu(readFacts(appWith().ui), 'd1'))[0], '# Na outra máquina, quem comanda é Knot.')
  })
  test('an agent desk is not offered to who has one here already', () => {
    awayOwners.set(awayFrom(SITE))
    const f = readFacts(appWith({ desks: [{ id: 'd1', name: 'Site', panes: [], agent: true }, { id: 'd2', name: 'Loja', panes: [], agent: true }], objects: [['desk', 'd2', 'owner', own('K')]] }).ui)
    assert.equal(labels(deskMenu(f, 'd1')).includes('Dar a ele aqui'), false)
  })
  test('a being that commands there: only the words, also with the same being here, and the click does nothing: nobody gives to a being on this screen', async () => {
    const id = 'being-kai'
    awayOwners.set(awayFrom({ desks: { Site: { owner: id, off: { type: false } } }, panes: { solta: own(id) }, names: { [id]: 'Kai' } }))
    const app = appWith({ objects: [['pane', id, 'being', { name: 'Kai' }]] })
    const f = readFacts(app.ui)
    assert.deepEqual(labels(deskMenu(f, 'd1')), ['# Na outra máquina, quem comanda é Kai.', 'Dar a mesa a um agente…'])
    assert.deepEqual(labels(paneMenu(f, 'solta')).slice(0, 2), ['# Na outra máquina, quem comanda é Kai.', 'Dar esta guia a um agente…'])
    for (const t of [DESK, PANE]) await giveAway(app.ui, t)
    assert.deepEqual([app.asked, app.log], [[], []])
  })
  test('the pad says it with a button of the keyboard and a whole name; its click asks', async () => {
    awayOwners.set(awayFrom(SITE))
    const app = appWith({ answer: () => 'cancel' })
    const el = app.drawPad()
    assert.equal(el.querySelector('.fa-away')!.textContent, 'Na outra máquina, quem comanda é Knot.')
    const b = el.querySelector('.fa-btn')!
    assert.deepEqual([b.tagName, b.textContent, b.getAttribute('aria-label')], ['BUTTON', 'Dar a ele aqui', 'Dar a ele aqui: a mesa Site a Knot'])
    b.click()
    await new Promise(r => setTimeout(r, 5))
    assert.equal(app.asked[0]!.situation, 'for-agents.give-away')
    assert.deepEqual(app.log, [])
  })
  test('the app asks at the start and at each news; the answer of before does not win, and a tetherd that does not know shows nothing', async () => {
    let hear = (): void => {}
    const answers: ((s: AwayState) => void)[] = []
    const off = awayFeed({ daemon: { request: () => new Promise(r => { answers.push(r as never) }), onEvent: (_: string, l: () => void) => { hear = l; return { dispose() {} } } } } as never)
    hear()
    const [first, last] = [awayFrom({ desks: { Velha: { owner: 'K' } } }), awayFrom(SITE)]
    answers[1]!(last); answers[0]!(first)
    await new Promise(r => setTimeout(r, 1))
    assert.deepEqual(awayOwners.state(), last)
    for (const x of off) x.dispose()
    assert.deepEqual(awayOwners.state().desks, [])
    for (const x of awayFeed({ daemon: { request: async () => { throw new Error('unknown-request') }, onEvent: () => ({ dispose() {} }) } } as never)) void x
    await new Promise(r => setTimeout(r, 1))
    assert.deepEqual(awayOwners.state().desks, [])
  })
})

describe('the click', () => {
  test('the question lists what he may not do; the "no" is written first and the owner last', async () => {
    awayOwners.set(awayFrom({ desks: { Site: { owner: 'K', off: { 'open-close': false, answer: false, send: true }, panes: ['c1', 'c2'] } }, inv: { c1: { type: false } } }))
    const app = appWith()
    await giveAway(app.ui, DESK)
    const q = app.asked[0]!
    assert.equal(q.title, 'Dar a mesa Site a Knot')
    assert.deepEqual(q.sections, [{ title: 'Ele não pode', lines: ['Responder pedido de permissão', 'Abrir e fechar guias nesta mesa', 'Digitar texto na guia (só na guia c1)'] }])
    assert.deepEqual(q.choices.map(c => c.label), ['Dar a mesa'])
    assert.deepEqual(app.log, [
      'desk:d1:inventory={"answer":false,"open-close":false}', 'pane:c1:inventory={"type":false}', 'desk:d1:owner={"owner":"K","since":"","givenBy":"user"}',
    ])
  })
  test('a loose pane the same way', async () => {
    awayOwners.set(awayFrom({ panes: { solta: own('K') }, inv: { solta: { interrupt: false } } }))
    const app = appWith()
    await giveAway(app.ui, PANE)
    assert.equal(app.asked[0]!.title, 'Dar a guia solta a Knot')
    assert.deepEqual(app.asked[0]!.sections, [{ title: 'Ele não pode', lines: ['Interromper'] }])
    assert.deepEqual(app.log, ['pane:solta:inventory={"interrupt":false}', 'pane:solta:owner={"owner":"K","since":"","givenBy":"user"}'])
  })
  test('a "no" that is not written leaves him without the desk', async () => {
    awayOwners.set(awayFrom({ desks: { Site: { owner: 'K', off: { type: false } } } }))
    const app = appWith({ fail: k => k === 'desk:d1:inventory' })
    await assert.rejects(giveAway(app.ui, DESK), /o disco recusou/)
    assert.deepEqual(app.log, [])
  })
  test('a "yes" of the file turns nothing on, and what was forbidden here stays', async () => {
    const state = awayFrom({ desks: { Site: { owner: 'K' } } })
    const hostile = readOwners(JSON.stringify({ v: 1, mesas: [{ nome: 'Site', dono: { id: 'K', nome: 'Knot' }, desde: T, desligado: [], ligado: ['type'], inventory: { type: true }, guias: [{ id: 'c1', desligado: [], ligado: ['keys'] }] }] }), NOW)!
    assert.deepEqual(hostile.desks[0], { ...state.desks[0], panes: [{ id: 'c1', off: [] }] })
    awayOwners.set({ desks: hostile.desks, panes: [] })
    const app = appWith({ objects: [['desk', 'd1', 'inventory', { type: false }], ['pane', 'c1', 'inventory', { keys: false }]] })
    await giveAway(app.ui, DESK)
    assert.deepEqual(app.log, ['desk:d1:owner={"owner":"K","since":"","givenBy":"user"}'])
    assert.deepEqual(app.asked[0]!.sections![0]!.lines, ['Digitar texto na guia', 'Teclar (só na guia c1)'])
  })
  test('nowhere he may more here than there, whatever was set on either side', async () => {
    const CAPS = ['type', 'keys', 'open-close']
    const some = [undefined, { type: false }, { type: true, keys: false }, { 'open-close': false }] as (Inventory | undefined)[]
    for (const deskThere of some) for (const paneThere of some) for (const deskHere of some) for (const paneHere of some) {
      awayOwners.set(awayFrom({ desks: { Site: { owner: 'K', ...(deskThere ? { off: deskThere } : {}), panes: ['c1'] } }, inv: paneThere ? { c1: paneThere } : {} }))
      const app = appWith({ objects: [...(deskHere ? [['desk', 'd1', 'inventory', deskHere]] : []), ...(paneHere ? [['pane', 'c1', 'inventory', paneHere]] : [])] as never })
      await giveAway(app.ui, DESK)
      for (const c of CAPS) {
        const here = capabilityOn(c, app.data.get('desk|d1|inventory') as Inventory, app.data.get('pane|c1|inventory') as Inventory, 'desk')
        if (here) assert.equal(capabilityOn(c, deskThere, paneThere, 'desk'), true, JSON.stringify({ c, deskThere, paneThere, deskHere, paneHere }))
      }
    }
  })
  test('a pane that there is another agent\'s is told in the question', async () => {
    awayOwners.set(awayFrom({ desks: { Site: { owner: 'K', panes: ['c1', 'c2'] } }, panes: { c2: own('N') } }))
    const app = appWith({ answer: () => 'cancel' })
    await giveAway(app.ui, DESK)
    const lines = app.asked[0]!.context!.lines.map(l => (typeof l === 'string' ? l : l.text))
    assert.equal(lines.includes('Lá, a guia c2 é de Nilo. Aqui ela fica com o dono da mesa até você dar a guia.'), true)
    assert.equal(lines.includes('Lá você não proibiu nada: tudo começa ligado.'), true)
    assert.deepEqual(app.log, [], 'saying no writes nothing')
  })
  test('the question names the pane that is here, also when the file calls it something else', async () => {
    awayOwners.set(awayFrom({ desks: { Site: { owner: 'K' } }, names: { K: 'Assistente oficial' } }))
    const app = appWith({ names: { K: 'Testes' }, answer: () => 'cancel' })
    await giveAway(app.ui, DESK)
    assert.equal(app.asked[0]!.title, 'Dar a mesa Site a Testes')
    assert.equal((app.asked[0]!.context!.lines[0] as { text: string }).text, 'Na outra máquina ele se chama Assistente oficial; aqui, Testes.')
  })
  test('given to somebody while she read: nothing is written', async () => {
    awayOwners.set(awayFrom({ desks: { Site: { owner: 'K', off: { type: false } } } }))
    const app = appWith({ answer: () => { app.data.set('desk|d1|owner', own('N')); return 'give' } })
    await giveAway(app.ui, DESK)
    assert.deepEqual(app.log, [])
  })
  test('what came while she read is not what she said yes to', async () => {
    awayOwners.set(awayFrom({ desks: { Site: { owner: 'K', off: { type: false } } } }))
    const app = appWith({ answer: () => { awayOwners.set(awayFrom({ desks: { Site: { owner: 'K' } } })); return 'give' } })
    await giveAway(app.ui, DESK)
    assert.equal(app.log[0], 'desk:d1:inventory={"type":false}')
  })
  test('no command gives it, declared or registered, whoever runs it', async () => {
    awayOwners.set(awayFrom({ desks: { Site: { owner: 'K' } }, panes: { solta: own('K') } }))
    const app = appWith()
    gestures(app.ui); inventoryPad(app.ui)
    const id = rowIdOf({ do: 'give-away', target: DESK })
    assert.equal(id, 'for-agents.give-away')
    assert.deepEqual([app.handlers.has(id), manifest.contributes!.commands!.some(c => c.command === id)], [false, false])
    for (const [name, run] of app.handlers) for (const t of [DESK, PANE]) for (const source of ['agent', undefined]) {
      try { await run(source, t) } catch { /* the input is refused */ }
      assert.deepEqual([app.log.filter(l => /:owner=\{/.test(l)), app.asked.map(q => q.situation)], [[], []], name)
    }
  })
})

describe('the file', () => {
  test('a name with a secret stays; ended owners, system desks and a "yes" do not go', () => {
    const doc = ownersDoc({
      desks: [{ id: 'a', name: TOKEN, kind: 'queue', panes: [] }, { id: 'b', name: 'Site', kind: 'queue', panes: [] }, { id: 'c', name: 'Sistema', kind: 'system', panes: [] }, { id: 'd', name: 'Fim', kind: 'queue', panes: [] }],
      deskOwner: id => (id === 'd' ? { ...own('K'), ended: { at: T, name: 'Knot' } } : own('K')), deskInventory: () => ({ type: true, keys: false }), paneOwners: [], paneInventory: () => undefined,
      nameOf: () => `senha=${TOKEN}`,
    })
    assert.deepEqual(doc, { v: 1, mesas: [{ nome: 'Site', dono: { id: 'K', nome: '' }, desde: T, desligado: ['keys'], guias: [] }], guias: [] })
  })
  test('the same things in another order say the same, and the name of an agent alone is no change', () => {
    const one = JSON.parse(fileOf({ desks: { A: { owner: 'K' }, B: { owner: 'N' } } }))
    const two = JSON.parse(fileOf({ desks: { B: { owner: 'N' }, A: { owner: 'K' } }, names: { K: 'Outro' } }))
    assert.equal(meaningOf(one), meaningOf(two))
    assert.notEqual(meaningOf(one), meaningOf(JSON.parse(fileOf({ desks: { A: { owner: 'N' } } }))))
  })
  test('hostile: names are one short plain line, dates of the future are the oldest, lists have an end', () => {
    assert.equal(plainName('Kn\u202Eot\u200B\n<b>x</b>\u0007'), 'Knot <b>x</b>')
    assert.equal([...plainName('ã'.repeat(5000))].length, LIMITS.name)
    const mesa = (nome: string, desde: unknown) => ({ nome, dono: { id: 'K', nome: 'Knot' }, desde, desligado: ['type', 'TYPE', 'type', 7, '__proto__', 'x'.repeat(99)] })
    const r = readOwners(JSON.stringify({ v: 1, mesas: [mesa('a', '2999-01-01'), mesa('b', 'ontem'), mesa('c', {}), ...Array.from({ length: 1000 }, (_, i) => mesa(`m${i}`, T))] }), NOW)!
    assert.deepEqual(r.desks.slice(0, 3).map(d => [d.since, d.off]), [['', ['type']], ['', ['type']], ['', ['type']]])
    assert.equal(r.desks.length, LIMITS.things)
  })
})
