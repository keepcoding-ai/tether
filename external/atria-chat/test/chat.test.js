import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createChat } from '../lib/chat.js'
import { until } from './until.js'

const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`

/** A chat against a fake sould; `answer` plays each turn. */
async function setup(t, answer) {
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req.setEncoding('utf8')) body += chunk
    requests.push({ method: req.method, path: req.url, ...JSON.parse(body) })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    await answer(res, requests.length)
  })
  await new Promise(done => server.listen(0, 'localhost', done))
  const url = `http://localhost:${server.address().port}`
  const stateFile = join(mkdtempSync(join(tmpdir(), 'atria-chat-')), 'chat.atria.json')
  const events = []
  let session
  const chat = createChat({
    setting: key => ({ url: `${url}/`, stateFile, speaker: 'Guga' })[key],
    lastSession: { get: () => session, set: value => { session = value } },
    emit: item => events.push(item),
  })
  t.after(() => { chat.dispose(); server.closeAllConnections(); server.close() })
  const settled = count => until(() => chat.list().filter(item => item.from === 'atria' && ['done', 'error'].includes(item.state)).length === count)
  return { chat, requests, events, url, stateFile, settled, session: () => session }
}

test('an answer cut inside a character arrives whole, and the session is kept', async t => {
  const s = await setup(t, async res => {
    const bytes = Buffer.from(event('delta', { text: 'coração\x1b' }) + event('delta', { text: ' 💙' }) + event('done', { sessionId: 's1' }))
    for (const at of [bytes.indexOf(Buffer.from('ç')) + 1, bytes.indexOf(Buffer.from('💙')) + 2]) {
      res.write(bytes.subarray(res.sent ?? 0, at))
      res.sent = at
      await sleep(20)
    }
    res.end(bytes.subarray(res.sent))
  })
  s.chat.send('oi')
  assert.deepEqual(s.chat.list().map(item => [item.from, item.state]), [['person', 'done'], ['atria', 'waiting']])
  await s.settled(1)
  assert.equal(s.chat.list()[1].text, 'coração 💙')
  assert.deepEqual(s.events.at(-1), s.chat.list()[1])
  assert.deepEqual(s.session(), { url: s.url, sessionId: 's1' })
  assert.deepEqual(s.requests, [{ method: 'POST', path: '/beings/atria/say', text: '[soul-d chat] speaker: Guga | pane: -\n\noi' }])
})

test('the state file gives the session when its url is ours; else the last one seen', async t => {
  const s = await setup(t, res => { res.end(event('done', { sessionId: 'seen' })) })
  writeFileSync(s.stateFile, JSON.stringify({ url: s.url, sessionId: 'from-file' }))
  s.chat.send('um')
  await s.settled(1)
  writeFileSync(s.stateFile, JSON.stringify({ url: 'http://localhost:1', sessionId: 'other' }))
  s.chat.send('dois')
  await s.settled(2)
  assert.deepEqual(s.requests.map(request => request.sessionId), ['from-file', 'seen'])
  assert.deepEqual(s.chat.list().map(item => item.state), ['done', 'done', 'done', 'done']) // no text at all is still done
})

test('an error stays in its item and the next message goes on, in order', async t => {
  const s = await setup(t, async (res, turn) => {
    if (turn === 1) { await sleep(30); res.end(event('delta', { text: 'meio' }) + event('error', { message: 'quebrou' })) }
    else if (turn === 2) res.end(event('delta', { text: 'sem fim' }))
    else res.end(event('delta', { text: 'ok' }) + event('done', {}))
  })
  for (const text of ['um', 'dois', 'três']) s.chat.send(text)
  await s.settled(3)
  const answers = s.chat.list().filter(item => item.from === 'atria')
  assert.deepEqual(answers.map(item => [item.state, item.text]), [['error', 'meio'], ['error', 'sem fim'], ['done', 'ok']])
  assert.equal(answers[0].error, 'quebrou')
  assert.deepEqual(s.requests.map(request => request.text.split('\n').at(-1)), ['um', 'dois', 'três'])
})

test('an unreachable sould is an error in the item; an invalid text creates none', async () => {
  const chat = createChat({ setting: key => key === 'url' ? 'http://localhost:1' : 'none', lastSession: { get: () => undefined, set() {} }, emit() {} })
  assert.throws(() => chat.send('  '))
  assert.equal(chat.list().length, 0)
  chat.send('oi')
  await until(() => chat.list()[1].state === 'error')
  assert.match(chat.list()[1].error, /Não consegui falar com o sould/)
})

test('the list keeps the last 500 items', () => {
  const chat = createChat({ setting: () => '', lastSession: { get: () => undefined, set() {} }, emit() {} })
  for (let i = 0; i < 501; i++) chat.unprompted({ at: '2026-01-02T03:04:05.000Z', text: String(i) })
  assert.equal(chat.list().length, 500)
  assert.equal(chat.list()[0].text, '1')
})
