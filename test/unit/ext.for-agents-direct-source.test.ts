// The Direto as a conversation of two (extensions/for-agents/renderer/direct-source.ts), over a fake `request`: the events
// become lines by their `pos`, an older page starts at the offset of the first line held, a refusal of the send rejects with
// its words, the card is answered and read again, and the conversation opens and closes once. No DOM, no tetherd.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { POS_PER_LINE as DAEMON_POS } from '../../src/agents/direct-log-parse.ts'
import { directSource, pairLineOf, POS_PER_LINE, sendRefusal } from '../../extensions/for-agents/renderer/direct-source.ts'
import { DIRECT_TEXT as T } from '../../extensions/for-agents/renderer/texts.ts'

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
    let card: unknown = { state: 'question', card: { title: 'Qual cor?', options: [{ id: '1', label: 'Verde' }] } }
    const f = fake({ 'direct.open': () => ({}), 'direct.card': () => card, 'direct.answer': () => { card = { state: 'idle' }; return { ok: true } } })
    const s = directSource('s1', { request: f.request, name: () => 'ana', back: { label: T.toTerminal, run() {} } })
    let told = 0
    s.card!.onDidChange(() => told++)
    await s.open()
    await new Promise(r => setImmediate(r))
    assert.equal(s.card!.now()?.title, 'Qual cor?')
    assert.equal(await s.card!.answer('1'), undefined)
    assert.equal(s.card!.now(), undefined, 'answered: read again, none')
    assert.ok(told >= 2)
    s.close()
    s.close()
    assert.equal(f.asked.filter(([n]) => n === 'direct.close').length, 1)
    s.feed([{ id: 'z', kind: 'agent', text: 'tarde', pos: 9 }])
    assert.equal(s.back?.label, T.toTerminal)
  })
})
