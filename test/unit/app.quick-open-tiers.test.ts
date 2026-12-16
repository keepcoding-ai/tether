// Quick Open (Ctrl+P): sortResults hands top() only the label tiers that can reach the top N (labelTiers). The pruned
// answer must be the unpruned one exactly (same items, same order) on lists shaped like real trees: deep long paths,
// many basename matches, many path-only matches, repeated basenames whose paths tie on every score.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { compareItemsByFuzzyScore, type FuzzyScorerCache, prepareQuery, scoreItemFuzzy } from '../../app/shared/vscode-fuzzy-scorer.ts'
import { SearchCache, labelTiers, top } from '../../app/main/vscode-raw-search.ts'
import { type FileEntry, fileEntry, relAccessor } from '../../app/main/file-entry.ts'
import { rankFiles } from '../../app/main/file-index.ts'
import { floorOf, Shard, slices } from '../../app/main/file-index-shard.ts'

/** Deterministic PRNG (mulberry32): the lists are the same on every run. */
function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const DIRS = ['src', 'references', 'node_modules', 'workspace', 'reader', 'area', 'docs', 'tests', 'vendor', 'packages', 'rust-analyzer',
  'codex-rs', 'bubblewrap', 'use-as-subproject', 'main', 'renderer', 'app', 'core', 'readme-assets', 'x', 'build', 'dist', 'Remote', 'READ']
const NAMES = ['README.md', 'readme.txt', 'Readme', 'README', 'reader.ts', 'Reader.tsx', 'area.ts', 'r', 'rm.sh', 'rg', 'file-index.ts',
  'file-index-shard.ts', 'file_index.json', 'my-file-index.md', 'fileindex.ts', 'index.ts', 'package.json', 'a.ts', 'b c.txt', 'x.ts',
  'xref.ts', 'tsconfig.json', 'release-notes.md', 'CHANGELOG.md', 'Makefile', 'remote.ts', 'drm.c', 'ruler.ts', 'arm.s', 'ram.bin']

/** `n` relative paths, 1..12 folders deep, some at the root (where a query can equal the whole path). */
function paths(n: number, seed: number): string[] {
  const r = rng(seed)
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const out = new Set<string>(NAMES.slice(0, 12)) // root files: path identity for queries like "readme.md"
  while (out.size < n) {
    const depth = 1 + Math.floor(r() * 12)
    const parts: string[] = []
    for (let i = 0; i < depth; i++) parts.push(r() < 0.15 ? `${pick(DIRS)}-${Math.floor(r() * 9)}` : pick(DIRS))
    out.add(join(...parts, r() < 0.7 ? pick(NAMES) : `${pick(NAMES).replace('.', `${Math.floor(r() * 99)}.`)}`))
  }
  return [...out]
}

const QUERIES = ['r', 're', 'rea', 'readme', 'READ', 'Readme', 'rm', 'file-index', 'fileindex', 'readme.md', 'README.md', '"readme"',
  'x', 'a b', 'src/x', 'src\\x', 'reader.ts', 'zzz', 'ead', 'dme', 'fi', 'ma', 'ru', 'ram', 'ex', 'json', 'ts', 'xr']

/** The answer without any pruning: top() over every candidate with VS Code's comparator. */
function unpruned(results: FileEntry[], q: string, max: number): FileEntry[] {
  const query = prepareQuery(q)
  const cache: FuzzyScorerCache = Object.create(null)
  return top(results, (a, b) => compareItemsByFuzzyScore(a, b, query, true, relAccessor, cache), max)
}

test('labelTiers: the pruned top N equals the unpruned one, same items in the same order', () => {
  // Which tier boundary each case cut at, from the scorer's own scores: every shape must be exercised.
  const shapes = { prefixOnly: 0, prefixAndLabel: 0, labelOnly: 0, everything: 0 }
  for (const [n, seed] of [[3000, 1], [8000, 7], [20000, 42]] as const) {
    const entries = paths(n, seed).map(fileEntry)
    for (const q of QUERIES) {
      const results = new SearchCache<FileEntry>().getResultsFromCache(q, entries)
      for (const max of [100, 512]) {
        const query = prepareQuery(q)
        if (labelTiers(results, query, max, relAccessor) && results.length > max) {
          const cache: FuzzyScorerCache = Object.create(null)
          const scores = results.map(e => scoreItemFuzzy(e, query, true, relAccessor, cache).score)
          const prefix = scores.filter(x => x > 1 << 17).length
          const label = scores.filter(x => x > 1 << 16 && x < 1 << 17).length
          if (prefix >= max) shapes.prefixOnly++
          else if (prefix > 0) shapes.prefixAndLabel++
          else if (label >= max) shapes.labelOnly++
        } else if (results.length > max) shapes.everything++
        const got = new SearchCache<FileEntry>().sortResults(results, q, max, relAccessor).map(e => e.rel)
        const want = unpruned(results, q, max).map(e => e.rel)
        assert.deepEqual(got, want, `query ${JSON.stringify(q)}, ${n} paths, max ${max}, ${results.length} candidates`)
      }
    }
  }
  for (const [shape, count] of Object.entries(shapes)) assert.ok(count >= 3, `${shape}: ${count} cases (${JSON.stringify(shapes)})`)
})

test('labelTiers: other query shapes are scored whole', () => {
  const entries = paths(3000, 3).map(fileEntry)
  for (const q of ['a b', 'src/x', 'src\\x', 'readme md', 'x'.repeat(201)]) {
    assert.equal(labelTiers(entries, prepareQuery(q), 100, relAccessor), undefined, JSON.stringify(q.slice(0, 20)))
  }
  // fewer label matches than N: every tier goes to top()
  const few = ['a/b/r/x.ts', 'a/b/c/r.ts', 'r/r/r/q.ts'].map(fileEntry)
  assert.equal(labelTiers(few, prepareQuery('r'), 2, relAccessor), undefined)
})

test('shards in two rounds: the tops above the floor of the summed counts merge into the one-round answer', () => {
  // The floor must cut where a slice alone would not: fewer label matches per slice than N, enough across the slices.
  // The reference is the merge of the shards' tops without a floor (the answer before the two rounds).
  let cutByTheSum = 0
  for (const [n, seed, shards, opts] of [[8000, 7, 2, {}], [12000, 42, 4, { fresh: true }]] as const) {
    const rels = paths(n, seed)
    const parts = slices(rels, shards).map(r => new Shard(r))
    const plain = slices(rels, shards).map(r => new Shard(r))
    for (const max of [100, 512]) {
      for (const q of QUERIES) {
        const floor = floorOf(parts.map(p => p.count(q, max, opts)), max)
        const local = parts.map(p => (p as unknown as { counted: { marks?: { prefix: number; labels: number } } }).counted.marks)
        if (floor > 0 && local.some(m => m && m.prefix + m.labels < max)) cutByTheSum++
        const merged = rankFiles([], q, max, undefined, parts.flatMap(p => p.top(q, max, opts, floor).rels).map(fileEntry)).best.map(b => b.entry.rel)
        const want = rankFiles([], q, max, undefined, plain.flatMap(p => p.top(q, max, opts).rels).map(fileEntry)).best.map(b => b.entry.rel)
        assert.deepEqual(merged, want, `${shards} shards, max ${max}, ${JSON.stringify(opts)}, ${JSON.stringify(q)}`)
      }
    }
  }
  assert.ok(cutByTheSum >= 8, `floors cut by the sum only: ${cutByTheSum}`)
})

test('shards in two rounds: a top without its count (or for another query) filters and answers by itself', () => {
  const entries = paths(8000, 5).map(fileEntry)
  const [a, b] = slices(entries.map(e => e.rel), 2).map(r => new Shard(r))
  a!.count('rea', 100)
  b!.count('rea', 100)
  const [c, d] = slices(entries.map(e => e.rel), 2).map(r => new Shard(r))
  assert.deepEqual(a!.top('readme', 100).rels, c!.top('readme', 100).rels)
  assert.deepEqual(b!.top('readme', 100).rels, d!.top('readme', 100).rels)
})
