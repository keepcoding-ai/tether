// "Discutir" with one agent: the box at the foot of the agent's tab (renderer/agent-ask.ts), over a fake core that mounts and takes
// down the foot as the app does, and the act of the issue's tab that places it (or falls back to the pick box). The height of the
// box, the growing of the field, the keyboard between terminal and foot and the look are proven only in the app.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { PaneFoot, PaneFootView } from '../../app/renderer/ext-api.ts'
import { AgentAsk, type AskCitation } from '../../extensions/issues/renderer/agent-ask.ts'
import type { Told } from '../../extensions/issues/renderer/client.ts'
import { cardView } from '../../extensions/issues/renderer/quote-rules.ts'
import { askQuestion } from '../../extensions/issues/item-rules.ts'
import { doc, FNode, setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { ISSUE_ID, Scene } from './issues-screen-fixture.ts'

interface Sent { issue: string; agent: string; item: string | undefined; text: string; ok(told?: Partial<Told>): void; fail(why: string): void }

function rig() {
  const feet = new Map<string, { foot: PaneFoot; host: FNode; view: PaneFootView | undefined }>()
  const sent: Sent[] = []
  const said: string[] = []
  const log: string[] = []
  const opened: [string, string | undefined][] = []
  const state = { tab: true, taken: false }
  const show = (agent: string): void => { const f = feet.get(agent)!; f.view ??= f.foot.mount(f.host as never, agent) }
  const hide = (agent: string): void => { const f = feet.get(agent)!; f.view?.dispose(); f.view = undefined }
  const ask = new AgentAsk({
    setFoot: (agent, foot) => {
      log.push(`${foot ? 'set' : 'take'} ${agent}`)
      if (state.taken) return false
      if (feet.has(agent)) hide(agent)
      feet.delete(agent)
      if (foot) { feet.set(agent, { foot, host: new FNode('div'), view: undefined }); show(agent) }
      return true
    },
    hasTab: () => state.tab,
    showAgent: (agent) => { log.push(`show ${agent}`) },
    send: (issue, agent, item, text) => new Promise((ok, fail) => {
      sent.push({ issue, agent, item, text, ok: (told) => ok({ agent, name: agent, state: 'inside', ...told }), fail: (why) => fail(new Error(why)) })
    }),
    open: (issue, item) => { opened.push([issue, item]) },
    identity: (_agent, name) => { const e = new FNode('span'); e.className = 'aid-view'; e.textContent = name; return e as never },
    say: (text) => { said.push(text) },
  })
  const el = (agent: string, selector: string): FNode => { const e = feet.get(agent)?.host.querySelector(selector); assert.ok(e, `${selector} of ${agent}`); return e }
  const field = (agent: string): FNode => el(agent, '.is-ask-in')
  const type = (agent: string, text: string): void => { field(agent).value = text; field(agent).fire('input') }
  const key = (agent: string, k: string, more: object = {}) => field(agent).fire('keydown', { key: k, ...more })
  return { ask, feet, sent, said, log, opened, state, el, field, type, key, show, hide }
}

const scene = new Scene('a')
scene.act((d, s) => askQuestion(d, { question: 'Qual planta?' }, s))
scene.act((d, s) => askQuestion(d, { question: 'Qual porta?' }, s))
const [q1, q2] = scene.items.questions.map((q) => q.id) as [string, string]
const cite = (item: string | undefined): AskCitation => ({ issue: ISSUE_ID, item, card: cardView(scene.document(), item)! })
const bia = { id: 'b1', name: 'bia' }
const ana = { id: 'a1', name: 'ana' }

describe('the box at the foot of the agent\'s tab', () => {
  test('placed first, then the tab comes; the line says to whom, the card what about, and the card opens the issue', () => {
    const r = rig()
    assert.equal(r.ask.ask(bia, cite(q1)), true)
    assert.deepEqual(r.log, ['set b1', 'show b1'])
    assert.equal(r.el('b1', '.is-ask-to').textContent, 'parabia')
    assert.equal(r.el('b1', '.is-cit-q').textContent, 'Qual planta?')
    assert.equal(r.field('b1').placeholder, 'O que você quer dizer sobre isso?')
    assert.equal(r.field('b1').getAttribute('aria-label'), 'Escreva para bia')
    assert.deepEqual([r.el('b1', '.is-ask-x').title, r.el('b1', '.is-ask-go').title], ['Tirar a citação', 'Enviar'])
    r.el('b1', '.is-cit').fire('click')
    assert.deepEqual(r.opened, [[ISSUE_ID, q1]])
  })

  test('the issue itself is cited in its short form', () => {
    const r = rig()
    r.ask.ask(bia, cite(undefined))
    r.el('b1', '.is-cite').fire('click')
    assert.deepEqual(r.opened, [[ISSUE_ID, undefined]])
  })

  test('with no tab, or a foot that is another\'s, nothing is placed, shown or kept', () => {
    const r = rig()
    r.state.tab = false
    assert.equal(r.ask.ask(bia, cite(q1)), false)
    assert.deepEqual(r.log, [])
    r.state.tab = true
    r.state.taken = true
    assert.equal(r.ask.ask(bia, cite(q1)), false)
    assert.deepEqual(r.log, ['set b1'])
    assert.equal(r.ask.size, 0)
  })

  test('the pane leaving the screen and coming back keeps the text, the citation and the caret', () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    r.type('b1', 'fecha assim')
    Object.assign(r.field('b1'), { selectionStart: 2, selectionEnd: 5 })
    r.hide('b1')
    assert.ok(r.feet.get('b1')!.host.querySelector('.is-ask') === null, 'the view left nothing behind')
    let caret: number[] = []
    const make = doc.createElement
    doc.createElement = (tag: string) => Object.assign(make(tag), tag === 'textarea' ? { setSelectionRange: (a: number, b: number) => { caret = [a, b] } } : {})
    try { r.show('b1') } finally { doc.createElement = make }
    assert.equal(r.field('b1').value, 'fecha assim')
    assert.equal(r.el('b1', '.is-cit-q').textContent, 'Qual planta?')
    assert.deepEqual(caret, [2, 5])
  })

  test('the focus of the view is the field', () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    r.feet.get('b1')!.view!.focus()
    assert.ok(doc.activeElement === r.field('b1'), 'the field')
  })

  test('the field is as tall as its text', () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    Object.assign(r.field('b1'), { scrollHeight: 80 })
    r.type('b1', 'um\ndois\ntrês')
    assert.equal(r.field('b1').style.height, '80px')
  })

  test('the ✕ and Escape take the box and keep the text; the next one brings it back with the new citation', () => {
    for (const away of [(r: ReturnType<typeof rig>) => { r.el('b1', '.is-ask-x').fire('click') }, (r: ReturnType<typeof rig>) => { r.key('b1', 'Escape') }]) {
      const r = rig()
      r.ask.ask(bia, cite(q1))
      r.type('b1', 'meio escrito')
      away(r)
      assert.equal(r.feet.size, 0)
      r.ask.ask(bia, cite(q2))
      assert.equal(r.field('b1').value, 'meio escrito')
      assert.equal(r.el('b1', '.is-cit-q').textContent, 'Qual porta?')
    }
  })

  test('a box taken with nothing written leaves nothing kept', () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    r.el('b1', '.is-ask-x').fire('click')
    assert.equal(r.ask.size, 0)
  })

  test('a second "Discutir" with the box up replaces the citation and keeps the text', () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    r.type('b1', 'sobre isso')
    r.ask.ask(bia, cite(q2))
    assert.equal(r.field('b1').value, 'sobre isso')
    assert.equal(r.el('b1', '.is-cit-q').textContent, 'Qual porta?')
  })

  test('each agent has its own text', () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    r.ask.ask(ana, cite(q2))
    r.type('b1', 'da bia')
    r.type('a1', 'da ana')
    r.hide('b1'); r.show('b1')
    assert.deepEqual([r.field('b1').value, r.field('a1').value], ['da bia', 'da ana'])
  })

  test('Enter sends once, also pressed twice and with the button; the field waits', async () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    r.type('b1', '  vai  ')
    assert.equal(r.key('b1', 'Enter').defaultPrevented, true)
    r.key('b1', 'Enter')
    r.el('b1', '.is-ask-go').fire('click')
    assert.deepEqual(r.sent.map((s) => [s.issue, s.agent, s.item, s.text]), [[ISSUE_ID, 'b1', q1, 'vai']])
    assert.deepEqual([r.field('b1').readOnly, r.el('b1', '.is-ask-go').disabled], [true, true])
  })

  test('Shift+Enter and the Enter of an IME composition send nothing, and neither does its Escape take the box', () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    assert.equal(r.key('b1', 'Enter', { shiftKey: true }).defaultPrevented, false)
    r.key('b1', 'Enter', { isComposing: true })
    r.key('b1', 'Enter', { keyCode: 229 })
    r.key('b1', 'Escape', { isComposing: true })
    assert.equal(r.sent.length, 0)
    assert.equal(r.feet.size, 1)
  })

  test('an empty field sends the citation alone', () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    r.el('b1', '.is-ask-go').fire('click')
    assert.deepEqual(r.sent.map((s) => s.text), [''])
  })

  test('sent: the box goes, the text goes, and the toast is one of the three', async () => {
    for (const [told, words] of [[{}, 'b1 recebeu'], [{ state: 'queued' }, 'b1 recebe assim que puder ouvir'], [{ state: 'typed', unsent: true }, 'Ficou escrito na caixa de b1, sem enviar: aperte Enter lá']] as const) {
      const r = rig()
      r.ask.ask(bia, cite(q1))
      r.type('b1', 'vai')
      r.key('b1', 'Enter')
      r.sent[0]!.ok(told as Partial<Told>)
      await tick()
      assert.deepEqual(r.said, [words])
      assert.equal(r.feet.size, 0)
      assert.equal(r.ask.size, 0)
    }
  })

  test('failed: the box and the text stay, the refusal is said in it, and the next send clears it', async () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    r.type('b1', 'vai')
    r.key('b1', 'Enter')
    r.sent[0]!.fail('sem conexão')
    await tick()
    assert.equal(r.field('b1').value, 'vai')
    assert.deepEqual([r.field('b1').readOnly, r.el('b1', '.is-ask-ne').textContent, r.el('b1', '.is-ask-ne').hidden], [false, 'sem conexão', false])
    assert.deepEqual(r.said, [])
    r.key('b1', 'Enter')
    assert.equal(r.sent.length, 2)
    assert.equal(r.el('b1', '.is-ask-ne').hidden, true)
  })

  test('taken away while sending: a failure is a notice and the text stays; a success drops it', async () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    r.type('b1', 'vai')
    r.key('b1', 'Enter')
    r.el('b1', '.is-ask-x').fire('click')
    r.sent[0]!.fail('sem conexão')
    await tick()
    assert.deepEqual(r.said, ['sem conexão'])
    r.ask.ask(bia, cite(q1))
    assert.equal(r.field('b1').value, 'vai')
    r.key('b1', 'Enter')
    r.el('b1', '.is-ask-x').fire('click')
    r.sent[1]!.ok()
    await tick()
    assert.equal(r.ask.size, 0)
    assert.equal(r.feet.size, 0)
  })

  test('another citation while one is on its way: its box stays, empty, and can send', async () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    r.type('b1', 'vai')
    r.key('b1', 'Enter')
    r.ask.ask(bia, cite(q2))
    assert.equal(r.field('b1').readOnly, true)
    r.sent[0]!.ok()
    await tick()
    assert.deepEqual([r.field('b1').value, r.field('b1').readOnly, r.el('b1', '.is-cit-q').textContent], ['', false, 'Qual porta?'])
  })

  test('the agent gone drops its text and its box; disposing takes every box, and a late answer says nothing', async () => {
    const r = rig()
    r.ask.ask(bia, cite(q1))
    r.type('b1', 'vai')
    r.ask.forget('b1')
    assert.deepEqual([r.feet.size, r.ask.size], [0, 0])
    r.ask.ask(bia, cite(q1))
    assert.equal(r.field('b1').value, '')
    r.ask.ask(ana, cite(q1))
    r.key('b1', 'Enter')
    r.ask.dispose()
    assert.deepEqual([r.feet.size, r.ask.size], [0, 0])
    r.sent[0]!.ok()
    await tick()
    assert.deepEqual(r.said, [])
    assert.equal(r.ask.ask(bia, cite(q1)), false)
  })
})

/** The agent's row under "Discutir com outro canal ou agente" of the menu just opened. */
function toBia(r: ActsRig): void {
  const row = r.menuRow('issues.discuss-other').children!.find((x) => x !== 'sep' && 'id' in x && x.id === 'issues.discuss-agent:b1')
  assert.ok(row && row !== 'sep' && 'run' in row, 'the row of bia')
  row.run()
}

describe('"Discutir" with an agent in the issue\'s tab', () => {
  async function tell(askAgent: ((...a: unknown[]) => boolean) | undefined) {
    const s = new Scene('a')
    s.act((d, st) => askQuestion(d, { question: 'Qual planta?' }, st))
    const r = await setupActs(s, { host: askAgent ? { askAgent } : {} })
    r.agents.push({ id: 'b1', name: 'bia', kind: 'codex' })
    const id = s.items.questions[0]!.id
    r.row(id).fire('contextmenu', { clientX: 1, clientY: 1 })
    return { r, id }
  }

  test('the box placed is the end of it: no pick box, nothing asked of the daemon', async () => {
    const seen: unknown[][] = []
    const { r, id } = await tell((...a) => { seen.push(a); return true })
    toBia(r)
    await tick()
    assert.equal(seen.length, 1)
    const [issue, agent, item, card] = seen[0] as [string, { id: string; name: string }, string, { text: string; part: string }]
    assert.deepEqual([issue, agent.id, agent.name, item, card.text], [ISSUE_ID, 'b1', 'bia', id, 'Qual planta?'])
    assert.equal(r.picks.length, 0)
    assert.equal(r.daemon.calls.length, 0)
    r.pane.dispose()
  })

  test('where it cannot be, or with no such port, the pick box is as it was', async () => {
    for (const port of [() => false, undefined]) {
      const { r, id } = await tell(port)
      r.picked.push({ value: 'fecha assim' })
      r.daemon.handler = () => ({ agent: 'b1', name: 'bia', state: 'inside' })
      toBia(r)
      await tick(); await tick()
      assert.equal(r.picks.length, 1)
      assert.deepEqual(r.daemon.named('discuss').map((c) => c.args), [{ issue: ISSUE_ID, agent: 'b1', item: id, text: 'fecha assim' }])
      assert.equal(r.said.at(-1), 'bia recebeu')
      r.pane.dispose()
    }
  })

  test('the box outlives the issue\'s tab that asked for it: it still sends', async () => {
    const box = rig()
    const s = new Scene('a')
    s.act((d, st) => askQuestion(d, { question: 'Qual planta?' }, st))
    const r = await setupActs(s, { host: { askAgent: (issue, agent, item, card) => box.ask.ask(agent, { issue, item, card }) } })
    r.agents.push({ id: 'b1', name: 'bia', kind: 'codex' })
    r.row(s.items.questions[0]!.id).fire('contextmenu', { clientX: 1, clientY: 1 })
    toBia(r)
    await tick()
    r.pane.dispose()
    box.type('b1', 'ainda vai')
    box.key('b1', 'Enter')
    assert.equal(box.sent[0]!.text, 'ainda vai')
    box.sent[0]!.ok({ name: 'bia' })
    await tick()
    assert.deepEqual(box.said, ['bia recebeu'])
  })
})
