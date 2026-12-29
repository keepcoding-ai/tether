// The Direto as a conversation of two (extensions/for-agents/renderer/direct-source.ts), over a fake `request`: the events
// become lines by their `pos`, an older page starts at the offset of the first line held, a refusal of the send rejects with
// its words, the card is answered and read again, and the conversation opens and closes once. No DOM, no tetherd.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { POS_PER_LINE as DAEMON_POS } from '../../src/agents/direct-log-parse.ts'
import { directSource, pairLineOf, POS_PER_LINE, sendRefusal } from '../../extensions/for-agents/renderer/direct-source.ts'
import { DIRECT_TEXT as T } from '../../extensions/for-agents/renderer/texts.ts'
import { PLAN_TITLE } from '../../extensions/conductor-claude/said.ts'
import { toolUse } from '../../src/agents/direct-log-claude.ts'

function fake(answers: Record<string, (args: Record<string, unknown>) => unknown>) {
  const asked: Array<[string, Record<string, unknown>]> = []
  return {
    asked,
    request: async <R>(name: string, args: Record<string, unknown>): Promise<R> => { asked.push([name, args]); return (answers[name]?.(args) ?? {}) as R },
  }
}

describe('for-agents: the Direto as a conversation of two', () => {
  test('the Direto speaks its own words in the channel\'s view: loading, start, nothing yet, the failure, the full time', () => {
    const w = directSource('s1', { request: fake({}).request, name: () => 'ana' }).words!
    assert.deepEqual([w.loading, w.start, w.empty, w.failed!('sem conexão')], ['Carregando a conversa…', 'Início da conversa', 'Nada ainda nesta conversa.', 'Não foi possível abrir o Direto: sem conexão'])
    const at = '2026-12-15T10:30:00.000Z'
    assert.equal(w.when!(at), new Date(at).toLocaleString('pt-BR'))
    assert.match(w.when!(at), /2026/, 'the date too, not only the hour')
  })

  test('the pos per line is the daemon\'s', () => { assert.equal(POS_PER_LINE, DAEMON_POS) })

  test('an event is a line by its pos; without one, or of an unknown kind, it is none', () => {
    assert.deepEqual(pairLineOf({ id: 'a', kind: 'me', text: 'oi', pos: 2048, at: 'x' }), { pos: 2048, id: 'a', text: 'oi', at: 'x', who: 'me' })
    assert.deepEqual(pairLineOf({ id: 'b', kind: 'ask', text: 'pode?', pos: 3 }), { pos: 3, id: 'b', text: 'pode?', who: 'them', ask: true })
    assert.equal(pairLineOf({ id: 'c', kind: 'activity', text: 'Leu', detail: 'Read a.ts', pos: 4 })?.who, 'activity')
    assert.equal(pairLineOf({ id: 'd', kind: 'agent', text: 'x' }), undefined, 'no pos')
    assert.equal(pairLineOf({ id: 'e', kind: 'weird', text: 'x', pos: 1 }), undefined)
  })

  test('newest and older pages: the cursor of an older one is the offset of the first line held', async () => {
    const f = fake({ 'direct.read': a => (a.cursor === undefined ? { events: [{ id: 'a', kind: 'agent', text: 'oi', pos: 5 * POS_PER_LINE + 1 }], cursor: '5', epoch: 'e' } : { events: [], cursor: null }) })
    const s = directSource('s1', { request: f.request, name: () => 'ana' })
    assert.equal(s.id, 'direct:s1')
    const p = await s.newest(100)
    assert.deepEqual([p.lines.map(l => l.pos), p.more, p.epoch], [[5 * POS_PER_LINE + 1], true, 'e'])
    const older = await s.before(5 * POS_PER_LINE + 1, 100)
    assert.equal(older.more, false)
    assert.deepEqual(f.asked.at(-1), ['direct.read', { slot: 's1', limit: 100, cursor: '5' }])
  })

  test('a refusal of the send rejects with its words; the note says which', async () => {
    const f = fake({ 'direct.send': a => (a.text === 'ok' ? { ok: true } : { ok: false, reason: 'busy' }) })
    const s = directSource('s1', { request: f.request, name: () => 'ana' })
    await s.say('ok')
    await assert.rejects(s.say('de novo'), (e: Error) => e.message === T.note.busy)
    assert.equal(s.probe().note, 'busy')
    assert.equal(sendRefusal('weird').words, T.note.failed('weird'))
    assert.equal(sendRefusal('command-at-pc').words, 'Comando só se manda pelo computador.')
    assert.equal(sendRefusal('waits-at-pc').words, 'Este agente espera uma resposta na tela dele. Responda no computador.')
    assert.match(sendRefusal('left-at-pc').words, /O texto ficou lá, sem ser enviado\./)
  })

  test('the files of the box go with the text to direct.send; a file refused says its name', async () => {
    const f = fake({ 'direct.send': a => (Array.isArray(a.files) && a.files.length > 1 ? { ok: false, reason: 'secret-file', file: '.env' } : { ok: true }) })
    const s = directSource('s1', { request: f.request, name: () => 'ana' })
    await s.say('olha [imagem 1]', [{ path: 'C:/t/.staging/x.png', name: 'Captura de tela.png' }])
    assert.deepEqual(f.asked.at(-1), ['direct.send', { slot: 's1', text: 'olha [imagem 1]', files: [{ path: 'C:/t/.staging/x.png', name: 'Captura de tela.png' }] }])
    await s.say('só texto')
    assert.deepEqual(f.asked.at(-1), ['direct.send', { slot: 's1', text: 'só texto' }], 'no files, no key')
    await assert.rejects(s.say('dois', [{ path: 'C:/a/x.txt' }, { path: 'C:/a/.env' }]), (e: Error) => /^\.env não entrou\./.test(e.message))
  })

  test('the card: told by the feed, answered, read again; open and close once', async () => {
    let card: unknown = { state: 'question', id: 'q-1', card: { title: 'Qual cor?', options: [{ id: '1', label: 'Verde' }] } }
    const f = fake({ 'direct.open': () => ({}), 'direct.card': () => card, 'direct.answer': () => { card = { state: 'idle' }; return { ok: true } } })
    const s = directSource('s1', { request: f.request, name: () => 'ana', back: { label: T.toTerminal, run() {} } })
    let told = 0
    s.card!.onDidChange(() => told++)
    await s.open()
    await new Promise(r => setImmediate(r))
    assert.equal(s.card!.now()?.title, 'Qual cor?')
    assert.equal(await s.card!.answer('1', s.card!.now()!.id), undefined)
    assert.deepEqual(f.asked.find(([n]) => n === 'direct.answer'), ['direct.answer', { slot: 's1', choice: '1', id: 'q-1' }])
    assert.equal(s.card!.now(), undefined, 'answered: read again, none')
    assert.ok(told >= 2)
    s.close()
    s.close()
    assert.equal(f.asked.filter(([n]) => n === 'direct.close').length, 1)
    s.feed([{ id: 'z', kind: 'agent', text: 'tarde', pos: 9 }])
    assert.equal(s.back?.label, T.toTerminal)
  })

  test('the question: in the person\'s words when the conductor has them, a screen with its rows, a screen nobody knows; keys only where they go', async () => {
    const s = directSource('s1', { request: fake({}).request, name: () => 'ana', keys: true })
    s.cardEvent({ state: 'dialog', id: 'q-1', card: { title: 'Switch model?', text: 'x', options: [{ id: '1', label: 'Yes' }], said: { title: 'Trocar o modelo?', options: [{ id: '1', label: 'Sim' }] } } })
    assert.deepEqual(s.card!.now(), { id: 'q-1', kind: T.card.dialog, title: 'Trocar o modelo?', options: [{ id: '1', label: 'Sim' }] })
    s.cardEvent({ state: 'dialog', id: 'q-2', card: { title: 'Resume', text: '', options: [], view: { rows: ['❯ a', 7], keys: [{ key: 'enter', does: 'open' }, {}] } } })
    assert.deepEqual(s.card!.now()?.view, { rows: ['❯ a'], keys: [{ key: 'enter', does: 'open' }] })
    s.cardEvent({ state: 'unknown', id: 'q-3', view: { rows: ['?'], keys: [] } })
    assert.deepEqual(s.card!.now(), { id: 'q-3', kind: T.card.screen, title: T.card.screenTitle, options: [], view: { rows: ['?'], keys: [] }, net: true })
    s.cardEvent({ state: 'unknown' })
    assert.equal(s.card!.now(), undefined)
    assert.ok(s.card!.keys)
    assert.equal(directSource('s1', { request: fake({}).request, name: () => 'ana' }).card!.keys, undefined, 'from afar the screen is only told')
  })

  test('before there is a conversation the question is read too, and a reset reads it again', async () => {
    const f = fake({ 'direct.open': () => ({ degraded: true }), 'direct.card': () => ({ state: 'dialog', id: 'q-1', card: { title: 'Select login method', text: '', options: [{ id: '1', label: 'A' }] } }) })
    const s = directSource('s1', { request: f.request, name: () => 'ana' })
    assert.deepEqual(await s.open(), { degraded: true })
    await new Promise(r => setImmediate(r))
    assert.equal(s.card!.now()?.title, 'Select login method')
    s.reset(false)
    await new Promise(r => setImmediate(r))
    assert.equal(s.card!.now()?.title, 'Select login method', 'still on the screen: still asked')
  })

  test('a refused answer or key says why, and the question there now is read', async () => {
    let reason = 'changed'
    const f = fake({ 'direct.card': () => ({ state: 'question', id: 'q-2', card: { title: 'Outra?', text: '', options: [{ id: '1', label: 'A' }] } }), 'direct.answer': () => ({ ok: false, reason }), 'direct.keys': () => ({ ok: false, reason }) })
    const s = directSource('s1', { request: f.request, name: () => 'ana', keys: true })
    assert.equal(await s.card!.answer('1', 'q-1'), 'A tela mudou. Veja a pergunta de novo.')
    assert.equal(s.card!.now()?.id, 'q-2')
    assert.equal(s.probe().note, 'changed')
    for (const [r, words] of [['with-user', T.note['answer-with-user']], ['no-request', T.note['no-request']], ['busy', T.note['answer-busy']], ['at-pc', 'Isso só se libera no computador.'], ['weird', T.note.failed('weird')]] as const) {
      reason = r
      assert.equal(await s.card!.keys!({ key: 'enter' }, 'q-2'), words)
    }
    assert.deepEqual(f.asked.find(([n]) => n === 'direct.keys'), ['direct.keys', { slot: 's1', key: 'enter', id: 'q-2' }])
  })
})

describe('for-agents: the agent\'s questions answered all at once', () => {
  const ask = { id: 'a1', questions: [{ question: 'Qual cor?', header: 'Cor', multiSelect: false, options: [{ label: 'Verde', description: 'folha' }] }, { question: 'Qual tamanho?', header: 'T', multiSelect: true, options: [] }] }
  const asking = (form: unknown = ask) => ({ state: 'question', id: 'q-1', card: { title: 'Ask', text: '', options: [], ask: form } })
  const line = { id: 'x', kind: 'ask', text: 'Qual cor?\nQual tamanho?', pos: 30 }
  const old = { ...line, id: 'o', pos: 10 }
  const said = { id: 's', kind: 'agent', text: 'feito', pos: 20 }

  test('`card.ask` is read whole or not at all; only where it can be replied', () => {
    const s = directSource('s1', { request: fake({}).request, name: () => 'ana', replies: true })
    s.cardEvent(asking())
    assert.deepEqual(s.card!.now()?.ask, ask)
    for (const bad of [{ id: 'a1', questions: [] }, { id: '', questions: ask.questions }, { id: 'a1', questions: [{ question: 'q', options: [{ label: 1 }] }] }]) {
      s.cardEvent(asking(bad))
      assert.equal(s.card!.now()?.ask, undefined)
    }
    const afar = directSource('s1', { request: fake({}).request, name: () => 'ana' })
    afar.cardEvent(asking())
    assert.equal(afar.card!.now()?.ask, undefined)
    assert.equal(afar.card!.reply, undefined)
  })

  test('the reply goes to direct.reply; a refusal says where to answer', async () => {
    let answer: unknown = { ok: true }
    const f = fake({ 'direct.reply': () => answer, 'direct.card': () => asking() })
    const s = directSource('s1', { request: f.request, name: () => 'ana', replies: true })
    assert.equal(await s.card!.reply!([{ choices: [0] }, { choices: [], text: 'G' }], 'a1'), undefined)
    assert.deepEqual(f.asked[0], ['direct.reply', { slot: 's1', ask: 'a1', answers: [{ choices: [0] }, { choices: [], text: 'G' }] }])
    for (const [reason, words] of [['unsent', T.note['reply-unsent']], ['bad-request', T.note['reply-bad']], ['changed', T.note.changed]] as const) {
      answer = { ok: false, reason }
      assert.equal(await s.card!.reply!([], 'a1'), words)
    }
  })

  test('never twice: the line of the open questions is covered, on a page and on the feed, and told again when the card goes', async () => {
    const f = fake({ 'direct.read': () => ({ events: [old, said, line], cursor: null }) })
    const s = directSource('s1', { request: f.request, name: () => 'ana', replies: true })
    const told: Array<Array<[number, boolean]>> = []
    s.onLines(ls => told.push(ls.map(l => [l.pos, l.covered === true])))
    s.cardEvent(asking())
    assert.deepEqual((await s.newest(50)).lines.map(l => l.covered === true), [false, false, true], 'only the newest, not the one of before')
    s.cardEvent({ state: 'idle' })
    assert.deepEqual(told, [[[30, false]]])
    s.cardEvent(asking())
    assert.deepEqual(told.at(-1), [[30, true]], 'the card after the line: taken back')
    s.feed([{ id: 'n', kind: 'agent', text: 'ok', pos: 40 }])
    assert.deepEqual(told.at(-1), [[40, false]], 'still covered while its questions are open')
    s.cardEvent(asking({ ...ask, id: 'a2', questions: [ask.questions[0]] }))
    assert.deepEqual(told.at(-1), [[30, false]], 'other questions: it comes back')
    s.feed([{ id: 'm', kind: 'ask', text: 'Qual cor?', pos: 50 }])
    assert.deepEqual(told.at(-1), [[50, true]])
  })

  test('the plan\'s card: its ask only where it can be replied, its text as markdown, and its line covered here and from afar', async () => {
    assert.equal(T.planAsks, PLAN_TITLE)
    assert.equal(toolUse('ExitPlanMode', {}).text, T.planAsks)
    const plan = { id: 'p', kind: 'ask', text: T.planAsks, pos: 60 }
    const ask = { id: 'h1', questions: [], changes: '3' }
    const card = { state: 'dialog', id: 'q-1', card: { title: 'Ready to code?', text: 'tela', options: [], said: { title: T.planAsks, text: '# Plano', options: [{ id: '3', label: 'Dizer o que mudar' }] }, ask } }
    for (const replies of [true, false]) {
      const f = fake({ 'direct.read': () => ({ events: [plan], cursor: null }) })
      const s = directSource('s1', { request: f.request, name: () => 'ana', replies })
      const told: Array<Array<[number, boolean]>> = []
      s.onLines(ls => told.push(ls.map(l => [l.pos, l.covered === true])))
      s.cardEvent(card)
      assert.deepEqual([s.card!.now()!.ask, s.card!.now()!.markdown, s.card!.now()!.text], [replies ? ask : undefined, true, '# Plano'])
      assert.equal((await s.newest(50)).lines[0]!.covered, true)
      s.cardEvent({ state: 'idle' })
      assert.deepEqual(told.at(-1), [[60, false]])
    }
  })

  test('the plan\'s line stays under the questions\' card, and so does every line where there is no reply', async () => {
    const plan = { id: 'p', kind: 'ask', text: 'O plano está pronto: aprova?', pos: 60 }
    for (const replies of [true, false]) {
      const f = fake({ 'direct.read': () => ({ events: replies ? [plan] : [line], cursor: null }) })
      const s = directSource('s1', { request: f.request, name: () => 'ana', replies })
      s.cardEvent(asking())
      assert.equal((await s.newest(50)).lines[0]!.covered, undefined)
    }
  })
})
