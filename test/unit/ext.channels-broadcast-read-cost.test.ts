// The read of a broadcast's target (extensions/channels/daemon/store.ts `page`): the cost grows with the new lines, not with the
// history. A broadcast of 5000 lines is written straight to disk; a target (it hears nothing: each line says whether it is its
// own, rules.ts `broadcastSees`) reads from its cursor (`since`) and the store goes through only the lines after it; older
// history (`before`) goes through at most SCAN_CAP seqs per call and says where to go on. What it sees stays the same.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { openStore, SCAN_CAP } from '../../extensions/channels/daemon/store.ts'
import type { Line } from '../../extensions/channels/rules.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const OWNER = 'a1b2c3d4'
const T1 = 'b2c3d4e5'
const T2 = 'c3d4e5f6'
const ID = 'c_bcast'
const LAST = 5000
const PER_FILE = 500
const SECRET = 'so-do-outro'

/** Every 10th line is the owner's to T1 (seq % 10 === 0), every 10th+5 is its own reply, 7 is to T2 only, the last is the summary to both. */
function lineOf(seq: number): Line {
  const at = new Date(Date.UTC(2026, 11, 12, 12, 0, 0) + seq * 1000).toISOString()
  const owner = { seat: OWNER, id: OWNER, name: 'dono', role: 'owner' } as const
  if (seq === LAST) return { seq, at, kind: 'notice', from: owner, body: 'resumo', target: { ids: [T1, T2] }, event: { type: 'round-close' } } as unknown as Line
  if (seq % 10 === 0) return { seq, at, kind: 'message', from: owner, body: `para t1 ${seq}`, target: { ids: [T1] } } as unknown as Line
  if (seq % 10 === 5) return { seq, at, kind: 'message', from: { seat: T1, id: T1, name: 't1', role: 'member' }, body: `resposta t1 ${seq}`, replyTo: seq - 5 } as unknown as Line
  if (seq % 10 === 7) return { seq, at, kind: 'message', from: owner, body: `${SECRET} ${seq}`, target: { ids: [T2] } } as unknown as Line
  return { seq, at, kind: 'message', from: { seat: T2, id: T2, name: 't2', role: 'member' }, body: `${SECRET} ${seq}` } as unknown as Line
}

async function writeRecord(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'tether-channels-bcast-'))
  homes.push(home)
  const dir = join(home, 'channels', ID)
  for (let file = 1; (file - 1) * PER_FILE < LAST; file++) {
    const lines: string[] = []
    for (let seq = (file - 1) * PER_FILE + 1; seq <= Math.min(file * PER_FILE, LAST); seq++) lines.push(JSON.stringify(lineOf(seq)))
    await fsIo.writeTextAtomic(join(dir, `${String(file).padStart(6, '0')}.jsonl`), lines.join('\n') + '\n')
  }
  const since = '2026-12-12T12:00:00.000Z'
  await fsIo.writeTextAtomic(join(home, 'channels', 'index.json'), JSON.stringify({
    version: 1,
    channels: {
      [ID]: {
        id: ID, name: 'bcast', title: 'bcast', kind: 'broadcast', owner: { kind: 'agent', id: OWNER, name: 'dono' }, createdAt: since, createdBy: OWNER, seenByUser: 0,
        members: { [OWNER]: { since, by: 'self', name: 'dono' } },
      },
    },
  }))
  return home
}

/** The real io, counting the reads of line files (`.jsonl`). */
function counting(real: DaemonIo): { io: DaemonIo; files: () => string[] } {
  const files: string[] = []
  const note = (p: string): void => { if (p.endsWith('.jsonl')) files.push(p.slice(-12)) }
  return { io: { ...real, readText: (p) => (note(p), real.readText(p)), tryReadText: (p) => (note(p), real.tryReadText(p)) }, files: () => files }
}

const seqs = (lines: readonly Line[]): number[] => lines.map((l) => l.seq)

describe('a broadcast target reads from its cursor, never the whole history', () => {
  test('unread: only the lines after the cursor are gone through, each one is the target\'s own', async () => {
    const home = await writeRecord()
    const c = counting(fsIo)
    const store = await openStore(c.io, home)
    const page = await store.page(ID, T1, { since: 4800 }, 50)
    // T1 sees 4905 (its reply), 4910, 4915, ... : owner lines with it as target (%10 === 0) and its own replies (%10 === 5), then the summary.
    assert.deepEqual(seqs(page.lines).slice(0, 4), [4805, 4810, 4815, 4820])
    assert.ok(seqs(page.lines).every((s) => s > 4800), 'nothing at or before the cursor')
    assert.equal(page.examined, LAST - 4800, 'only the 200 seqs after the cursor, not 5000')
    assert.ok(c.files().every((f) => f >= '000010.jsonl'), `files before the cursor never read: ${c.files()}`)
    console.log(`broadcast read, unread from 4800 of ${LAST}: examined ${page.examined} seqs, files read ${c.files().length}`)
    // A read with nothing new past the cursor: the last line, then nothing.
    const none = await store.page(ID, T1, { since: LAST }, 50)
    assert.deepEqual(none.lines, [])
    assert.equal(none.more, false)
  })

  test('unread from the start of a long stretch with nothing of its own: the call stops at SCAN_CAP and says where to go on', async () => {
    const home = await writeRecord()
    const store = await openStore(counting(fsIo).io, home)
    // A stranger sees nothing: it goes through the cap, no more, and `end` is where the next call goes on.
    const page = await store.page(ID, 'zzzzzzzz', { since: 0 }, 50)
    assert.deepEqual(page.lines, [])
    assert.equal(page.more, true)
    assert.ok(page.examined! >= SCAN_CAP && page.examined! <= SCAN_CAP + 200, `examined ${page.examined}`)
    assert.equal(page.end, page.examined)
    console.log(`broadcast read, forward with nothing visible: examined ${page.examined} seqs`)
  })

  test('older history: at most SCAN_CAP seqs per call, the continuation (`start`) walks on, and the walk finds exactly what a full scan would', async () => {
    const home = await writeRecord()
    const c = counting(fsIo)
    const store = await openStore(c.io, home)
    const got: number[] = []
    let before: number | undefined
    let calls = 0
    let maxExamined = 0
    for (;;) {
      const page = await store.page(ID, T1, before === undefined ? {} : { before }, 50)
      calls++
      maxExamined = Math.max(maxExamined, page.examined!)
      assert.ok(page.examined! <= SCAN_CAP + 200, `a call goes through at most the cap (+ one chunk): ${page.examined}`)
      got.unshift(...seqs(page.lines))
      if (!page.more) break
      assert.ok(page.start < (before ?? LAST + 1), 'the continuation moves back')
      before = page.start
    }
    const expected = Array.from({ length: LAST }, (_, i) => lineOf(i + 1)).filter((l) => l.from.id === T1 || (l as unknown as { target?: { ids: string[] } }).target?.ids.includes(T1)).map((l) => l.seq)
    assert.deepEqual(got, expected)
    console.log(`broadcast read, backward: ${calls} calls, at most ${maxExamined} seqs examined in one`)
    // One call of the latest: the cap, not 5000.
    const first = await store.page(ID, T1, {}, 50)
    assert.equal(first.lines.length, 50)
    assert.ok(first.examined! < 600, `the latest 50 of T1 cost ${first.examined} seqs`)
  })

  test('older history with nothing of the viewer\'s own for thousands of lines: the call stops at the cap with no lines and `more`', async () => {
    const home = await writeRecord()
    const store = await openStore(counting(fsIo).io, home)
    const page = await store.page(ID, 'zzzzzzzz', { before: LAST }, 50)
    assert.deepEqual(page.lines, [])
    assert.equal(page.more, true)
    assert.ok(page.examined! >= SCAN_CAP && page.examined! <= SCAN_CAP + 200)
    assert.equal(page.start, LAST - page.examined!)
  })

  test('visibility is the same: the owner\'s lines that name it, its replies, the summary; nothing said to or by another', async () => {
    const home = await writeRecord()
    const store = await openStore(counting(fsIo).io, home)
    const all: Line[] = []
    let since = 0
    for (;;) {
      const p = await store.page(ID, T2, { since }, 200)
      all.push(...p.lines)
      since = p.end
      if (!p.more) break
    }
    assert.ok(all.length > 0)
    for (const l of all) assert.ok(l.from.id === T2 || (l as unknown as { target?: { ids: string[] } }).target?.ids.includes(T2), `seq ${l.seq} is T2's`)
    assert.ok(all.some((l) => l.seq === LAST), 'the summary')
    assert.ok(!all.some((l) => l.from.id === T1), 'nothing of T1')
    assert.ok(all.some((l) => l.from.id === OWNER && l.seq % 10 === 7), 'the owner\'s lines to T2')
    assert.ok(!all.some((l) => l.body.startsWith('para t1')), 'what the owner said to T1 alone')
  })
})
