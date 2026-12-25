import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { outboxMessage, readOutbox, watchOutbox } from '../lib/outbox.js'
import { until } from './until.js'

const newPath = () => join(mkdtempSync(join(tmpdir(), 'atria-chat-')), 'outbox.jsonl')
const line = text => `${JSON.stringify({ at: '2026-01-02T03:04:05.000Z', text })}\n`
const texts = read => read.messages.map(message => message.text)

test('a line that is no message is skipped', () => {
  for (const bad of ['', 'x', 'null', '{"text":3}', '{"text":"\\u001b"}']) assert.equal(outboxMessage(bad), undefined)
})

test('a partial line waits for its end, even cut inside a character', async () => {
  const path = newPath()
  assert.deepEqual(await readOutbox(path, 0), { messages: [], offset: 0 })
  const bytes = Buffer.from(line('coração'))
  const cut = bytes.indexOf(Buffer.from('ç')) + 1
  writeFileSync(path, Buffer.concat([Buffer.from(line('um')), bytes.subarray(0, cut)]))
  const first = await readOutbox(path, 0)
  assert.deepEqual(texts(first), ['um'])
  appendFileSync(path, bytes.subarray(cut))
  const second = await readOutbox(path, first.offset)
  assert.deepEqual(texts(second), ['coração'])
  writeFileSync(path, line('novo'))
  assert.deepEqual(texts(await readOutbox(path, second.offset)), ['novo'])
})

test('a cut read begins at a whole line', async () => {
  const path = newPath()
  writeFileSync(path, line('um') + line('dois'))
  assert.deepEqual(texts(await readOutbox(path, 0, line('dois').length + 3)), ['dois'])
})

test('the watch gives the last 10 lines, then each new one', async t => {
  const path = newPath()
  writeFileSync(path, Array.from({ length: 12 }, (_, i) => line(String(i))).join(''))
  const seen = []
  const watch = watchOutbox({ path: () => path, onMessage: message => seen.push(message.text), onError: assert.ifError, every: 10 })
  t.after(() => watch.dispose())
  await until(() => seen.length === 10)
  assert.equal(seen[0], '2')
  appendFileSync(path, line('novo'))
  await until(() => seen.length === 11)
  assert.equal(seen[10], 'novo')
})
