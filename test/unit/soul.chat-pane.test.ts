// The Soul chat tab on the stand-in page (extensions/soul/renderer/chat-pane.ts): when it opens the chat, what stands in the place of
// a conversation with no line, the notice over one that has them, the tasks, the context and the stored conversations.
import assert from 'node:assert/strict'
import { afterEach, before, beforeEach, test } from 'node:test'
import type * as Pane from '../../extensions/soul/renderer/chat-pane.ts'
import type { PairMount } from '../../extensions/channels/renderer/pair-mount.ts'
import type { PairPlace } from '../../extensions/channels/renderer/pair-host.ts'
import { EFFORT_OPTIONS, MODEL_OPTIONS, type SoulChatView } from '../../extensions/soul/chat-protocol.ts'
import { CHAT_TEXT as T } from '../../extensions/soul/renderer/texts.ts'
import { FakeElement, loadView, page } from './support/channel-dom.ts'

const place: PairPlace = {
  files: { inspect: async () => [], pick: async () => [], stageImage: async () => undefined, discard() {}, pathOf: () => '', look: async () => [], view: async () => ({}) as never },
  follow() {}, linkMenu() {}, menu() {}, writeClipboard() {}, keyTable: () => ({ bindingsOf: () => [], hint: () => '' }),
  ask: async () => ({}) as never, run: async () => undefined, peek() {},
}
let M: typeof Pane
let createPairMount: (p: PairPlace) => PairMount
before(async () => {
  M = await loadView<typeof Pane>('extensions/soul/renderer/chat-pane.ts')
  ;({ createPairMount } = await loadView<{ createPairMount: typeof createPairMount }>('extensions/channels/renderer/pair-mount.ts'))
})
const open: Array<{ dispose(): void }> = []
beforeEach(() => { page.body.replaceChildren(); page.activeElement = null })
afterEach(() => { for (const d of open.splice(0)) d.dispose() })
const tick = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise<void>(r => { setImmediate(r) }) }
const viewOf = (o: Partial<SoulChatView> = {}): SoulChatView => ({ chat: 'soul-chat:1', state: 'ready', folder: 'D:\\loja', card: { state: 'idle' }, hands: { state: 'open', name: 'workspace', path: 'D:\\loja', writes: true }, controls: [], ...o })

function rig(o: { visible?: boolean; known?: boolean; params?: Record<string, unknown>; first?: SoulChatView } = {}) {
  const asked: Array<[string, Record<string, unknown>]> = []
  const saved: unknown[] = []
  let shown = (_e: { isVisible: boolean }): void => {}
  let left = 0
  let events: unknown[] = []
  const pairs = createPairMount(place)
  const pane = new M.ChatPane({
    request: async (name, args) => {
      asked.push([name, args])
      if (name === 'chat.open') return (o.first ?? viewOf()) as never
      if (name === 'chat.read') { if (args.limit === 1 && !o.known) throw Object.assign(new Error('x'), { code: 'bad-request' }); return { events, cursor: null, degraded: false, epoch: 'e' } as never }
      if (name === 'chat.conversations') return { items: [{ id: 's1', title: 'Frete grátis', running: false, at: new Date().toISOString() }, { id: 's2', title: 'Login', running: true }], cursor: null } as never
      return viewOf({ state: 'starting' }) as never
    },
    mount: (where, source) => pairs.mount(where, source), left: () => { left++ }, changed: () => {},
  })
  open.push(pane, pairs)
  page.body.append(pane.element as unknown as FakeElement)
  pane.init({
    params: o.params ?? { folder: 'D:\\loja' },
    api: { id: 'soul-chat:1', title: '', isVisible: o.visible !== false, isActive: false, setTitle() {}, updateParameters: (p: unknown) => { saved.push(p) }, onDidActiveChange: () => ({ dispose() {} }), onDidVisibilityChange: (l: typeof shown) => { shown = l; return { dispose() {} } } },
  } as never)
  const root = pane.element as unknown as FakeElement
  return { pane, root, asked, saved, names: () => asked.map(a => a[0]), show: () => shown({ isVisible: true }), left: () => left, one: (s: string) => root.querySelector(s), hold: (e: unknown[]) => { events = e } }
}

test('a tab out of view opens nothing until it is shown, unless tetherd still has its chat', async () => {
  const k = rig({ visible: false })
  await tick()
  assert.deepEqual(k.names(), ['chat.read'])
  assert.deepEqual(k.pane.pending(), [])
  k.show()
  await tick()
  assert.ok(k.names().includes('chat.open'))
  const back = rig({ visible: false, known: true })
  await tick()
  assert.ok(back.names().includes('chat.open'), 'it joins what goes on')
})

test('opening, empty with the folder, failed with its reason and the ways out', async () => {
  const k = rig({ first: viewOf({ state: 'starting' }), params: { folder: 'D:\\loja', sessionId: 's0' } })
  await tick()
  assert.match(k.one('.ch-blank')!.textContent, /^Abrindo…/)
  assert.equal(k.one('.ch-title .ch-sub')!.textContent, 'D:\\loja')
  k.pane.source!.viewEvent(viewOf({ state: 'failed', code: 'in-use', reason: 'a conversa está aberta em outra guia', sessionId: 's0' }))
  assert.match(k.one('.ch-blank')!.textContent, /A conversa está aberta em outra guia\./)
  assert.deepEqual(k.one('.ch-blank')!.querySelectorAll('button').map(b => b.textContent), [T.again, T.fresh])
  k.one('.ch-blank')!.querySelectorAll('button')[0]!.click()
  await tick()
  assert.ok(k.names().includes('chat.resume'))
  k.pane.source!.viewEvent(viewOf())
  assert.match(k.one('.ch-blank')!.textContent, /Nada ainda nesta conversa\.O agente pode ler e escrever em D:\\loja\./)
})

test('with lines on the screen what went wrong is said over the box, and they stay', async () => {
  const k = rig()
  k.hold([{ pos: 1, id: 'a', kind: 'agent', text: 'oi' }])
  await tick()
  assert.equal(k.one('.sc-notice')!.hidden, true)
  k.pane.source!.viewEvent(viewOf({ state: 'recovering' }))
  assert.equal(k.one('.sc-notice')!.textContent, T.recovering)
  k.pane.source!.viewEvent(viewOf({ state: 'failed', reason: 'caiu', sessionId: 's' }))
  assert.match(k.one('.sc-notice')!.textContent, /^Caiu\.Tentar de novoNova conversa$/)
  assert.equal(k.root.querySelectorAll('.ch-msg').length, 1)
  k.pane.source!.viewEvent(viewOf())
  assert.equal(k.one('.sc-notice')!.hidden, true)
})

test('the tasks, the context left, and the params kept in the layout', async () => {
  const k = rig()
  await tick()
  assert.deepEqual([k.one('.sc-tasks')!.hidden, k.one('.sc-free')!.hidden], [true, true])
  const tasks = [{ text: 'Achar', state: 'completed' as const }, { text: 'Trocar', state: 'in_progress' as const }, { text: 'Testar', state: 'pending' as const }]
  k.pane.source!.viewEvent(viewOf({ tasks, turn: {}, context: { percentLeft: 61.6 }, sessionId: 's9' }))
  assert.equal(k.one('.sc-tasks summary')!.textContent, 'Trocar1 de 3')
  assert.equal(k.one('.sc-free')!.textContent, '62% livre')
  assert.deepEqual(k.saved.at(-1), { folder: 'D:\\loja', sessionId: 's9', profileId: undefined, model: undefined, effort: undefined, mode: undefined })
  k.pane.source!.viewEvent(viewOf({ tasks: tasks.map(t => ({ ...t, state: 'completed' as const })), sessionId: 's9' }))
  assert.equal(k.one('.sc-tasks')!.hidden, true, 'all done and no turn')
})

test('the stored conversations: listed, picked, and closed by Esc', async () => {
  const k = rig({ first: viewOf({ sessionId: 's1' }) })
  await tick()
  const btn = k.one('.ch-bar .ch-pair-actions button')!
  btn.click()
  await tick()
  assert.deepEqual(k.root.querySelectorAll('.sc-resume .ch-ctl-row').map(r => r.textContent), ['Frete grátisesta', 'Logintrabalhando'])
  k.one('.sc-resume')!.fire('keydown', { key: 'Escape' })
  assert.equal(k.one('.sc-resume'), null)
  btn.click()
  await tick()
  k.root.querySelectorAll('.sc-resume .ch-ctl-row')[1]!.click()
  await tick()
  assert.deepEqual(k.asked.find(a => a[0] === 'chat.resume')?.[1], { chat: 'soul-chat:1', sessionId: 's2' })
  assert.equal(k.one('.sc-resume'), null)
})

test('taken down, it says so once and closes nothing by itself', async () => {
  const k = rig()
  await tick()
  k.pane.dispose()
  k.pane.dispose()
  assert.equal(k.left(), 1)
  assert.ok(!k.names().includes('chat.close'))
})

test('the day of a conversation', () => {
  const now = new Date(2026, 11, 22, 9)
  assert.deepEqual([new Date(2026, 11, 22, 1), new Date(2026, 11, 21, 23), new Date(2026, 11, 18), new Date(2025, 0, 2)].map(d => M.dayText(d.toISOString(), now)), ['hoje', 'ontem', '18/12', '02/01/2025'])
  assert.equal(M.dayText(undefined), '')
})

test('a tab joined after it failed says so over the lines its page brings', async () => {
  const k = rig({ first: viewOf({ state: 'failed', reason: 'caiu' }) })
  k.hold([{ pos: 1, id: 'a', kind: 'agent', text: 'oi' }])
  await tick()
  assert.match(k.one('.sc-notice')!.textContent, /^Caiu\./)
})

test('the hands: the folder, its state and what was done there, opened by the button and Alt+H and closed by Esc', async () => {
  const k = rig()
  k.hold([
    { pos: 1, id: 'a', kind: 'activity', text: 'Leu a.ts', tool: { name: 'Read', state: 'done' } }, { pos: 2, id: 'b', kind: 'activity', text: 'Chamou um agente: x', tool: { name: 'Agent', state: 'done' } },
    { pos: 3, id: 'c', kind: 'activity', text: 'Rodou: npm test', tool: { name: 'Shell', state: 'running' } },
  ])
  await tick()
  const btn = k.one('.sc-hands-btn')!
  const panel = k.one('.ch-body .sc-hands')!
  assert.deepEqual([btn.textContent, panel.hidden], ['1', true])
  btn.click()
  assert.deepEqual([panel.hidden, btn.getAttribute('aria-pressed'), k.one('.sc-hh p')!.textContent], [false, 'true', '1 hand'])
  assert.equal(k.one('.sc-hrow')!.textContent, `workspace${T.hands.writes}D:\\loja${T.hands.open}`)
  assert.deepEqual(panel.querySelectorAll('li').map(l => l.textContent), ['Rodando: npm testagora', 'Leu a.ts'], 'only what the hands do, the newest first')
  k.pane.source!.linesEvent({ epoch: 'e', events: [{ pos: 3, id: 'c', kind: 'activity', text: 'Rodou: npm test (falhou)', tool: { name: 'Shell', state: 'failed' } }] })
  assert.equal(panel.querySelector('li')!.textContent, 'Rodou: npm testfalhou')
  panel.fire('keydown', { key: 'Escape' })
  assert.deepEqual([panel.hidden, btn.getAttribute('aria-pressed')], [true, 'false'])
  k.root.fire('keydown', { key: 'h', altKey: true })
  assert.equal(panel.hidden, false)
})

test('the agent without the folder: the button says so, and lending it again waits for the turn', async () => {
  const k = rig()
  await tick()
  k.one('.sc-hands-btn')!.click()
  const without = { state: 'missing' as const, name: 'workspace', path: 'D:\\loja', writes: true }
  k.pane.source!.viewEvent(viewOf({ hands: without, turn: {} }))
  assert.deepEqual([k.one('.sc-hands-btn')!.textContent, k.one('.sc-hands-btn')!.getAttribute('aria-label'), k.one('.sc-hu')!.textContent], ['', T.hands.button(true), T.hands.missing])
  assert.equal(k.one('.sc-hrow button')!.disabled, true)
  k.pane.source!.viewEvent(viewOf({ hands: without }))
  k.one('.sc-hrow button')!.click()
  await tick()
  assert.deepEqual(k.asked.find(a => a[0] === 'chat.resume')?.[1], { chat: 'soul-chat:1' })
  k.pane.source!.viewEvent(viewOf({ state: 'failed', hands: { ...without, state: 'away' } }))
  assert.equal(k.one('.sc-hu')!.textContent, T.hands.gone)
})

test('over the conversation (a narrow pane), the hands give way to what waits for the person', async () => {
  const k = rig()
  await tick()
  k.one('.sc-hands-btn')!.click()
  const card = (id: string) => viewOf({ card: { state: 'permission', id, card: { title: 'Rodar?', text: '', options: [] } } })
  k.pane.source!.viewEvent(card('c1'))
  assert.equal(k.one('.sc-hands')!.hidden, false, 'beside it, they stay')
  k.one('.ch-pane')!.classList.add('narrow')
  k.pane.source!.viewEvent(card('c2'))
  assert.equal(k.one('.sc-hands')!.hidden, true)
})

test('the settings chosen in the pill go to the soul and stay with the tab', async () => {
  const controls = (effort?: string): SoulChatView['controls'] => [{ id: 'model', label: 'Modelo', kind: 'choice', options: MODEL_OPTIONS, value: 'coding' }, { id: 'effort', label: 'Esforço', kind: 'choice', options: EFFORT_OPTIONS, ...(effort ? { value: effort } : {}) }]
  const k = rig({ first: viewOf({ controls: controls() }) })
  await tick()
  assert.equal(k.one('.ch-ctl-pill')!.textContent, 'Código·Esforço —▾')
  k.pane.source!.viewEvent(viewOf({ controls: controls('high') }))
  await tick()
  assert.equal(k.one('.ch-ctl-pill')!.textContent, 'Código·alto▾')
  assert.equal((k.saved.at(-1) as { effort?: string }).effort, 'high')
})
