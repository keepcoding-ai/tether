// The originals of the computer use's captures (journal.ts): beside each thumbnail, the capture at its native size, kept for
// the documentation and the large replay and never sent to the agent. Over a FAKE executor: nothing touches the screen.
//   - the store: the executor is asked for it, the agent's answer is unchanged, the PNG lands beside the JPEG, `original` reads
//     it by the thumbnail's name (and the `shot` request with `original`);
//   - the caps: originals go oldest first by their own caps, before thumbnails; a thumbnail that goes takes its original;
//     a restart counts what is on disk; a purged session takes its originals;
//   - the replay's choice of picture (session-rules.ts wantsOriginal).
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { wireControl } from '../../extensions/computer/daemon.ts'
import { ComputerControl } from '../../extensions/computer/control.ts'
import type { ScreenshotArgs, ScreenshotResult } from '../../extensions/computer/executor-protocol.ts'
import { ShotRegistry } from '../../extensions/computer/geometry.ts'
import { ComputerJournal, originalNameOf, shotDirOf, THUMB_SIDE, type JournalEntry } from '../../extensions/computer/journal.ts'
import { ComputerMcp, type ComputerExecutor } from '../../extensions/computer/server.ts'
import { REPLAY_ORIGINAL_ABOVE, wantsOriginal } from '../../extensions/computer/session-rules.ts'
import { REQUEST_SHOT } from '../../extensions/computer/wire.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

const THUMB = Buffer.from('thumbnail-bytes').toString('base64')
const ORIGINAL = Buffer.from('native-png-bytes').toString('base64')

class FakeExecutor {
  readonly shots: ScreenshotArgs[] = []
  private readonly reg = new ShotRegistry()
  call = (async () => ({})) as unknown as ComputerExecutor['call']
  screenshot = async (args: ScreenshotArgs = {}): Promise<ScreenshotResult & { shotId: string }> => {
    this.shots.push(args)
    const g = { origin: { x: 0, y: 0 }, srcWidth: 2560, srcHeight: 1440, width: 1568, height: 882 }
    return {
      format: 'jpeg', mime: 'image/jpeg', width: 1568, height: 882, srcWidth: 2560, srcHeight: 1440, scale: 0.6125, origin: g.origin, source: 'screen', pwOk: true,
      ref: 1, bytes: 3, captureMs: 1, totalMs: 1, base64: 'QUJD', shotId: this.reg.add(g),
      ...(args.thumb ? { thumb: THUMB } : {}), ...(args.original ? { original: ORIGINAL } : {}),
    }
  }
  toScreen = (shotId: string, x: number, y: number) => this.reg.toScreen(shotId, x, y)
  geometryOf = (shotId: string) => this.reg.get(shotId)
}

const entry = (at: number): Omit<JournalEntry, 'shots'> => ({ at, tool: 'ComputerScreenshot', args: {}, ok: true, result: '', ms: 1, control: 'agent' })
const bytes = (n: number, fill = 1): string => Buffer.alloc(n, fill).toString('base64')
const kinds = (h: string, slot: string): { jpg: string[]; png: string[] } => {
  const files = existsSync(shotDirOf(h, slot)) ? readdirSync(shotDirOf(h, slot)).sort() : []
  return { jpg: files.filter(f => f.endsWith('.jpg')), png: files.filter(f => f.endsWith('.png')) }
}

describe('computer originals: the store', () => {
  const homes: string[] = []
  after(() => { for (const h of homes) removeHome(h) })
  const home = (): string => { const h = tempHome(); homes.push(h); return h }

  test('a screenshot keeps its native original beside the thumbnail; what the agent receives is unchanged', async () => {
    const h = home()
    const journal = new ComputerJournal({ home: h, io: fsIo })
    const ex = new FakeExecutor()
    const mcp = new ComputerMcp({ executor: () => ex as unknown as ComputerExecutor, journal })
    const r = await mcp.call('A', 'ComputerScreenshot', {})
    assert.deepEqual([ex.shots[0]!.thumb, ex.shots[0]!.original], [THUMB_SIDE, true], 'the executor is asked for both')
    // The agent's answer: the text and the delivered image, nothing of the original.
    assert.deepEqual(r.content.map(c => c.type).sort(), ['image', 'text'])
    assert.equal(r.content.find(c => c.type === 'image')!.data, 'QUJD')
    assert.ok(!JSON.stringify(r).includes(ORIGINAL), 'the original never reaches the agent')
    await journal.flush()
    const { jpg, png } = kinds(h, 'A')
    assert.equal(jpg.length, 1)
    assert.deepEqual(png, [originalNameOf(jpg[0]!)], 'the PNG is beside its thumbnail, same stem')
    assert.equal(readFileSync(join(shotDirOf(h, 'A'), png[0]!), 'utf8'), 'native-png-bytes')
    const o = await journal.original('A', jpg[0]!)
    assert.deepEqual(o, { path: join(shotDirOf(h, 'A'), png[0]!), base64: ORIGINAL })
    assert.equal(await journal.original('A', '../x.jpg'), undefined)
    assert.equal(await journal.original('A', png[0]!), undefined, 'asked by the thumbnail\'s name only')
  })

  test('without a journal nothing extra is asked; a capture without original keeps only its thumbnail', async () => {
    const ex = new FakeExecutor()
    await new ComputerMcp({ executor: () => ex as unknown as ComputerExecutor }).call('A', 'ComputerScreenshot', {})
    assert.equal(ex.shots[0]!.original, undefined)
    const h = home()
    const journal = new ComputerJournal({ home: h, io: fsIo })
    const e = journal.record('A', entry(1000), [THUMB, { thumb: THUMB }])
    await journal.flush()
    assert.deepEqual(kinds(h, 'A').png, [])
    assert.equal(await journal.original('A', e.shots![0]!), undefined)
  })

  test('the `shot` request with `original` answers the PNG and its path, null when there is none', async () => {
    const h = home()
    const journal = new ComputerJournal({ home: h, io: fsIo })
    const handlers = new Map<string, (args: unknown) => unknown>()
    const api = { events: { emit: () => {} }, requests: { handle: (n: string, fn: (args: unknown) => unknown) => { handlers.set(n, fn); return { dispose: () => {} } } } }
    wireControl(api as never, new ComputerControl({}), journal)
    const [withO, without] = [journal.record('A', entry(1000), [{ thumb: THUMB, original: ORIGINAL }]), journal.record('A', entry(1001), [THUMB])]
    const ask = handlers.get(REQUEST_SHOT)!
    assert.deepEqual(await ask({ slotId: 'A', name: withO.shots![0], original: true }), { mime: 'image/png', base64: ORIGINAL, path: join(shotDirOf(h, 'A'), originalNameOf(withO.shots![0]!)) })
    assert.equal(await ask({ slotId: 'A', name: without.shots![0], original: true }), null)
    assert.deepEqual(await ask({ slotId: 'A', name: withO.shots![0] }), { mime: 'image/jpeg', base64: THUMB }, 'the thumbnail as before')
  })
})

describe('computer originals: the caps', () => {
  const homes: string[] = []
  after(() => { for (const h of homes) removeHome(h) })
  const home = (): string => { const h = tempHome(); homes.push(h); return h }

  test('originals go oldest first by their own caps, before the thumbnails', async () => {
    const h = home()
    const opts = { home: h, io: fsIo, slotShotBytes: 10_000, totalShotBytes: 10_000, slotOriginalBytes: 350, totalOriginalBytes: 500 }
    const journal = new ComputerJournal(opts)
    const a = Array.from({ length: 5 }, (_, i) => journal.record('A', entry(2000 + i), [{ thumb: bytes(10), original: bytes(100) }]).shots![0]!)
    await journal.flush()
    assert.equal(kinds(h, 'A').jpg.length, 5, 'every thumbnail stays')
    assert.deepEqual(kinds(h, 'A').png, a.slice(2).map(originalNameOf), 'slot cap 350 keeps the 3 newest originals')
    const b = Array.from({ length: 3 }, (_, i) => journal.record('B', entry(3000 + i), [{ thumb: bytes(10), original: bytes(100) }]).shots![0]!)
    await journal.flush()
    assert.deepEqual(kinds(h, 'B').png, b.map(originalNameOf))
    assert.deepEqual(kinds(h, 'A').png, a.slice(3).map(originalNameOf), 'total cap 500: the oldest of all (A\'s) went')
    assert.equal(kinds(h, 'A').jpg.length + kinds(h, 'B').jpg.length, 8, 'and no thumbnail')
    // A restart counts what is on disk, both kinds: B's slot cap takes B's oldest, then the total holds.
    const again = new ComputerJournal(opts)
    const b4 = again.record('B', entry(4000), [{ thumb: bytes(10), original: bytes(100) }]).shots![0]!
    await again.flush()
    assert.deepEqual(kinds(h, 'B').png, [...b.slice(1), b4].map(originalNameOf))
    assert.deepEqual(kinds(h, 'A').png, a.slice(3).map(originalNameOf))
    // One more in A: A is under its slot cap, so the total takes the oldest of all, A's 2003.
    const a5 = again.record('A', entry(4001), [{ thumb: bytes(10), original: bytes(100) }]).shots![0]!
    await again.flush()
    assert.deepEqual(kinds(h, 'A').png, [a[4]!, a5].map(originalNameOf))
    assert.equal(kinds(h, 'A').jpg.length + kinds(h, 'B').jpg.length, 10, 'still no thumbnail removed')
  })

  test('a thumbnail removed by its cap takes its original with it (never an original without its thumbnail)', async () => {
    const h = home()
    const journal = new ComputerJournal({ home: h, io: fsIo, slotShotBytes: 350, totalShotBytes: 10_000 })
    const names = Array.from({ length: 5 }, (_, i) => journal.record('A', entry(5000 + i), [{ thumb: bytes(100), original: bytes(200) }]).shots![0]!)
    await journal.flush()
    const { jpg, png } = kinds(h, 'A')
    assert.deepEqual(jpg, names.slice(2))
    assert.deepEqual(png, names.slice(2).map(originalNameOf))
    for (const n of png) assert.ok(jpg.includes(n.replace(/\.png$/, '.jpg')))
  })

  test('a purged session takes its originals off the disk', async () => {
    const h = home()
    const journal = new ComputerJournal({ home: h, io: fsIo })
    journal.record('A', { ...entry(6000), session: 's1' }, [{ thumb: THUMB, original: ORIGINAL }])
    const kept = journal.record('A', { ...entry(6001), session: 's2' }, [{ thumb: THUMB, original: ORIGINAL }]).shots![0]!
    await journal.dropSessions('A', new Set(['s1']))
    assert.deepEqual(kinds(h, 'A'), { jpg: [kept], png: [originalNameOf(kept)] })
  })
})

describe('computer originals: the replay picks the picture by its size', () => {
  test('the thumbnail while shown small; the original shown large, the quick view always; devicePixelRatio counts', () => {
    assert.equal(REPLAY_ORIGINAL_ABOVE, 520)
    const ar = 16 / 9
    assert.equal(wantsOriginal({ w: 330, h: 200 }, ar, 1, false), false, 'the pad\'s player (330 css px)')
    assert.equal(wantsOriginal({ w: 330, h: 200 }, ar, 2, false), true, '330 css px at 2x is 660 device px')
    assert.equal(wantsOriginal({ w: 900, h: 200 }, ar, 1, false), false, 'a wide stage that is short shows 356 px of picture')
    assert.equal(wantsOriginal({ w: 900, h: 400 }, ar, 1, false), true, 'enlarged: 711 px of picture')
    assert.equal(wantsOriginal({ w: 600, h: 400 }, undefined, 1, false), true, 'the ratio unknown: the stage\'s width')
    assert.equal(wantsOriginal({ w: 500, h: 400 }, undefined, 1, false), false)
    assert.equal(wantsOriginal(undefined, ar, 2, false), false, 'no size yet: the thumbnail')
    assert.equal(wantsOriginal(undefined, ar, 1, true), true, 'the quick view')
    assert.equal(wantsOriginal({ w: 300, h: 200 }, ar, 1, true), true)
  })
})
