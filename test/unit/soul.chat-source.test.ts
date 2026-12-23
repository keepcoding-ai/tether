// The Soul chat as the channel's view reads it (extensions/soul/renderer/chat-source.ts), over a stand-in for tetherd: the lines and
// their blocks, the older pages, the card with the change it asks for, the refusals in words, and what is kept to reopen.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PairLine } from '../../extensions/channels/renderer/pair.ts'
import { EFFORT_OPTIONS, type SoulCard, type SoulChatView, type SoulLine, type SoulPage } from '../../extensions/soul/chat-protocol.ts'
import { chatParamsOf, controlResultOf, folderName, pairCardOf, pairLineOf, soulChatSource, workWords, type ChatParams } from '../../extensions/soul/renderer/chat-source.ts'
import { CHAT_TEXT as T } from '../../extensions/soul/renderer/texts.ts'

const line = (pos: number, more: Partial<SoulLine> = {}): SoulLine => ({ pos, id: `l${pos}`, kind: 'agent', text: `fala ${pos}`, ...more })
const DIFF = { path: 'a.ts', kind: 'edit' as const, rows: [{ op: '+' as const, text: 'x' }], added: 1, removed: 0 }
const PERMISSION: SoulCard = { state: 'permission', id: 'c1', card: { title: 'Editar a.ts?', text: '', options: [{ id: 'yes', label: 'Sim' }, { id: 'no', label: 'Não' }] } }
const viewOf = (o: Partial<SoulChatView> = {}): SoulChatView => ({ chat: 't', state: 'ready', folder: 'D:\\loja', card: { state: 'idle' }, hands: { state: 'open', name: 'workspace', path: 'D:\\loja', writes: true }, controls: [], ...o })
const unknown = (): Error => Object.assign(new Error('não há o chat t'), { code: 'bad-request' })

function rig(first: ChatParams = { folder: 'D:\\loja' }) {
  const asked: Array<[string, Record<string, unknown>]> = []
  const answers = new Map<string, (args: Record<string, unknown>) => unknown>([['chat.open', () => viewOf()], ['chat.read', () => ({ events: [], cursor: null, degraded: false, epoch: 'e1' })]])
  const source = soulChatSource('t', first, {
    request: async (name, args) => { asked.push([name, args]); const a = answers.get(name); if (!a) throw new Error(`no ${name}`); return a(args) as never },
    onView: () => {},
  })
  const lines: PairLine[][] = []
  const resets: boolean[] = []
  let cards = 0
  source.onLines(l => lines.push(l))
  source.onReset(d => resets.push(d))
  source.card!.onDidChange(() => { cards++ })
  return { source, asked, lines, resets, cards: () => cards, on: (name: string, a: (args: Record<string, unknown>) => unknown) => { answers.set(name, a) }, names: () => asked.map(a => a[0]) }
}

test('a command and a change are blocks, titled by what they do; any other call is a row', () => {
  const shell = (state: 'running' | 'failed' | 'done', text: string) => pairLineOf(line(1, { kind: 'activity', text, tool: { name: 'Shell', state } }))
  assert.equal(shell('running', 'Rodou: npm test').text, 'Rodando: npm test')
  assert.equal(shell('failed', 'Rodou: npm test (tudo) (falhou)').text, 'Rodou: npm test (tudo)', 'only the state goes: the block says it')
  assert.equal(shell('done', 'Rodou: npm test (tudo)').text, 'Rodou: npm test (tudo)')
  assert.deepEqual(pairLineOf(line(1, { kind: 'activity', text: 'Editou a.ts', tool: { name: 'Edit', state: 'done', diff: DIFF } })).tool, { icon: 'pencil-simple', state: 'done', diff: DIFF })
  assert.equal(pairLineOf(line(1, { kind: 'activity', text: 'Leu a.ts (falhou)', tool: { name: 'Read', state: 'failed' } })).text, 'Leu a.ts (falhou)')
  assert.equal(pairLineOf(line(1, { kind: 'activity', text: 'Leu a.ts', tool: { name: 'Read', state: 'done' } })).tool, undefined)
  assert.deepEqual([workWords('Shell'), workWords('Read'), workWords('Write'), workWords('Agent'), workWords(undefined)], ['rodando um comando', 'lendo', 'editando', undefined, undefined])
})

test('the card: a permission takes a refusal in words and shows its change, a plan is markdown, nothing while it is not ready', () => {
  const p = pairCardOf(viewOf({ card: PERMISSION }), line(1, { id: 'c1', tool: { name: 'Edit', state: 'running', diff: DIFF } }))!
  assert.deepEqual([p.kind, p.ask, p.diff], [T.card.permission, { id: 'c1', questions: [], refuse: true }, DIFF])
  const plan = pairCardOf(viewOf({ card: { state: 'permission', id: 'p', card: { title: 'O plano', text: '# x', options: [{ id: 'no', label: 'Mudar' }], ask: { id: 'p', questions: [], changes: 'no' } } } }))!
  assert.deepEqual([plan.kind, plan.markdown, plan.ask?.refuse, plan.ask?.changes], [T.card.plan, true, undefined, 'no'])
  assert.equal(pairCardOf(viewOf({ state: 'recovering', card: PERMISSION })), undefined)
  assert.equal(pairCardOf(viewOf({ card: { state: 'busy' } })), undefined)
})

test('what the card draws is covered in the conversation while it waits, and comes back when it is answered', async () => {
  const k = rig()
  await k.source.open()
  await k.source.newest(50)
  const call = line(5, { id: 'c1', kind: 'activity', text: 'Editou a.ts', tool: { name: 'Edit', state: 'running', diff: DIFF } })
  k.source.linesEvent({ epoch: 'e1', events: [call] })
  k.source.viewEvent(viewOf({ card: PERMISSION }))
  assert.equal(k.lines.at(-1)![0]!.covered, true)
  assert.deepEqual(k.source.card!.now()!.diff, DIFF)
  assert.equal(k.cards(), 1)
  k.source.viewEvent(viewOf({ card: PERMISSION, turn: {} }))
  assert.equal(k.cards(), 1, 'the same card is not said again')
  k.source.viewEvent(viewOf({ card: { state: 'busy' } }))
  assert.equal(k.lines.at(-1)![0]!.covered, undefined)
  assert.equal(k.source.card!.now(), undefined)
})

test('older pages: what is held first, then tetherd by its cursor', async () => {
  const k = rig()
  const pages: Record<string, SoulPage> = { newest: { events: [line(10), line(11), line(12)], cursor: 'A', degraded: false, epoch: 'e1' }, A: { events: [line(8), line(9)], cursor: null, degraded: false, epoch: 'e1' } }
  k.on('chat.read', a => pages[(a.cursor as string | undefined) ?? 'newest'])
  await k.source.open()
  assert.deepEqual((await k.source.newest(50)).more, true)
  const reads = (): number => k.names().filter(n => n === 'chat.read').length
  assert.deepEqual((await k.source.before(12, 50)).lines.map(l => l.pos), [10, 11], 'lines the view let go of are held here')
  assert.equal(reads(), 1)
  const older = await k.source.before(10, 50)
  assert.deepEqual([older.lines.map(l => l.pos), older.more], [[8, 9], false])
  pages.newest = { events: [], cursor: 'A', degraded: false, epoch: 'e1' }
  pages.A = { events: [], cursor: 'A', degraded: true, epoch: 'e1' }
  await k.source.newest(50)
  await assert.rejects(k.source.before(8, 50), { message: T.degraded })
})

test('lines of a conversation not read yet ask for its page once', async () => {
  const k = rig()
  await k.source.open()
  await k.source.newest(50)
  k.source.linesEvent({ epoch: 'e2', events: [line(1)] })
  k.source.linesEvent({ epoch: 'e2', events: [line(2)] })
  assert.deepEqual([k.resets, k.lines], [[false], []])
})

test('sending: refused in words while it opens or failed, and never sent twice when tetherd forgot the chat', async () => {
  const k = rig()
  k.on('chat.open', () => viewOf({ state: 'starting' }))
  await k.source.open()
  await assert.rejects(k.source.say('oi'), { message: T.notReady })
  k.source.viewEvent(viewOf({ state: 'failed', code: 'no-agent', reason: 'não há um agente' }))
  await assert.rejects(k.source.say('oi'), { message: 'não há um agente' })
  k.source.viewEvent(viewOf())
  k.on('chat.send', () => ({ ok: false, reason: 'timeout', message: 'não respondeu' }))
  await assert.rejects(k.source.say('oi'), { message: 'não respondeu' })
  k.on('chat.send', () => { throw unknown() })
  const before = k.names().filter(n => n === 'chat.send').length
  await assert.rejects(k.source.say('oi'), { message: T.wasGone })
  assert.equal(k.names().filter(n => n === 'chat.send').length, before + 1)
  assert.equal(k.names().at(-1), 'chat.open', 'the chat is opened again')
})

test('the session and the settings are kept to reopen; a reconnection opens with them and reads anew', async () => {
  const k = rig({ folder: 'D:\\loja', sessionId: 'old', profileId: 'p1' })
  k.on('chat.open', () => viewOf({ state: 'starting' }))
  await k.source.open()
  assert.equal(k.source.params().sessionId, 'old', 'a view still opening does not forget it')
  k.source.viewEvent(viewOf({ sessionId: 's1', controls: [{ id: 'model', label: 'Modelo', kind: 'choice', options: [], value: 'coding' }] }))
  assert.deepEqual(k.source.params(), { folder: 'D:\\loja', profileId: 'p1', sessionId: 's1', model: 'coding' })
  k.source.reconnect()
  await new Promise(r => setImmediate(r))
  assert.deepEqual(k.asked.at(-1), ['chat.open', { chat: 't', folder: 'D:\\loja', profileId: 'p1', sessionId: 's1', model: 'coding' }])
  assert.deepEqual(k.resets, [false])
})

test('another stored conversation comes with its own settings; a new one closes the chat and opens it with no session', async () => {
  const k = rig({ folder: 'D:\\loja', sessionId: 'old' })
  await k.source.open()
  k.on('chat.resume', () => viewOf({ state: 'starting', sessionId: 's2' }))
  await k.source.resume({ id: 's2', title: 'x', running: false, mode: 'plan' })
  assert.deepEqual(k.asked.at(-1), ['chat.resume', { chat: 't', sessionId: 's2', mode: 'plan' }])
  k.on('chat.close', () => ({ closed: true }))
  await k.source.fresh()
  assert.deepEqual(k.asked.slice(-2), [['chat.close', { chat: 't' }], ['chat.open', { chat: 't', folder: 'D:\\loja' }]])
  assert.deepEqual(k.resets, [false, false])
})

test('answers go by the card id, and a refusal comes back in words', async () => {
  const k = rig()
  await k.source.open()
  k.on('chat.answer', () => ({ ok: true }))
  assert.equal(await k.source.card!.answer('yes', 'c1'), undefined)
  assert.equal(await k.source.card!.talk!('q1'), undefined)
  assert.deepEqual(k.asked.slice(-2).map(a => a[1]), [{ chat: 't', id: 'c1', choice: 'yes' }, { chat: 't', id: 'q1', choice: 'talk' }])
  k.on('chat.answer', () => ({ ok: false, reason: 'no-request', message: 'não espera mais' }))
  assert.equal(await k.source.card!.reply!([{ choices: [], text: 'x' }], 'c1'), 'não espera mais')
})

test('the params of a layout are read with care', () => {
  assert.equal(chatParamsOf({ sessionId: 's' }), undefined)
  assert.deepEqual(chatParamsOf({ folder: 'D:\\a', sessionId: 3, model: 'coding', x: 1 }), { folder: 'D:\\a', model: 'coding' })
  assert.deepEqual([folderName('D:\\work\\loja\\'), folderName('/home/ana/obra'), folderName('D:\\')], ['loja', 'obra', 'D:'])
})

test('the settings: read from the tab, said again when they change, none while it is not up, and what came of a change', async () => {
  const k = rig()
  const effort = (value?: string) => viewOf({ controls: [{ id: 'effort', label: 'Esforço', kind: 'choice', options: EFFORT_OPTIONS, ...(value ? { value } : {}) }] })
  let told = 0
  k.source.controls!.onDidChange!(() => { told++ })
  k.on('chat.open', () => ({ ...effort(), state: 'starting' }))
  await k.source.open()
  assert.deepEqual([await k.source.controls!.read(), told], [[], 0])
  k.source.viewEvent(effort())
  assert.deepEqual([(await k.source.controls!.read())[0]!.value, told], [undefined, 1], 'the effort in use is not known until it is set')
  k.source.viewEvent(effort())
  assert.equal(told, 1)
  k.on('chat.control', () => ({ ok: true }))
  assert.deepEqual(await k.source.controls!.set('effort', 'high'), { state: 'applied' })
  assert.deepEqual(k.asked.at(-1), ['chat.control', { chat: 't', id: 'effort', value: 'high' }])
  k.source.viewEvent(effort('high'))
  assert.equal(k.source.params().effort, 'high')
  assert.deepEqual(controlResultOf({ ok: false, reason: 'not-ready', message: 'm' }), { state: 'unavailable', reason: 'm' })
  assert.deepEqual(controlResultOf({ ok: false, reason: 'timeout', message: 'm' }), { state: 'failed', reason: T.unproven })
  assert.deepEqual(controlResultOf({ ok: false, reason: 'bad-value', message: 'm' }), { state: 'refused', reason: 'm' })
})
