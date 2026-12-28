// Who sees which lines of a channel (extensions/channels/rules.ts, the audience section): the windows as spans of seq, their sum
// and cap (`addSpan`), the open window of one who hears (`hears`, `Member.from`), `visibleTo` and the derived lines following
// their target (`targetOf`, `lineVisibleTo`). The windows are checked against a brute-force model: the set of every seq each
// agent heard, line by line.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addSpan, hears, inSpans, lineVisibleTo, SPANS_MAX, targetOf, USER, visibleTo, type Channel, type Line, type Member, type Span,
} from '../../extensions/channels/rules.ts'

const AT = '2026-12-08T12:00:00.000Z'
const member = (extra: Partial<Member> = {}): Member => ({ since: AT, by: 'self', name: 'x', ...extra })

/** A small deterministic generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The maximal runs of a set of seqs, ascending: what the spans of a member must be. */
function runsOf(set: ReadonlySet<number>): Span[] {
  const seqs = [...set].sort((a, b) => a - b)
  const out: Array<[number, number]> = []
  for (const s of seqs) {
    const last = out[out.length - 1]
    if (last && s === last[1] + 1) last[1] = s
    else out.push([s, s])
  }
  return out
}

describe('addSpan: the sum of windows', () => {
  test('merges what overlaps or touches, keeps the rest apart and ascending', () => {
    assert.deepEqual(addSpan([], 3, 7), [[3, 7]])
    assert.deepEqual(addSpan([[1, 4]], 5, 9), [[1, 9]], 'touching')
    assert.deepEqual(addSpan([[1, 4]], 6, 9), [[1, 4], [6, 9]], 'a gap of one')
    assert.deepEqual(addSpan([[1, 2], [5, 6], [9, 10]], 2, 9), [[1, 10]], 'bridging three')
    assert.deepEqual(addSpan([[5, 6]], 1, 2), [[1, 2], [5, 6]], 'before')
    assert.deepEqual(addSpan([[1, 2], [8, 9]], 4, 5), [[1, 2], [4, 5], [8, 9]], 'between')
    assert.deepEqual(addSpan([[1, 9]], 3, 4), [[1, 9]], 'inside')
  })

  test('an empty window changes nothing, and the input is never written', () => {
    const spans: Span[] = [[1, 2]]
    assert.deepEqual(addSpan(spans, 5, 4), [[1, 2]])
    addSpan(spans, 3, 8)
    assert.deepEqual(spans, [[1, 2]])
  })

  test(`at most ${SPANS_MAX} spans: the oldest leave first`, () => {
    let spans: Span[] = []
    for (let i = 0; i < SPANS_MAX + 2; i++) spans = addSpan(spans, i * 10 + 1, i * 10 + 5)
    assert.equal(spans.length, SPANS_MAX)
    assert.deepEqual(spans[0], [21, 25], 'the two oldest dropped')
    assert.deepEqual(spans[spans.length - 1], [(SPANS_MAX + 1) * 10 + 1, (SPANS_MAX + 1) * 10 + 5])
    assert.equal(inSpans(spans, 3), false, 'a dropped window is no longer seen')
    assert.equal(inSpans(spans, 23), true)
  })

  test('against brute force: random windows give the runs of their union; capped, never a seq outside it', () => {
    const next = rng(7)
    for (let round = 0; round < 300; round++) {
      const max = 1 + Math.floor(next() * 6)
      let spans: Span[] = []
      let capped: Span[] = []
      const set = new Set<number>()
      for (let k = 0; k < 1 + Math.floor(next() * 12); k++) {
        const lo = 1 + Math.floor(next() * 60)
        const hi = lo - 1 + Math.floor(next() * 8)
        spans = addSpan(spans, lo, hi, 1000)
        capped = addSpan(capped, lo, hi, max)
        for (let s = lo; s <= hi; s++) set.add(s)
      }
      const runs = runsOf(set)
      assert.deepEqual(spans, runs)
      for (let s = 0; s <= 70; s++) assert.equal(inSpans(spans, s), set.has(s), `seq ${s}`)
      // The capped list keeps the newest windows: never more than the full one, and each of its spans is a run of the union
      // or the newer end of one dropped in part (a window joined to an older span that later left keeps its own seqs).
      assert.ok(capped.length <= max)
      for (let s = 0; s <= 70; s++) if (inSpans(capped, s)) assert.ok(set.has(s), `capped sees ${s} that nobody heard`)
    }
  })
})

describe('hears and visibleTo', () => {
  const ch: Pick<Channel, 'members'> = {
    members: { a1: member(), b2: member({ from: 10 }), c3: member({ from: 4, deafened: { since: AT, by: USER } }) },
  }

  test('the person sees all; a member that hears sees from its `from` (absent: 1); a deafened one only its closed windows', () => {
    assert.equal(visibleTo('all', 1, ch), true)
    assert.equal(hears(ch, 'a1'), true)
    assert.equal(visibleTo('a1', 1, ch), true, '`from` absent: since the seq 1')
    assert.equal(visibleTo('b2', 9, ch), false)
    assert.equal(visibleTo('b2', 10, ch), true)
    assert.equal(visibleTo('b2', 5, ch, [[3, 6]]), true, 'a closed window from before')
    assert.equal(hears(ch, 'c3'), false)
    assert.equal(visibleTo('c3', 5, ch), false)
    assert.equal(visibleTo('c3', 5, ch, [[4, 7]]), true)
    assert.equal(visibleTo('c3', 8, ch, [[4, 7]]), false)
  })

  test('one who is not a member sees only its closed windows; one who never was, nothing; the person is never a member', () => {
    assert.equal(hears(ch, 'zz'), false)
    assert.equal(visibleTo('zz', 1, ch), false)
    assert.equal(visibleTo('zz', 2, ch, [[2, 2]]), true)
    assert.equal(hears({ members: { [USER]: member() } }, USER), false)
  })

  test('against brute force: join, speak, deafen, undeafen and leave, the windows kept as the store keeps them', () => {
    const agents = ['a1', 'b2', 'c3', 'd4']
    for (let seed = 1; seed <= 200; seed++) {
      const next = rng(seed)
      const members: Record<string, Member> = {}
      const closed: Record<string, Span[]> = {}
      const heard: Record<string, Set<number>> = Object.fromEntries(agents.map((a) => [a, new Set<number>()]))
      let last = 0
      // A window closes as the store closes it: [from, last] into the spans.
      const shut = (a: string): void => { closed[a] = addSpan(closed[a] ?? [], members[a]!.from ?? 1, last) }
      for (let step = 0; step < 80; step++) {
        const a = agents[Math.floor(next() * agents.length)]!
        const r = next()
        const m = members[a]
        if (r < 0.5) {
          last++
          for (const id of agents) if (members[id] && !members[id]!.deafened) heard[id]!.add(last)
        } else if (r < 0.65) {
          if (!m) members[a] = member(last === 0 && next() < 0.5 ? {} : { from: last + 1 })
        } else if (r < 0.8) {
          if (m) {
            if (!m.deafened) shut(a)
            delete members[a]
          }
        } else if (r < 0.9) {
          if (m && !m.deafened) { shut(a); m.deafened = { since: AT, by: USER } }
        } else if (m?.deafened) {
          delete m.deafened
          m.from = last + 1
        }
      }
      const ch = { members }
      for (const a of agents) {
        for (let s = 1; s <= last + 3; s++) {
          // A member that hears will also hear what is said next: the model counts only what was said, so compare up to `last`
          // and check the open window reaches past it.
          const want = s <= last ? heard[a]!.has(s) : hears(ch, a)
          assert.equal(visibleTo(a, s, ch, closed[a]), want, `seed ${seed}, ${a}, seq ${s}`)
        }
      }
    }
  })
})

describe('derived lines follow their target', () => {
  const base = { at: AT, from: { seat: 'a1', id: 'a1', name: 'x', role: 'member' as const }, body: '' }
  const lines: Record<string, Line> = {
    speech: { ...base, seq: 20, kind: 'message', body: 'oi' },
    reaction: { ...base, seq: 21, kind: 'reaction', react: { seq: 3, emoji: '👍', op: 'add' } },
    vote: { ...base, seq: 22, kind: 'vote', vote: { poll: 4, option: 1 } },
    edit: { ...base, seq: 23, kind: 'notice', event: { type: 'edit' }, amend: { seq: 5, body: 'novo' } },
    delete: { ...base, seq: 24, kind: 'notice', event: { type: 'delete' }, amend: { seq: 6 } },
    pin: { ...base, seq: 25, kind: 'notice', event: { type: 'pin' }, pin: { seq: 7 } },
    unpin: { ...base, seq: 26, kind: 'notice', event: { type: 'unpin' }, pin: { seq: 8 } },
    close: { ...base, seq: 27, kind: 'notice', event: { type: 'poll-close' }, result: { poll: 9, by: 'timeout', tally: [], missing: [] } },
    join: { ...base, seq: 28, kind: 'notice', event: { type: 'join', who: 'b2' } },
  }

  test('targetOf names the line each derived line is about, and nothing for a line on its own', () => {
    const got = Object.fromEntries(Object.entries(lines).map(([k, l]) => [k, targetOf(l)]))
    assert.deepEqual(got, { speech: undefined, reaction: 3, vote: 4, edit: 5, delete: 6, pin: 7, unpin: 8, close: 9, join: undefined })
  })

  test('a derived line is seen exactly when its target is, whenever it was made', () => {
    // b2 heard 1..9 and hears again from 28: the derived lines (21..27, made while it was out) are about 3..9, which it saw.
    const ch = { members: { b2: member({ from: 28 }) } }
    for (const l of Object.values(lines)) {
      const target = targetOf(l) ?? l.seq
      assert.equal(lineVisibleTo('b2', l, ch, [[1, 9]]), visibleTo('b2', target, ch, [[1, 9]]), `line ${l.seq}`)
    }
    assert.equal(lineVisibleTo('b2', lines.reaction!, ch, [[1, 9]]), true)
    assert.equal(lineVisibleTo('b2', lines.speech!, ch, [[1, 9]]), false, 'a speech said while out stays unseen')
    // c3 joined at 10: what it is about (3..9) is before it, so none of the derived lines reach it.
    const late = { members: { c3: member({ from: 10 }) } }
    for (const k of ['reaction', 'vote', 'edit', 'delete', 'pin', 'unpin', 'close']) assert.equal(lineVisibleTo('c3', lines[k]!, late), false, k)
    assert.equal(lineVisibleTo('c3', lines.join!, late), true)
    for (const l of Object.values(lines)) assert.equal(lineVisibleTo('all', l, late), true)
  })
})
