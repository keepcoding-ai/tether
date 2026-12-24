// "Seus agentes" in the real chooser (chooser.ts, sign-in-panel.ts) on the stand-in page, by the keyboard and the mouse.
import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { chooserOf, FakeElement, loadEmpty, page, press, PROFILES, search, settle } from './support/empty-dom.ts'
import { handsProblem, type HandsAccountState } from '../../src/agents/hands-account.ts'
import { YourAgents } from '../../app/renderer/your-agents.ts'

before(loadEmpty)

const ADDRESS = 'https://agentes.suaempresa.com'
const LINK = 'https://agentes.suaempresa.com/device?c=1'
const AGENTS = [{ id: 'ag-1', name: 'Sara' }, { id: 'ag-2', name: '<b>Beto</b>' }]
const entering: HandsAccountState = { state: 'entering', address: ADDRESS, code: 'WXYZ-1234', url: LINK, browserOpened: true }

async function box(state: HandsAccountState, turnOn: () => Promise<string | undefined> = async () => undefined) {
  let tell: (s: HandsAccountState) => void = () => {}
  const calls: string[] = []
  const account = new YourAgents({
    getHandsAccount: async () => state, listHandsAgents: async () => { calls.push('list'); return { ok: true, address: ADDRESS, agents: AGENTS } },
    signInHands: async a => { calls.push(`in ${a}`); tell({ state: 'entering', address: ADDRESS }); return { ok: true } },
    cancelHandsSignIn: async () => { calls.push('cancel'); tell({ state: 'out' }) },
    signOutHands: async () => { calls.push('out'); tell({ state: 'out' }); return { ok: true } },
    handsBySignIn: async () => false, onHandsAccount: l => { tell = l; return () => {} }, openExternal: u => { calls.push(`open ${u}`) },
  }, turnOn)
  const opened: { choice: { kind: string; ref?: string }; cwd: string }[] = []
  let cancels = 0
  const open = () => chooserOf({
    profiles: () => PROFILES, recentProfiles: () => [], habits: async () => ({ desk: { folders: [], profiles: [] }, global: { folders: [], profiles: [] } }),
    pickFolder: async () => null, openProfiles: () => {}, account,
  }, { mode: 'popup', origin: 'add', folder: 'D:\\obra', onOpen: async (choice: { kind: string; ref?: string }, cwd: string) => { opened.push({ choice, cwd }); return undefined }, onCancel() { cancels++ } })
  const view = open()
  await settle()
  return { view, open, calls, opened, account, cancels: () => cancels, tell: async (s: HandsAccountState) => { tell(s); await settle() } }
}
type View = { element: FakeElement }
const rowOf = (v: View, id: string) => v.element.querySelectorAll('.ch-item').find(e => e.dataset.id === `account:${id}`)
const panel = (v: View) => v.element.querySelector('.ch-acct')
const click = async (v: View, text: string) => { const b = v.element.querySelectorAll('button').find(e => e.textContent === text); assert.ok(b, `button ${text}`); b.click(); await settle() }
/** Presses the button of a row, as a click that reaches the list. */
const act = async (v: View, id: string) => { rowOf(v, id)!.querySelector('.ch-act')!.fire('click', { detail: 1 }); await settle() }

describe('out of the account', () => {
  test('one click: turned on, the address, the code, the browser again, and the agents', async () => {
    let on = 0
    const b = await box({ state: 'out', address: ADDRESS }, async () => { on++; return undefined })
    search(b.view, 'entrar'); await settle()
    b.view.element.querySelectorAll('.ch-item').find(e => e.dataset.id === 'account:sign-in')!.fire('click', { detail: 1 })
    press(b.view, 'Enter'); await settle()
    assert.equal(on, 1)
    const input = panel(b.view)!.querySelector('.ch-acct-in')!
    assert.equal(input.value, ADDRESS)
    assert.equal(page.activeElement, input)
    input.fire('keydown', { key: 'Enter' }); await settle()
    assert.deepEqual(b.calls, [`in ${ADDRESS}`])
    await b.tell(entering)
    assert.match(panel(b.view)!.textContent, /Confira este código no navegador que abriu.*WXYZ-1234.*Esperando você confirmar…/)
    await click(b.view, 'Abrir o navegador de novo')
    assert.equal(b.calls.at(-1), `open ${LINK}`)
    await b.tell({ state: 'in', address: ADDRESS, agents: AGENTS })
    assert.equal(panel(b.view), null)
    assert.equal(rowOf(b.view, 'talk:ag-1')!.classList.contains('hl'), true, 'the first agent is the highlight: Enter talks to it')
  })

  test('closing does not end it: the next chooser shows the same code; Esc goes back to the list, then cancels', async () => {
    const b = await box({ state: 'out' })
    await b.tell({ ...entering, browserOpened: false } as HandsAccountState)
    b.view.dispose()
    const again = b.open(); await settle()
    assert.match(panel(again)!.textContent, /WXYZ-1234/)
    assert.ok(again.element.querySelectorAll('button').some(e => e.textContent === 'Abrir o navegador'))
    again.element.fire('keydown', { key: 'Escape', target: panel(again) }); await settle()
    assert.equal(panel(again), null)
    assert.deepEqual([b.cancels(), b.calls], [0, []])
    assert.ok(rowOf(again, 'sign-in'))
  })

  test('Cancelar ends it; a refusal comes back to the field with the reason', async () => {
    const b = await box(entering)
    await act(b.view, 'sign-in')
    await b.tell({ state: 'out', address: ADDRESS, problem: handsProblem('denied') })
    assert.match(panel(b.view)!.textContent, /recusada no navegador/)
    await b.tell(entering)
    await click(b.view, 'Cancelar')
    // The bottom band has a "Cancelar" of its own: the sign-in's is the one in its panel.
    if (panel(b.view)) { panel(b.view)!.querySelectorAll('button').find(e => e.textContent === 'Cancelar')!.click(); await settle() }
    assert.deepEqual([b.calls.includes('cancel'), panel(b.view)], [true, null])
  })

  test('it could not be turned on: the reason is said, also while searching, and no sign-in opens', async () => {
    const b = await box({ state: 'out' }, async () => 'Não consegui ligar.')
    await act(b.view, 'sign-in')
    assert.equal(panel(b.view), null)
    assert.match(b.view.element.querySelector('.ch-list')!.textContent, /Não consegui ligar\./)
    search(b.view, 'entrar'); await settle()
    await act(b.view, 'sign-in')
    assert.match(b.view.element.querySelector('.ch-list')!.textContent, /Não consegui ligar\./)
  })
})

describe('in the account', () => {
  test('Enter on an agent opens the conversation in the folder; its name is text only', async () => {
    const b = await box({ state: 'in', address: ADDRESS, agents: AGENTS })
    assert.deepEqual(b.calls, ['list'])
    assert.ok(rowOf(b.view, 'talk:ag-2')!.textContent.includes('<b>Beto</b>'))
    assert.equal(rowOf(b.view, 'talk:ag-2')!.querySelector('b'), null)
    search(b.view, 'sara'); await settle()
    press(b.view, 'Enter'); await settle()
    assert.deepEqual(b.opened, [{ choice: { kind: 'account', ref: 'account:talk:ag-1' }, cwd: 'D:\\obra' }])
  })

  test('the list that arrives leaves the typing and the highlight alone', async () => {
    const b = await box({ state: 'in', address: ADDRESS, agents: AGENTS })
    rowOf(b.view, 'talk:ag-2')!.fire('click', { detail: 1 })
    await b.tell({ state: 'in', address: ADDRESS, agents: [...AGENTS, { id: 'ag-3', name: 'Caio' }] })
    assert.equal(rowOf(b.view, 'talk:ag-2')!.classList.contains('hl'), true)
    assert.ok(rowOf(b.view, 'talk:ag-3'))
  })

  test('the foot: changing accounts signs out and asks for the address, filled', async () => {
    const b = await box({ state: 'in', address: ADDRESS, agents: AGENTS })
    assert.match(b.view.element.querySelector('.ch-acct-foot')!.textContent, /^agentes\.suaempresa\.com.*Trocar de conta.*Sair$/)
    await click(b.view, 'Trocar de conta')
    assert.equal(b.calls.at(-1), 'out')
    assert.equal(panel(b.view)!.querySelector('.ch-acct-in')!.value, ADDRESS)
  })

  test('not answering: "Tentar de novo" asks again', async () => {
    const b = await box({ state: 'in', address: ADDRESS, agents: AGENTS, problem: handsProblem('unreachable') })
    await act(b.view, 'retry')
    assert.deepEqual(b.calls, ['list', 'list'])
  })
})
