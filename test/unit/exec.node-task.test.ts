// The node child of the `work` lane: lines and end are read, and an ended task is forgotten by itself, a live one never.
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, mock, test, type TestContext } from 'node:test'
import { extOps } from '../../src/exec/ops-ext.ts'

let dir = ''
let script = ''
before(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'tether-node-task-'))
  script = join(dir, 'child.ts')
  await fs.writeFile(script, `let input: string = ''\nprocess.stdin.on('data', (b) => { input += b })\nprocess.stdin.on('end', () => { console.log(input); console.log('two'); if (input === 'stay') setInterval(() => {}, 1000) })\n`)
})
after(() => fs.rm(dir, { recursive: true, force: true }))

/** Only setTimeout is mocked, so the deadline is crossed by hand; a read's own wait then ends only by news of the child. */
const clock = (t: TestContext): void => { t.after(() => mock.timers.reset()); mock.timers.enable({ apis: ['setTimeout'] }) }

async function toEnd(id: number) {
  let seen = 0
  for (;;) {
    const r = (await extOps.nodeTaskRead(id, seen, 1000))!
    if (r.end) return (await extOps.nodeTaskRead(id, 0, 0))!
    seen += r.lines.length
  }
}

test('the lines and the end arrive, are read again, and are gone past the deadline', async (t) => {
  clock(t)
  const id = extOps.nodeTaskStart(script, 'one')
  const first = await toEnd(id)
  assert.deepEqual([first.lines, first.end], [['one', 'two'], { code: 0, why: '' }])
  mock.timers.tick(59_999)
  const again = (await extOps.nodeTaskRead(id, 0, 0))!
  assert.deepEqual([again.lines, again.end], [first.lines, first.end])
  mock.timers.tick(1)
  assert.equal(await extOps.nodeTaskRead(id, 0, 0), null)
})

test('nodeTaskEnd forgets at once', async (t) => {
  clock(t)
  const id = extOps.nodeTaskStart(script, 'one')
  await toEnd(id)
  extOps.nodeTaskEnd(id)
  assert.equal(await extOps.nodeTaskRead(id, 0, 0), null)
})

test('a live task is not forgotten by the deadline', async (t) => {
  clock(t)
  const id = extOps.nodeTaskStart(script, 'stay')
  t.after(() => extOps.nodeTaskEnd(id))
  for (let seen = 0; seen < 2;) seen += (await extOps.nodeTaskRead(id, seen, 1000))!.lines.length
  mock.timers.tick(600_000)
  const read = extOps.nodeTaskRead(id, 2, 1000)
  mock.timers.tick(1000)
  const r = await read
  assert.ok(r)
  assert.equal(r.end, undefined)
})
