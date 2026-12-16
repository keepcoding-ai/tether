// The card of an extension from outside, and the questions that turn one on, go back and take one out, exist only under a hold that keeps the agents off this machine (app/main/extension-install.ts,
// decision-hold.ts): none, nothing is asked; fallen, nothing is done; and every way out lets go of it.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { DecisionHold } from '../../app/main/decision-hold.ts'
import { ExtensionInstall } from '../../app/main/extension-install.ts'
import type { ExtensionChoices } from '../../app/shared/ext-state.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'
import type { InspectResult, InstallOutcome, OutsideList, Question, QuestionResult } from '../../app/shared/extension-install.ts'
import { EXTENSIONS_DIR } from '../../app/shared/installed-extensions.ts'
import { STAGING_DIR } from '../../src/core/extension-install.ts'
import { Executor } from '../../src/exec/executor.ts'

const base = mkdtempSync(join(tmpdir(), 'tether-ext-hold-'))
const exec = new Executor({ mode: 'inline' })
after(async () => { await exec.close(); rmSync(base, { recursive: true, force: true }) })
let dirs = 0

/** `ours`: the product's; `requires`: what the one of the folder needs. */
function setup(ours: readonly ExtensionManifest[] = [], requires: readonly string[] = []) {
  const home = join(base, `h${dirs}`), source = join(base, `s${dirs++}`)
  mkdirSync(home); mkdirSync(source)
  const write = (version: string, id = 'probe'): void => writeFileSync(join(source, 'manifest.json'), JSON.stringify({ id, version, displayName: 'Sonda', hosts: ['main'], engines: { tether: '^1.0' }, access: ['lê as notas'], requires }))
  write('1.0.0')
  writeFileSync(join(source, 'main.js'), 'export function activate() {}')
  const handlers = new Map<string, (e: unknown, arg?: unknown) => unknown>()
  const log: string[] = []
  /** Every hold taken: `up` until released or fallen. */
  const holds: { up: boolean; released: number }[] = []
  const state = { refuse: false, gate: undefined as Promise<void> | undefined, trash: async (): Promise<void> => {}, choices: { enabled: [], disabled: [] } as ExtensionChoices, chosen: [] as string[] }
  const install = new ExtensionInstall({
    home, exec, ipc: { handle: (ch, fn) => { handlers.set(ch, fn as never) } }, log: m => { log.push(m) }, taken: ours.map(m => m.id),
    trash: () => state.trash(), choose: (id, on) => { state.chosen.push(`${id} ${on}`); return true }, replaced: () => false,
    choices: () => ({ catalog: ours, choices: state.choices, product: { builtin: [], default: [], companions: {} }, faults: [] }),
    guard: {
      hold: async (): Promise<DecisionHold> => {
        await state.gate
        if (state.refuse) throw new Error('sem conexão com o tetherd')
        const h = { up: true, released: 0 }
        holds.push(h)
        return { live: () => h.up, release: () => { h.up = false; h.released++ } }
      },
    },
  })
  const ask = <T>(name: string, arg?: unknown): Promise<T> => Promise.resolve(handlers.get(`extensions:outside-${name}`)!({}, arg) as T)
  const inspect = (): Promise<InspectResult> => ask('inspect', { folder: source })
  return {
    install, state, holds, log, ask, inspect, write,
    card: async (): Promise<string> => { const r = await inspect(); assert.equal(r.kind, 'card', JSON.stringify(r)); return (r as { token: string }).token },
    confirm: (token: string) => ask<InstallOutcome>('confirm', token),
    open: (act: Question['act'], id = 'probe') => ask<QuestionResult>('ask', { act, id }),
    question: async (act: Question['act']): Promise<string> => { const r = await ask<QuestionResult>('ask', { act, id: 'probe' }); assert.ok(r.ok, JSON.stringify(r)); return r.token },
    installed: async () => (await ask<OutsideList>('list')).installed.map(x => x.version),
    copies: () => { const d = join(home, EXTENSIONS_DIR, STAGING_DIR); return existsSync(d) ? readdirSync(d).length : 0 },
    up: () => holds.filter(h => h.up).length,
  }
}

test('the hold stands before the card does; without one there is no card, the copy goes, and she reads what to do', async () => {
  const t = setup()
  let take!: () => void
  t.state.gate = new Promise(r => { take = r })
  let seen: InspectResult | undefined
  const asked = t.inspect().then(r => { seen = r; return r })
  while (!t.copies()) await new Promise(r => setTimeout(r, 5))
  await new Promise(r => setTimeout(r, 50))
  assert.equal(seen, undefined)
  t.state.refuse = true
  take()
  const answer = await asked
  assert.ok(answer.kind === 'error', JSON.stringify(answer))
  assert.match(answer.message, /tente de novo.*Reiniciar o tetherd/)
  assert.deepEqual([t.copies(), t.up()], [0, 0])
  t.state.refuse = false
  await t.card()
  assert.equal(t.up(), 1)
})

test('what shows no card takes no hold', async () => {
  const t = setup()
  assert.equal((await t.ask<InspectResult>('inspect', { folder: base })).kind, 'error')
  t.write('1.0.0', 'Not An Id')
  assert.equal((await t.inspect()).kind, 'problems')
  t.write('1.0.0')
  assert.deepEqual(await t.confirm(await t.card()), { ok: true })
  assert.equal((await t.inspect()).kind, 'same')
  assert.equal(t.holds.length, 1)
})

test('confirming lets go of it, installed or not; cancelling and another inspect too', async () => {
  const t = setup()
  assert.deepEqual(await t.confirm(await t.card()), { ok: true })
  assert.equal(t.up(), 0)
  t.write('2.0.0')
  await t.ask('cancel', await t.card())
  assert.equal(t.up(), 0)
  const first = await t.card(), second = await t.card()
  assert.deepEqual(t.holds.map(h => h.up), [false, false, false, true])
  assert.equal((await t.confirm(first)).ok, false)
  assert.equal(t.up(), 1, 'a stale token leaves the card on screen as it was')
  await t.ask('cancel', first)
  assert.equal(t.up(), 1)
  // The copy was touched: it is refused, and the agents are let go all the same.
  const staged = join(base, `h${dirs - 1}`, EXTENSIONS_DIR, STAGING_DIR)
  for (const d of readdirSync(staged)) writeFileSync(join(staged, d, 'main.js'), 'changed')
  assert.equal((await t.confirm(second)).ok, false)
  assert.equal(t.up(), 0)
  assert.deepEqual(await t.installed(), ['1.0.0'])
})

test('a hold that fell while she decided installs nothing', async () => {
  const t = setup()
  const token = await t.card()
  t.holds[0]!.up = false
  const r = await t.confirm(token)
  assert.equal(r.ok, false)
  assert.match((r as { message: string }).message, /Escolha a pasta de novo/)
  assert.deepEqual([await t.installed(), t.copies()], [[], 0])
  assert.deepEqual(await t.confirm(await t.card()), { ok: true })
})

test('the page that held the card gone: it goes, also when it was still being made', async () => {
  const t = setup()
  const token = await t.card()
  t.install.pageGone()
  await t.install.settled()
  assert.deepEqual([t.up(), t.copies(), (await t.confirm(token)).ok], [0, 0, false])
  let take!: () => void
  t.state.gate = new Promise(r => { take = r })
  const making = t.inspect()
  t.install.pageGone()
  const next = t.inspect() // the page loaded again
  take()
  await making
  assert.equal((await next).kind, 'card')
  assert.deepEqual([t.up(), t.copies()], [1, 1])
  t.install.pageGone()
  await t.install.settled()
  assert.deepEqual([t.up(), t.copies()], [0, 0])
})

/** Version 2.0.0 over 1.0.0, off; `now` is all that a yes could change. */
async function withTwo() {
  const t = setup()
  await t.confirm(await t.card())
  t.write('2.0.0')
  await t.confirm(await t.card())
  t.state.chosen.length = 0
  return { ...t, now: async () => [await t.installed(), t.state.chosen] }
}
const OTHER = { 'turn-on': 'remove', revert: 'turn-on', remove: 'revert' } as const
const BEFORE = [['2.0.0'], []]

for (const [act, nothing, done] of [
  ['turn-on', 'Nada foi ligado', [['2.0.0'], ['probe true']]],
  ['revert', 'Nada foi trocado', [['1.0.0'], []]],
  ['remove', 'Nada foi tirado', [[], ['probe false']]],
] as const) {
  test(`${act}: asked only under a hold, and only the token of the question does it, once`, async () => {
    const t = await withTwo()
    t.state.refuse = true
    assert.match((await t.open(act) as { message: string }).message, /Não abri a confirmação.*Reiniciar o tetherd/)
    t.state.refuse = false
    assert.equal((await t.open(act, 'Not An Id')).ok, false)
    assert.equal((await t.confirm('probe')).ok, false, 'an id is no answer')
    assert.deepEqual([await t.now(), t.up()], [BEFORE, 0])
    const token = await t.question(act)
    assert.equal(t.up(), 1)
    assert.equal((await t.confirm('probe')).ok, false)
    assert.deepEqual([await t.now(), t.up()], [BEFORE, 1], 'what does not answer it leaves it on screen')
    assert.deepEqual(await t.confirm(token), { ok: true })
    assert.deepEqual([await t.now(), t.up()], [done, 0])
    assert.match((await t.confirm(token) as { message: string }).message, /já foi usada/)
    assert.deepEqual(await t.now(), done)
  })

  test(`${act}: a hold that fell while she decided does nothing`, async () => {
    const t = await withTwo()
    const token = await t.question(act)
    const hold = t.holds.at(-1)!
    hold.up = false
    assert.ok((await t.confirm(token) as { message: string }).message.startsWith(`${nothing}: a ligação com o tetherd caiu`))
    assert.equal((await t.confirm(token)).ok, false)
    assert.deepEqual([await t.now(), hold.released], [BEFORE, 1])
  })

  test(`${act}: cancelling, the page gone, and a card or a question opened after it let go of the hold`, async () => {
    const t = await withTwo()
    t.write('3.0.0')
    let token = ''
    const ends: [string, () => Promise<unknown>, number][] = [
      ['cancel', () => t.ask('cancel', token), 0],
      ['page gone', () => { t.install.pageGone(); return t.install.settled() }, 0],
      ['a question of another act', () => t.question(OTHER[act]), 1],
      ['a card', () => t.card(), 1],
    ]
    for (const [what, end, up] of ends) {
      token = await t.question(act)
      const hold = t.holds.at(-1)!
      await end()
      assert.deepEqual([hold.up, hold.released, t.up()], [false, 1, up], what)
      assert.equal((await t.confirm(token)).ok, false, what)
    }
    await t.question(act)
    assert.deepEqual([t.copies(), t.up()], [0, 1], 'and the question drops the card, with its copy')
    assert.deepEqual(await t.now(), BEFORE)
  })
}

test('turning on one of the product that makes one from outside run again: only under a hold, which every way out lets go of', async () => {
  const t = setup([{ id: 'note', version: '1', displayName: 'Nota', hosts: ['renderer'] }], ['note'])
  t.state.choices = { enabled: ['note', 'probe'], disabled: [] }
  assert.deepEqual(await t.confirm(await t.card()), { ok: true })
  t.state.choices = { enabled: ['probe'], disabled: ['note'] }
  t.state.chosen.length = 0
  const open = async (): Promise<string> => { const r = await t.open('turn-on', 'note'); assert.ok(r.ok, JSON.stringify(r)); return r.token }
  t.state.refuse = true
  assert.match((await t.open('turn-on', 'note') as { message: string }).message, /Não abri a confirmação/)
  t.state.refuse = false
  assert.deepEqual([t.state.chosen, t.up()], [[], 0])
  const dropped = await open()
  assert.equal(t.up(), 1)
  await t.ask('cancel', dropped)
  assert.equal((await t.confirm(dropped)).ok, false)
  const fell = await open()
  t.holds.at(-1)!.up = false
  assert.equal((await t.confirm(fell)).ok, false)
  assert.deepEqual([t.state.chosen, t.up()], [[], 0])
  assert.deepEqual(await t.confirm(await open()), { ok: true })
  assert.deepEqual([t.state.chosen, t.up()], [['note true'], 0])
})

test('an act that fails lets go of the hold', async () => {
  const t = await withTwo()
  t.state.trash = async () => { throw new Error('recusado') }
  assert.equal((await t.confirm(await t.question('remove'))).ok, false)
  assert.deepEqual([await t.installed(), t.up()], [['2.0.0'], 0])
})
