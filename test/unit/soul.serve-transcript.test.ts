// The Soul conversation as the chat shows it (extensions/soul/serve/transcript.ts), over frames recorded from a real `soul serve`
// (test/fixtures/soul-serve/recorded/: cut to what the accumulator reads, folders and ids renamed).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { soulCardOf, soulChoice, soulReply, type SoulCard } from '../../extensions/soul/serve/chat-card.ts'
import { DIFF_ROWS_MAX, diffOf, type SoulLine } from '../../extensions/soul/serve/chat-lines.ts'
import { SoulTranscript, type SoulChange } from '../../extensions/soul/serve/transcript.ts'
import { pairLineOf } from '../../extensions/for-agents/renderer/direct-source.ts'

type Row = { prompt?: string; decision?: string; callId?: string; seq?: number; event?: any; history?: { items: any[]; nextCursor: string | null } }
const recorded = (name: string): Row[] => readFileSync(join(import.meta.dirname, '..', 'fixtures', 'soul-serve', 'recorded', `${name}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const historyOf = (rows: Row[]) => rows.find((r) => r.history)!.history!
const AT = '2026-12-22T22:00:00.000Z'
const attach = (status: unknown = { runState: 'idle' }, missed = false) => ({ sessionId: 's', seq: 0, snapshot: { turns: [], status }, missed })

/** A view fed by the accumulator: a line of the same `pos` replaces. */
function chat() {
  const t = new SoulTranscript()
  const lines = new Map<number, SoulLine>()
  const cards: SoulCard[] = []
  let seq = 0
  const put = (c: SoulChange): SoulChange => { for (const l of c.lines) lines.set(l.pos, l); if (c.card) cards.push(c.card); return c }
  return {
    t, cards, put,
    list: () => [...lines.values()].sort((a, b) => a.pos - b.pos),
    page: (raw: unknown) => { const p = t.history(raw); lines.clear(); for (const l of p.events) lines.set(l.pos, l); return p },
    older: (raw: unknown) => { const p = t.older(raw); for (const l of p.events) { assert.ok(!lines.has(l.pos)); lines.set(l.pos, l) } return p },
    row(r: Row) {
      if (r.prompt !== undefined) put(t.said(r.prompt, 'started', AT))
      else if (r.decision === 'deny') t.denied(r.callId!)
      else if (r.event) put(t.event({ sessionId: 's', seq: r.seq!, event: r.event }))
    },
    send: (event: unknown, at?: string) => put(t.event({ sessionId: 's', seq: ++seq, event }, at)),
    message: (message: unknown) => put(t.event({ sessionId: 's', seq: ++seq, event: { type: 'message', turnId: 't', message } })),
  }
}
function fresh() { const c = chat(); c.put(c.t.attached(attach())); c.page({ items: [], nextCursor: null }); return c }
function play(name: string) { const c = fresh(); for (const r of recorded(name)) c.row(r); return c }
const said = (l: SoulLine) => ({ kind: l.kind, text: l.text, ...(l.tool ? { tool: l.tool } : {}), ...(l.turn ? { turn: l.turn } : {}) })
const tool = (c: ReturnType<typeof chat>, name: string, n = 0): SoulLine => c.list().filter((l) => l.tool?.name === name)[n]!
const assistant = (uuid: string, ...content: unknown[]) => ({ type: 'assistant', uuid, parent_tool_use_id: null, message: { content } })
const delta = (index: number, text: string) => ({ type: 'stream_event', uuid: 'd', parent_tool_use_id: null, event: { type: 'content_block_delta', index, delta: { type: 'text_delta', text } } })
const blockStart = (index: number) => ({ type: 'stream_event', uuid: 'b', parent_tool_use_id: null, event: { type: 'content_block_start', index, content_block: { type: 'text', text: '' } } })
const messageStart = { type: 'stream_event', uuid: 'm', parent_tool_use_id: null, event: { type: 'message_start' } }
const attempt = { type: 'turn_attempt', turnId: 't', attempt: 1 }

test('streaming: the text grows in one line, and the whole message closes it', () => {
  const c = fresh()
  const seen: string[] = []
  for (const r of recorded('hands2').slice(0, 14)) { c.row(r); const l = c.list().at(-1); if (l?.kind === 'agent' && l.text !== seen.at(-1)) seen.push(l.text) }
  assert.deepEqual(seen, ['NOT-ATTAC', 'NOT-ATTACHED'])
  assert.equal(c.list().length, 2)
  assert.equal(c.list()[0]!.turn, 'start')
})

test('a turn with tools: calls with their answers, diffs, a refusal and a failure', () => {
  const c = play('hands2')
  const [denied, written] = [tool(c, 'Write'), tool(c, 'Write', 1)]
  assert.equal(denied.text, 'Escreveu deny.txt (recusado por você)')
  assert.deepEqual([denied.tool!.state, denied.tool!.result], ['refused', 'probe: not allowed'])
  assert.deepEqual(written.tool, { name: 'Write', state: 'done', result: 'wrote live.txt', diff: { path: 'live.txt', kind: 'write', rows: [{ op: '+', text: 'alpha' }, { op: '+', text: 'beta' }], added: 2, removed: 0 } })
  assert.deepEqual(tool(c, 'Edit').tool!.diff, { path: 'live.txt', kind: 'edit', rows: [{ op: '-', text: 'beta' }, { op: '+', text: 'gamma' }], added: 1, removed: 1 })
  assert.equal(tool(c, 'Bash').tool!.state, 'failed')
  assert.match(tool(c, 'Bash').detail!, /exit code 1/)
  assert.deepEqual([tool(c, 'AskUserQuestion').kind, tool(c, 'AskUserQuestion').tool!.result], ['ask', 'Which colour do you choose?: blue'])
  assert.equal(c.list().at(-1)!.turn, 'end')
  assert.equal(c.t.busy, false)
  assert.equal(tool(play('shell'), 'Bash').tool!.result!.startsWith('exit code 0\ntick-1'), true)
})

test('every line is one the Direto\'s view already takes', () => {
  for (const name of ['hands2', 'hands', 'shell', 'run']) for (const l of play(name).list()) assert.equal(pairLineOf(l)?.pos, l.pos)
})

test('the cards: permission, question and plan, once each', () => {
  const cards = play('hands2').cards.filter((c) => 'card' in c)
  assert.deepEqual(cards.map((c) => [c.state, (c as any).card.title]), [['permission', 'Escrever deny.txt?'], ['permission', 'Escrever live.txt?'], ['permission', 'Editar live.txt?'], ['permission', 'Rodar este comando?'], ['question', 'Which colour do you choose?']])
  const write = cards[0]!
  assert.deepEqual(soulChoice(write, 'yes'), { decision: { behavior: 'allow' } })
  assert.deepEqual(soulChoice(write, 'session'), { decision: { behavior: 'allow' }, mode: 'acceptEdits' })
  assert.deepEqual(soulChoice(write, 'no'), { decision: { behavior: 'deny' } })
  assert.equal(soulChoice(cards[3]!, 'session'), undefined)
  const asked = cards[4]!
  assert.deepEqual(soulReply(asked, [{ choices: [1] }]), { answers: { 'Which colour do you choose?': 'blue' } })
  assert.deepEqual(soulReply(asked, [{ choices: [], text: 'green' }]), { answers: { 'Which colour do you choose?': 'green' } })
  for (const bad of [[], [{ choices: [] }], [{ choices: [7] }], [{ choices: [0, 1] }]]) assert.equal(soulReply(asked, bad), undefined)

  const c = play('hands')
  const plan = c.cards.find((x) => 'card' in x && x.card.ask?.changes !== undefined) as Extract<SoulCard, { card: unknown }>
  assert.match(plan.card.text, /^# Plan: Create note\.txt/)
  assert.equal(plan.card.title, tool(c, 'ExitPlanMode').text, 'the chat finds the line the card repeats by its words')
  assert.deepEqual(soulChoice(plan, 'yes'), { decision: { behavior: 'allow' }, mode: 'default' })
  assert.deepEqual(soulReply(plan, [{ choices: [], text: ' menos passos ' }]), { decision: { behavior: 'deny', message: 'menos passos' } })
  assert.equal(tool(c, 'Write', 1).text, 'Escreveu o plano')
})

test('a question of several choices, or several questions, goes only by the form', () => {
  const card = soulCardOf({ runState: 'waiting-for-user', pendingQuestion: { callId: 'q', questions: [{ question: 'A?', header: 'a', multiSelect: true, options: [{ label: 'x' }, { label: 'y' }] }, { question: 'B?', header: 'b', options: [{ label: 'z' }] }] } })
  assert.ok('card' in card)
  assert.deepEqual(card.card.options, [])
  assert.deepEqual(soulReply(card, [{ choices: [0, 1], text: 'w' }, { choices: [0] }]), { answers: { 'A?': 'x, y, w', 'B?': 'z' } })
})

test('the end of a turn: interrupted keeps what was written, a failure says why and stops its calls', () => {
  const c = play('hands')
  const [partial, stop] = c.list().slice(-2)
  assert.match(partial!.text, /^\*\*The Keeper of Garrow Point/)
  assert.deepEqual(said(stop!), { kind: 'activity', text: 'Interrompido pela pessoa', turn: 'end' })
  assert.equal(c.list().filter((l) => l.text === 'Interrompido pela pessoa').length, 1)
  assert.equal(tool(c, 'Write').tool!.state, 'stopped')
  const failed = play('run').list().at(-1)!
  assert.match(failed.text, /^Falhou: The subscription account/)
  assert.equal(failed.turn, 'end')

  const bare = fresh()
  bare.send(attempt)
  bare.message({ ...assistant('e', { type: 'text', text: 'API Error' }), error: 'unknown' })
  bare.send({ type: 'turn_end', turnId: 't', outcome: 'interrupted' })
  assert.deepEqual(bare.list().map((l) => l.text), ['Interrompido pela pessoa'], 'a stop is not a failure')
})

test('reopening: the stored conversation reads as the live one', () => {
  for (const name of ['hands2', 'hands', 'shell', 'run']) {
    const rows = recorded(name)
    const stored = chat()
    stored.put(stored.t.attached(attach()))
    assert.equal(stored.t.needsHistory, true)
    stored.page(historyOf(rows))
    // What the store does not have: that a failure was the person's refusal, when she gave words of her own (as here), and the text cut by an interruption.
    const live = play(name).list().filter((l) => !l.text.startsWith('**The Keeper')).map(said)
    const same = (l: ReturnType<typeof said>) => (l.tool?.state === 'refused' ? { ...l, text: l.text.replace('recusado por você', 'falhou'), tool: { ...l.tool, state: 'failed' } } : l)
    assert.deepEqual(stored.list().map(said), live.map(same), name)
  }
})

test('reopening: a call refused without words is told as refused, also when its answer was in the newer page', () => {
  const call = { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'Write', input: { workspace: 'project', path: 'n.txt', content: 'x' } }] }
  const answer = { id: 'u1', role: 'user', content: [{ type: 'tool_result', toolUseId: 'c1', content: 'denied by the user', isError: true }], toolUseResult: 'Error: denied by the user' }
  const refused = [{ text: 'Escreveu n.txt (recusado por você)', state: 'refused' }]
  const told = (c: ReturnType<typeof chat>) => c.list().map((l) => ({ text: l.text, state: l.tool?.state }))
  const whole = chat()
  whole.put(whole.t.attached(attach()))
  whole.page({ items: [call, answer], nextCursor: null })
  assert.deepEqual(told(whole), refused)
  const split = chat()
  split.put(split.t.attached(attach()))
  split.page({ items: [answer], nextCursor: 'c' })
  split.older({ items: [call], nextCursor: null })
  assert.deepEqual(told(split), refused)
})

test('reopening in the middle of a turn: wherever the history was read, nothing is lost or told twice', () => {
  const rows = recorded('hands2').filter((r) => r.prompt === undefined && !r.decision)
  const all = historyOf(rows)
  const events = rows.filter((r) => r.event)
  /** From which event on each stored message exists. */
  const since = all.items.map((m) => events.findIndex((r) => r.event.message?.uuid === m.id))
  const turns = events.flatMap((r, i) => (r.event.type === 'turn_attempt' ? [i] : []))
  all.items.forEach((_, i) => { if (since[i] === -1) since[i] = turns.shift()! })
  const whole = chat(); whole.put(whole.t.attached(attach())); whole.page(all)
  for (let from = 0; from < events.length; from += 3) {
    if (events[from - 1]?.event.type === 'turn_end') continue // the server says `idle` in the same breath: no attach falls between
    for (const wait of [0, 1, 2, 5, 12]) {
      const read = Math.min(events.length, from + wait)
      const status = events.slice(0, from).findLast((r) => r.event.type === 'status_changed')?.event.snapshot
      const c = chat()
      c.put(c.t.attached(attach(status)))
      for (const r of events.slice(from, read)) c.row(r)
      c.page({ items: all.items.filter((_, i) => since[i]! < read), nextCursor: null })
      for (const r of events.slice(read)) c.row(r)
      // The prompt of a turn that began after the reading is the caller's `said`, which is not played here.
      const mine = (l: SoulLine): boolean => l.kind !== 'me'
      assert.deepEqual(c.list().filter(mine).map((l) => [l.kind, l.text, l.tool]), whole.list().filter(mine).map((l) => [l.kind, l.text, l.tool]), `attached at ${from}, read at ${read}`)
      assert.equal(c.list().findLast((l) => l.turn)!.turn, 'end', `attached at ${from}, read at ${read}`)
    }
  }
})

test('older pages go before, and a call finds the answer that was in the newer page', () => {
  const all = historyOf(recorded('hands2')).items
  const whole = chat(); whole.put(whole.t.attached(attach())); whole.page({ items: all, nextCursor: null })
  for (let cut = 1; cut < all.length; cut++) {
    const c = chat()
    c.put(c.t.attached(attach()))
    assert.equal(c.page({ items: all.slice(cut), nextCursor: 'abc' }).cursor, 'abc')
    assert.equal(c.older({ items: all.slice(0, cut), nextCursor: null }).cursor, null)
    assert.deepEqual(c.list().map((l) => [l.id, l.text, l.tool]), whole.list().map((l) => [l.id, l.text, l.tool]), `cut at ${cut}`)
  }
})

test('the person\'s words: once, whether the history or an echo already has them, and joined to a turn in course', () => {
  const c = chat()
  c.put(c.t.attached(attach()))
  c.put(c.t.said('oi', 'started', '2026-12-22T22:00:01.000Z'))
  c.put(c.t.said('mais', 'steered', '2026-12-22T22:00:09.000Z'))
  assert.deepEqual(c.list(), [])
  c.page({ items: [{ id: 'u0', role: 'user', timestamp: '2026-12-22T21:00:00.000Z', content: [{ type: 'text', text: 'mais' }] }, { id: 'u1', role: 'user', timestamp: '2026-12-22T22:00:01.200Z', content: [{ type: 'text', text: 'oi' }] }], nextCursor: null })
  assert.deepEqual(c.list().map((l) => [l.text, l.turn]), [['mais', 'start'], ['oi', 'start'], ['mais', undefined]])
  c.message({ type: 'user', uuid: 'echo', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'text', text: 'mais' }] } })
  assert.equal(c.list().length, 3)
})

test('events missed: the page is asked again under another epoch; an attach that missed nothing asks nothing', () => {
  const c = chat()
  c.put(c.t.attached(attach()))
  const first = c.page({ items: [], nextCursor: null })
  c.put(c.t.attached(attach({ runState: 'running' })))
  assert.deepEqual([c.t.needsHistory, c.t.busy], [false, true])
  c.put(c.t.attached(attach({ runState: 'idle' }, true)))
  assert.equal(c.t.needsHistory, true)
  const again = c.page(undefined)
  assert.equal(again.degraded, true)
  assert.notEqual(again.epoch, first.epoch)
  assert.equal(c.t.needsHistory, false)
})

test('an answer cut and tried again is written over; a subagent\'s words and the engine\'s own are not shown', () => {
  const c = fresh()
  c.send(attempt)
  for (const m of [messageStart, blockStart(0), delta(0, 'Era uma'), messageStart, blockStart(0), delta(0, 'Era')]) c.message(m)
  c.message({ ...assistant('x', { type: 'text', text: 'sou outro' }), parent_tool_use_id: 'toolu_1' })
  c.message({ type: 'user', uuid: 'r', parent_tool_use_id: null, engine_origin: 'system_reminder', message: { content: 'lembrete' } })
  c.message(assistant('a', { type: 'text', text: 'Era outra vez.' }))
  assert.deepEqual(c.list().map((l) => l.text), ['Era outra vez.'])
  c.send({ type: 'notice', level: 'warn', text: 'aviso' }, AT)
  assert.deepEqual([c.list()[1]!.text, c.list()[1]!.at], ['aviso', AT])
})

test('the diff of an edit keeps the context, says when it is everywhere and has a ceiling', () => {
  const d = diffOf('Edit', { path: 'a', old_string: 'um\ndois\ntrês\n', new_string: 'um\r\n2\r\ntrês\r\n', replace_all: true })!
  assert.deepEqual(d.rows.map((r) => r.op + r.text), [' um', '-dois', '+2', ' três'])
  assert.equal(d.everywhere, true)
  const big = diffOf('Write', { path: 'a', content: 'x\n'.repeat(DIFF_ROWS_MAX + 5) })!
  assert.deepEqual([big.rows.length, big.added, big.cut], [DIFF_ROWS_MAX, DIFF_ROWS_MAX + 5, true])
  assert.equal(diffOf('Bash', { command: 'ls' }), undefined)
})
