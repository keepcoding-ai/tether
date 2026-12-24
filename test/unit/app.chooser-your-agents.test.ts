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

async function box(state: HandsAccountState, turnOn: () => Promise<string | undefined> = async () => undefined, claude = true) {
  let tell: (s: HandsAccountState) => void = () => {}
  const calls: string[] = []
  const account = new YourAgents({
    getHandsAccount: async () => state, listHandsAgents: async () => { calls.push('list'); return { ok: true, address: ADDRESS, agents: AGENTS } },
    signInHands: async a => { calls.push(`in ${a}`); tell({ state: 'entering', address: ADDRESS }); return { ok: true } },
    cancelHandsSignIn: async () => { calls.push('cancel'); tell({ state: 'out' }) },
    signOutHands: async () => { calls.push('out'); tell({ state: 'out' }); return { ok: true } },
    handsBySignIn: async () => false, claudeForHands: async () => claude, onHandsAccount: l => { tell = l; return () => {} }, openExternal: u => { calls.push(`open ${u}`) },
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

describe('the two ways of an agent', () => {
  const inside: HandsAccountState = { state: 'in', address: ADDRESS, agents: AGENTS }
  const CODE = 'account:code:ag-1'
  const ways = (v: View) => v.element.querySelectorAll('.ch-way')
  const marked = (v: View) => ways(v).filter(w => w.getAttribute('aria-selected') === 'true').map(w => w.dataset.way)
  const pressWay = async (v: View, id: string) => { ways(v).find(w => w.dataset.way === id)!.fire('click', { detail: 1 }); await settle() }
  const highlight = async (v: View, id: string) => { rowOf(v, id)!.fire('click', { detail: 1 }); await settle() }
  const field = (v: View) => v.element.querySelector('.ch-q')!

  test('only on the highlighted agent, talking first; the screen reader follows the one in use', async () => {
    const b = await box(inside)
    assert.equal(ways(b.view).length, 0, 'the other rows stay as they were')
    await highlight(b.view, 'talk:ag-1')
    assert.deepEqual(ways(b.view).map(w => w.childNodes[0]!.textContent), ['Conversar', 'Trabalhar com o Claude Code'])
    assert.deepEqual(marked(b.view), ['account:talk:ag-1'])
    assert.equal(rowOf(b.view, 'talk:ag-1')!.getAttribute('role'), 'group')
    press(b.view, 'ArrowRight'); await settle()
    assert.deepEqual(marked(b.view), [CODE])
    const active = ways(b.view).find(w => w.dataset.way === CODE)!
    assert.deepEqual([field(b.view).getAttribute('aria-activedescendant'), active.getAttribute('aria-label')], [active.id, 'Trabalhar com o Claude Code, com Sara'])
    assert.match(b.view.element.querySelector('.ch-bottom')!.textContent, /Trabalhar.*com o Claude Code/)
    press(b.view, 'ArrowLeft'); await settle()
    assert.deepEqual(marked(b.view), ['account:talk:ag-1'])
    press(b.view, 'ArrowRight'); await settle()
    await highlight(b.view, 'talk:ag-2')
    assert.deepEqual(marked(b.view), ['account:talk:ag-2'], 'another row starts at talking')
    assert.equal(rowOf(b.view, 'talk:ag-1')!.getAttribute('role'), 'option')
    await highlight(b.view, 'talk:ag-1')
    assert.deepEqual(marked(b.view), ['account:talk:ag-1'])
  })

  test('→ in the middle of the text is the caret\'s, and on another row does nothing', async () => {
    const b = await box(inside)
    search(b.view, 'sara'); await settle()
    field(b.view).setSelectionRange(1, 1)
    press(b.view, 'ArrowRight'); await settle()
    assert.deepEqual(marked(b.view), ['account:talk:ag-1'])
    field(b.view).setSelectionRange(4, 4)
    press(b.view, 'ArrowRight'); await settle()
    assert.deepEqual(marked(b.view), [CODE])
  })

  test('Enter by the keyboard asks first; "Permitir nesta sessão" has the focus and opens, once', async () => {
    const b = await box(inside)
    search(b.view, 'sara'); await settle()
    press(b.view, 'ArrowRight'); press(b.view, 'Enter'); await settle()
    assert.deepEqual(b.opened, [])
    assert.equal(b.view.element.querySelector('.ch-list')!.hidden, true)
    assert.equal(panel(b.view)!.textContent, 'Sara quer usar o Claude Code nesta sessão.Sara vai comandar as suas guias do tether sem perguntar a cada vez. Para mexer em arquivos e rodar comandos, o Claude Code ainda pede licença.Permitir nesta sessãoNão permitir')
    assert.equal(page.activeElement?.textContent, 'Permitir nesta sessão')
    // The second click of a double click, and the Enter still held, are not an answer.
    page.activeElement!.fire('click', { detail: 2 }); await settle()
    let held = false
    page.activeElement!.fire('keydown', { key: 'Enter', repeat: true, preventDefault: () => { held = true } })
    assert.deepEqual([held, b.opened], [true, []])
    await click(b.view, 'Permitir nesta sessão')
    assert.deepEqual(b.opened, [{ choice: { kind: 'account', ref: CODE, allowed: true }, cwd: 'D:\\obra' }])
    assert.equal(panel(b.view), null)
  })

  test('"Não permitir" and Esc go back to the list as it was, nothing opened; the next time asks again', async () => {
    const b = await box(inside)
    await highlight(b.view, 'talk:ag-1')
    await pressWay(b.view, CODE)
    await click(b.view, 'Não permitir')
    assert.deepEqual([panel(b.view), b.view.element.querySelector('.ch-list')!.hidden, page.activeElement === field(b.view), marked(b.view)], [null, false, true, [CODE]])
    press(b.view, 'Enter'); await settle()
    assert.ok(panel(b.view))
    b.view.element.fire('keydown', { key: 'Escape', target: panel(b.view) }); await settle()
    assert.deepEqual([panel(b.view), b.opened, b.cancels()], [null, [], 0])
  })

  test('talking by its button asks nothing; the numbers and the double click stay with talking', async () => {
    const b = await box(inside)
    await highlight(b.view, 'talk:ag-1')
    await pressWay(b.view, 'account:talk:ag-1')
    assert.deepEqual(b.opened.map(o => o.choice), [{ kind: 'account', ref: 'account:talk:ag-1' }])
    press(b.view, 'ArrowRight'); await settle()
    assert.deepEqual(marked(b.view), [CODE])
    const n = rowOf(b.view, 'talk:ag-1')!.querySelector('.ch-n')?.textContent ?? /\d/.exec(rowOf(b.view, 'talk:ag-1')!.textContent)![0]
    press(b.view, n); await settle()
    assert.deepEqual(marked(b.view), ['account:talk:ag-1'])
  })

  test('"claude code" with the name goes straight to that way', async () => {
    const b = await box(inside)
    search(b.view, 'claude code sara'); await settle()
    const row = rowOf(b.view, 'code:ag-1')!
    if (!row.classList.contains('hl')) { row.fire('click', { detail: 1 }); await settle() }
    assert.deepEqual(marked(b.view), [CODE])
    press(b.view, 'Enter'); await settle()
    assert.match(panel(b.view)!.textContent, /^Sara quer usar o Claude Code nesta sessão\./)
  })

  test('Claude Code is not here: what can still be done, and how to install it; nothing opens', async () => {
    const b = await box(inside, async () => undefined, false)
    await highlight(b.view, 'talk:ag-2')
    await pressWay(b.view, 'account:code:ag-2')
    assert.equal(panel(b.view)!.textContent, 'O Claude Code não está nesta máquinaVocê ainda pode conversar com <b>Beto</b>Como instalarVoltar')
    assert.equal(panel(b.view)!.querySelector('b'), null)
    await click(b.view, 'Como instalar')
    assert.equal(b.calls.at(-1), 'open https://code.claude.com/docs/en/setup')
    await click(b.view, 'Voltar')
    assert.deepEqual([panel(b.view), b.opened], [null, []])
  })
})
