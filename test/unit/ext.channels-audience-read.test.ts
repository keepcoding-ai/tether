// The read of one viewer (extensions/channels/daemon/store.ts `page`): an agent gets only the lines of its windows (rules.ts
// `lineVisibleTo`), the person every line. The record is written straight to disk (21 files: a window, a gap of 10 000 lines,
// another window) and read by a store opened over a counting io: the gap is crossed in one call without reading its files.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import type { Line } from '../../extensions/channels/rules.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const A = 'a1b2c3d4'
const B = 'b2c3d4e5'
const C = 'c3d4e5f6'
const ID = 'c_gap'
const SECRET = 'frase-secreta'
/** B heard 3..5, was out for 6..10005, and hears again from 10006 on. */
const GAP_LO = 6
const GAP_HI = 10_005
const LAST = 10_010

function lineOf(seq: number): Line {
  const at = new Date(Date.UTC(2026, 11, 8, 12, 0, 0) + seq * 1000).toISOString()
  // 10006: A's reaction on line 1, which B never saw: in B's window, still not B's to see (it follows its target).
  if (seq === GAP_HI + 1) return { seq, at, kind: 'reaction', from: { seat: A, id: A, name: 'a', role: 'owner' }, body: '', react: { seq: 1, emoji: '👍', op: 'add' } }
  const secret = seq >= GAP_LO && seq <= GAP_HI
  return { seq, at, kind: 'message', from: { seat: A, id: A, name: 'a', role: 'owner' }, body: secret ? `${SECRET} ${seq}` : `fala ${seq}` }
}

async function writeRecord(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'tether-channels-audience-'))
  homes.push(home)
  const dir = join(home, 'channels', ID)
  for (let file = 1; (file - 1) * 500 < LAST; file++) {
    const lines: string[] = []
    for (let seq = (file - 1) * 500 + 1; seq <= Math.min(file * 500, LAST); seq++) lines.push(JSON.stringify(lineOf(seq)))
    await fsIo.writeTextAtomic(join(dir, `${String(file).padStart(6, '0')}.jsonl`), lines.join('\n') + '\n')
  }
  const since = '2026-12-08T12:00:00.000Z'
  await fsIo.writeTextAtomic(join(home, 'channels', 'index.json'), JSON.stringify({
    version: 1,
    channels: {
      [ID]: {
        id: ID, name: 'gap', title: 'gap', owner: { kind: 'agent', id: A, name: 'a' }, createdAt: since, createdBy: A, seenByUser: 0,
        members: { [A]: { since, by: 'self', name: 'a' }, [B]: { since, by: 'user', name: 'b', from: GAP_HI + 1 } },
      },
    },
  }))
  await fsIo.writeTextAtomic(join(dir, 'audience.json'), JSON.stringify({ version: 1, members: { [B]: [[3, 5]] } }))
  return home
}

/** The real io, counting the reads of line files (`.jsonl`) and every read at all. */
function counting(real: DaemonIo): { io: DaemonIo; files: () => string[]; reset: () => void } {
  let files: string[] = []
  const note = (p: string): void => { if (p.endsWith('.jsonl')) files.push(p.slice(-12)) }
  const io: DaemonIo = {
    ...real,
    readText: (p) => (note(p), real.readText(p)),
    tryReadText: (p) => (note(p), real.tryReadText(p)),
  }
  return { io, files: () => files, reset: () => { files = [] } }
}

const seqs = (lines: readonly Line[]): number[] => lines.map((l) => l.seq)
const tail = Array.from({ length: LAST - GAP_HI - 1 }, (_, i) => GAP_HI + 2 + i) // 10007..10010

describe('the read of one viewer crosses the gaps of its windows', () => {
  test('forward from the start: the gap of 10 000 lines in one call, its files never read, the hidden reaction dropped', async () => {
    const home = await writeRecord()
    const c = counting(fsIo)
    const store = await openStore(c.io, home)
    const page = await store.page(ID, B, { since: 0 }, 50)
    assert.deepEqual(seqs(page.lines), [3, 4, 5, ...tail])
    assert.equal(page.more, false)
    assert.equal(page.end, LAST)
    assert.ok(page.lines.every((l) => !l.body.includes(SECRET)), 'no line of the gap')
    const read = c.files()
    console.log(`[audience-read] line files read: ${read.length} (${read.join(', ')}); a scan would read 21`)
    assert.ok(!read.some((f) => /^0000(0[2-9]|1\d|20)\.jsonl$/.test(f)), `a file of the gap was read: ${read.join(', ')}`)
    assert.ok(read.length <= 4, `line files read: ${read.join(', ')}`)
  })

  test('from a point inside the first window, and from the gap: the next lines it sees, never an empty page with more', async () => {
    const store = await openStore(fsIo, await writeRecord())
    const one = await store.page(ID, B, { since: 4 }, 1)
    assert.deepEqual(seqs(one.lines), [5])
    assert.equal(one.more, true)
    const two = await store.page(ID, B, { since: one.end }, 1)
    assert.deepEqual(seqs(two.lines), [GAP_HI + 2], 'the reaction it does not see is skipped, not an empty page')
    assert.equal(two.more, true)
    const inGap = await store.page(ID, B, { since: 5000 }, 50)
    assert.deepEqual(seqs(inGap.lines), tail)
    const done = await store.page(ID, B, { since: LAST }, 50)
    assert.deepEqual(done.lines, [])
    assert.equal(done.more, false)
  })

  test('backward, the latest first: page by page across the gap, with `more` until the first window is read', async () => {
    const store = await openStore(fsIo, await writeRecord())
    const latest = await store.page(ID, B, {}, 2)
    assert.deepEqual(seqs(latest.lines), [LAST - 1, LAST])
    assert.equal(latest.more, true)
    const across = await store.page(ID, B, { before: latest.start }, 3)
    assert.deepEqual(seqs(across.lines), [5, GAP_HI + 2, GAP_HI + 3])
    assert.equal(across.more, true)
    const first = await store.page(ID, B, { before: across.start }, 3)
    assert.deepEqual(seqs(first.lines), [3, 4])
    assert.equal(first.more, false)
    const whole = await store.page(ID, B, {}, 200)
    assert.deepEqual(seqs(whole.lines), [3, 4, 5, ...tail])
    assert.equal(whole.more, false)
  })

  test('one that was never in it reads nothing, and no line file; the person reads every line', async () => {
    const home = await writeRecord()
    const c = counting(fsIo)
    const store = await openStore(c.io, home)
    const none = await store.page(ID, C, {}, 50)
    assert.deepEqual(none.lines, [])
    assert.equal(none.more, false)
    const forward = await store.page(ID, C, { since: 0 }, 50)
    assert.deepEqual(forward.lines, [])
    assert.ok(c.files().length <= 1, `line files read for a stranger: ${c.files().join(', ')}`)
    const all = await store.page(ID, 'all', { since: GAP_LO - 1 }, 3)
    assert.deepEqual(seqs(all.lines), [6, 7, 8])
    assert.ok(all.lines[0]!.body.includes(SECRET))
    const owner = await store.page(ID, A, { since: 0 }, 3)
    assert.deepEqual(seqs(owner.lines), [1, 2, 3], 'the owner, a member from before `from`, sees since the seq 1')
  })
})
