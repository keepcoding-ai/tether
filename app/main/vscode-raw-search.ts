/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Port of the search-session cache and the top-N selection VS Code's Quick Open uses for files.
// Origin: https://github.com/microsoft/vscode, commit 7faf984945fefaceb533ca1d851697a2e72e4e68 (the scorer's commit)
//   src/vs/workbench/services/search/node/rawSearchService.ts
//       class Cache (resultsToSearchCache + scorerCache), getOrCreateCache / clearCache, getResultsFromCache
//       (a query that starts with a cached one is filtered from that row with isFilePatternMatch), sortResults
//       (compareItemsByFuzzyScore as the comparator of a top-N selection, maxResults as N)
//   src/vs/workbench/services/search/common/search.ts      isFilePatternMatch (fuzzy branch)
//   src/vs/base/common/arrays.ts                            top, topStep
//   src/vs/base/common/arraysFind.ts                        findFirstIdxMonotonousOrArrLen
// The model is VS Code's: the list is read when the box opens (the session), every keystroke is answered from it
// and from the rows of the earlier keystrokes, and the cache is dropped when the box closes (clearCache).
// Changes, only what this project needs:
//   - synchronous (`topAsync`'s yields to the event loop are dropped: this runs in a dedicated worker thread);
//   - the file match is `{ rel }` (path relative to the root) instead of IRawFileMatch;
//   - a row is stored for every query that was answered, and the longest cached query that prefixes the new one is
//     used (VS Code stores only the row of the search that read the folder, which its first-match loop then always
//     finds); the result is the same set of candidates, narrower;
//   - a quoted query (exact match) never uses a row: its candidates are not a subset of the previous query's;
//   - the candidates of a multi-word query are filtered per word (the scorer accepts the words in any order);
//   - sortResults hands top() only the label tiers that can reach the top N (labelTiers): same result, fewer full scores; a shard
//     (app/main/file-index-shard.ts) passes the floor the summed tiers of every slice reach (minFloor).
import { fuzzyContains, type FuzzyScorerCache, type IItemAccessor, type IPreparedQuery, prepareQuery, compareItemsByFuzzyScore, scoreFuzzy, matchesPrefix, equalsIgnoreCase, isLinux } from '../shared/vscode-fuzzy-scorer.ts'
import { sep } from 'node:path'

// ---------- arraysFind.ts ----------

export function findFirstIdxMonotonousOrArrLen<T>(array: readonly T[], predicate: (item: T) => boolean, startIdx = 0, endIdxEx = array.length): number {
  let i = startIdx
  let j = endIdxEx
  while (i < j) {
    const k = Math.floor((i + j) / 2)
    if (predicate(array[k]!)) {
      j = k
    } else {
      i = k + 1
    }
  }
  return i
}

// ---------- arrays.ts ----------

/**
 * Returns the top N elements from the array.
 * Faster than sorting the entire array when the array is a lot larger than N.
 */
export function top<T>(array: ReadonlyArray<T>, compare: (a: T, b: T) => number, n: number): T[] {
  if (n === 0) {
    return []
  }
  const result = array.slice(0, n).sort(compare)
  topStep(array, compare, result, n, array.length)
  return result
}

function topStep<T>(array: ReadonlyArray<T>, compare: (a: T, b: T) => number, result: T[], i: number, m: number): void {
  for (const n = result.length; i < m; i++) {
    const element = array[i]!
    if (compare(element, result[n - 1]!) < 0) {
      result.pop()
      const j = findFirstIdxMonotonousOrArrLen(result, e => compare(element, e) < 0)
      result.splice(j, 0, element)
    }
  }
}

// ---------- rawSearchService.ts ----------

/** The part of a file match the cache needs. */
export interface RawFileMatch { rel: string }

/** search.ts isFilePatternMatch, fuzzy branch: the path contains the (normalized, lowercase) pattern as a subsequence. */
export function isFilePatternMatch(candidate: RawFileMatch, filePatternToUse: string): boolean {
  return fuzzyContains(candidate.rel, filePatternToUse)
}

/** rawSearchService.ts `Cache`: the rows by search value, and the scorer's cache, for one search session (one cacheKey). */
export class SearchCache<T extends RawFileMatch> {
  resultsToSearchCache = new Map<string, T[]>()
  scorerCache: FuzzyScorerCache = Object.create(null)

  /** getResultsFromCache: the candidates for `searchValue`, filtered from the best cached row (or from `all`). */
  getResultsFromCache(searchValue: string, all: readonly T[]): T[] {
    const hasPathSep = searchValue.indexOf(sep) >= 0
    let cached: readonly T[] = all
    if (!searchValue.includes('"')) {
      let bestLen = -1
      for (const [previousSearch, row] of this.resultsToSearchCache) {
        // If we narrow down, we might be able to reuse the cached results
        if (!searchValue.startsWith(previousSearch) || previousSearch.length <= bestLen || previousSearch.includes('"')) continue
        if (hasPathSep && previousSearch.indexOf(sep) < 0 && previousSearch !== '') continue // a path character widens the search: require it in the previous search too
        cached = row
        bestLen = previousSearch.length
      }
    }
    // Pattern match on results
    const prepared = prepareQuery(searchValue)
    const pieces = (prepared.values ?? [prepared]).map(p => p.normalizedLowercase)
    const results: T[] = []
    for (const entry of cached) {
      if (pieces.every(p => isFilePatternMatch(entry, p))) results.push(entry)
    }
    return results
  }

  put(searchValue: string, results: T[]): void {
    this.resultsToSearchCache.set(searchValue, results)
  }


  /**
   * sortResults: the first `maxResults` of `results` in the order of the scorer's comparator (a top-N selection).
   * `minFloor` and `marks` come from a shard (app/main/file-index-shard.ts): the lowest tier the whole list's top N reaches,
   * and the tiers already computed for `results`.
   */
  sortResults(results: T[], searchValue: string, maxResults: number, accessor: IItemAccessor<T>, minFloor: TierFloor = 0, marks?: LabelTierMarks): T[] {
    // we use the same compare function that is used later when showing the results using fuzzy scoring
    // this is very important because we are also limiting the number of results by config.maxResults
    // and as such we want the top items to be included in this result set if the number of items
    // exceeds config.maxResults.
    const query = prepareQuery(searchValue)
    const compare = (matchA: T, matchB: T) => compareItemsByFuzzyScore(matchA, matchB, query, true, accessor, this.scorerCache)
    return top(labelTiers(results, query, maxResults, accessor, minFloor, marks) ?? results, compare, maxResults)
  }
}

// ---------- label tiers (not in VS Code) ----------

/**
 * Longest single-piece query for which the tiers below are provably separated. A label match scores
 * LABEL_SCORE_THRESHOLD (1 << 16) + scoreFuzzy(label), a label prefix match LABEL_PREFIX_SCORE_THRESHOLD (1 << 17) + boost
 * + scoreFuzzy(label), a path-only match scoreFuzzy(description + sep + label). scoreFuzzy gives the i-th query character
 * (0-based) at most 1 (match) + 3i + 9 (run) + 1 (case) + 8 (start of word), so a query of L characters scores at most
 * 19L + 1.5L(L - 1), which stays below 1 << 16 up to L = 202.
 */
const MAX_TIERED_QUERY_LENGTH = 200

/** A candidate's label tier: 2 = path identity or label prefix match, 1 = other label match, 0 = path-only. */
export type TierFloor = 0 | 1 | 2

/**
 * The tiers of a candidate list, index by index, and how many sit in the top two. `labels` is counted only while
 * `prefix` is below the N they were computed for (otherwise the top tier alone fills the top N).
 */
export interface LabelTierMarks { tiers: Uint8Array; prefix: number; labels: number }

/** The lowest tier the top `maxResults` reaches when `prefix` candidates sit in tier 2 and `labels` in tier 1. */
export function tierFloor(prefix: number, labels: number, maxResults: number): TierFloor {
  return prefix >= maxResults ? 2 : prefix + labels >= maxResults ? 1 : 0
}

// A candidate with a label that is not in the top tier, while the label matches were not looked at.
const UNDECIDED = 3

/**
 * The candidates that can reach the top `maxResults` of compareItemsByFuzzyScore, in their original order, or undefined
 * when every candidate must be scored. For a single-piece query without a path separator (preferLabelMatches in
 * doScoreItemFuzzySingle) the comparator orders by tier first, strictly: 2 = path identity or label prefix match
 * (score > 1 << 17), 1 = other label match (1 << 16 < score < 1 << 17), 0 = path-only match (score < 1 << 16). The tiers
 * are computed with the scorer's own label test (scoreFuzzy on the label, matchesPrefix), which is cheap: the label is
 * the basename. Tiers are kept from the top down until they hold `maxResults`; the rest can never enter the top N, and
 * since top() keeps the stable order of the input among ties, dropping them changes neither the items nor their order.
 * `minFloor`: the caller knows that the top N of a larger list holding `results` lies at that tier or above (a shard
 * whose slice has too few label matches, when the slices together have enough).
 */
export function labelTiers<T>(results: readonly T[], query: IPreparedQuery, maxResults: number, accessor: IItemAccessor<T>, minFloor: TierFloor = 0, marks?: LabelTierMarks): T[] | undefined {
  if (results.length <= maxResults) return undefined
  const m = marks ?? labelTierMarks(results, query, maxResults, accessor)
  if (!m) return undefined
  const floor = Math.max(tierFloor(m.prefix, m.labels, maxResults), minFloor)
  if (floor === 0) return undefined
  const kept: T[] = []
  for (let i = 0; i < results.length; i++) if (m.tiers[i] !== UNDECIDED && m.tiers[i]! >= floor) kept.push(results[i]!)
  return kept
}

/** The label tiers of `results` (see labelTiers), or undefined for the query shapes that are scored whole. */
export function labelTierMarks<T>(results: readonly T[], query: IPreparedQuery, maxResults: number, accessor: IItemAccessor<T>): LabelTierMarks | undefined {
  const q = query.normalized
  if (!q || (query.values && query.values.length > 1) || query.containsPathSeparator) return undefined
  // scoreFuzzy indexes the lowercase query by the original's positions: a query whose length changes when lowered is left alone.
  if (q.length > MAX_TIERED_QUERY_LENGTH || query.normalizedLowercase.length !== q.length) return undefined
  const contiguous = query.expectContiguousMatch // sortResults scores with allowNonContiguousMatches = true
  const label = (l: string): boolean => !!scoreFuzzy(l, q, query.normalizedLowercase, !contiguous)[0]
  const tiers = new Uint8Array(results.length)
  let prefix = 0
  for (let i = 0; i < results.length; i++) {
    const item = results[i]!
    const l = accessor.getItemLabel(item)
    if (!l) continue // scoreItemFuzzy: no label, no score
    const path = accessor.getItemPath(item)
    if ((path && (isLinux ? query.pathNormalized === path : equalsIgnoreCase(query.pathNormalized, path))) // PATH_IDENTITY_SCORE
      || (matchesPrefix(q, l) && label(l))) {
      tiers[i] = 2
      prefix++
    } else {
      tiers[i] = UNDECIDED
    }
  }
  // The other label matches are needed only when the top tier holds fewer than N. fuzzyContains is a necessary condition
  // for a label score (the query has no path separator, the only characters considerAsEqual pairs beyond equality) and
  // far cheaper than scoreFuzzy.
  let labels = 0
  if (prefix < maxResults) {
    for (let i = 0; i < results.length; i++) {
      if (tiers[i] !== UNDECIDED) continue
      const l = accessor.getItemLabel(results[i]!)!
      if (fuzzyContains(l, q) && label(l)) {
        tiers[i] = 1
        labels++
      } else {
        tiers[i] = 0
      }
    }
  }
  return { tiers, prefix, labels }
}
