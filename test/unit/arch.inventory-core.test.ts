// Ratchet: the numbered sections of the core's inventory describe the core only and never name an extension. It is in two files with
// the same sections: extensions/skills/library/tether-dev/references/core.md (what each piece is and its API, shipped with the app)
// and .claude/skills/tether-core/references/mapa-do-nucleo.md (where each piece lives, for whoever has the source).
// The "Fora do núcleo" section is free. Extension ids are the folder names under extensions/.
// A line is a violation when it (1) has an `extensions/<id>` path with a real id, (2) has a backticked token equal to an id,
// or (3) has a loose word equal to a "distinctive" id (every id not in ORDINARY_WORDS, so a new extension is distinctive by default).
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const DOCS = {
  'core.md': join(ROOT, 'extensions', 'skills', 'library', 'tether-dev', 'references', 'core.md'),
  'mapa-do-nucleo.md': join(ROOT, '.claude', 'skills', 'tether-core', 'references', 'mapa-do-nucleo.md'),
}
const FREE_HEADING = /^## Fora do núcleo\b/
const NUMBERED_HEADING = /^## \d+\./

/** Ids that are also ordinary words and appear legitimately in the core text. */
const ORDINARY_WORDS = new Set([
  'browser', 'channels', 'context', 'search', 'note', 'pause', 'remote', 'sync', 'explorer', 'boards', 'issues',
  'efforts', 'skills', 'processes', 'regency', 'computer', 'claude', 'codex', 'soul', 'hands',
])

/** Line text fragment -> why it is legitimate. Keep empty unless something legitimate fails. */
const ALLOWED: Readonly<Record<string, string>> = {}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function extensionIds(root: string): string[] {
  return readdirSync(join(root, 'extensions'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
}

/** Why a line violates the rule, or null. */
function violation(line: string, ids: readonly string[]): string | null {
  for (const [fragment] of Object.entries(ALLOWED)) if (line.includes(fragment)) return null
  const all = ids.map(escapeRe).join('|')
  const pathHit = new RegExp(`extensions/(${all})\\b`).exec(line)
  if (pathHit) return `path extensions/${pathHit[1]}`
  const ticks = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]!)
  const tickHit = ticks.find((t) => ids.includes(t) && !ORDINARY_WORDS.has(t))
  if (tickHit) return `backticked id \`${tickHit}\``
  const distinctive = ids.filter((id) => !ORDINARY_WORDS.has(id))
  if (distinctive.length > 0) {
    const wordHit = new RegExp(`\\b(${distinctive.map(escapeRe).join('|')})\\b`, 'i').exec(line)
    if (wordHit) return `word "${wordHit[1]}"`
  }
  return null
}

function numberedLines(text: string): { n: number; line: string }[] {
  const out: { n: number; line: string }[] = []
  let inside = false
  text.split(/\r?\n/).forEach((line, i) => {
    if (FREE_HEADING.test(line)) inside = false
    else if (NUMBERED_HEADING.test(line)) inside = true
    if (inside) out.push({ n: i + 1, line })
  })
  return out
}

test('the map has the sections of core.md, with the same numbers and titles', () => {
  const headings = (path: string): string[] => readFileSync(path, 'utf8').split(/\r?\n/).filter(l => NUMBERED_HEADING.test(l))
  assert.deepEqual(headings(DOCS['mapa-do-nucleo.md']), headings(DOCS['core.md']))
})

test('the detector catches extension mentions', () => {
  const ids = ['hermes', 'opencode', 'codewhale', 'claude', 'browser']
  assert.ok(violation('veja `extensions/hermes/daemon.ts`', ids))
  assert.ok(violation('o motor OpenCode', ids))
  assert.ok(violation('use `codewhale` aqui', ids))
})

test('the detector accepts core wording', () => {
  const ids = ['hermes', 'opencode', 'claude', 'browser']
  assert.equal(violation('cada extensão mora em `extensions/<id>/`', ids), null)
  assert.equal(violation('o contrato fica em `extensions/types.ts`', ids), null)
  assert.equal(violation('Claude Code e o browser comum', ids), null)
  assert.equal(violation('escopo `note` e `context`', [...ids, 'note', 'context']), null)
  assert.ok(violation('escopo `hermes`', ids))
})

for (const [name, path] of Object.entries(DOCS)) test(`${name}: the numbered sections name no extension`, () => {
  const text = readFileSync(path, 'utf8')
  const lines = numberedLines(text)
  const headings = lines.filter((l) => NUMBERED_HEADING.test(l.line))
  assert.ok(headings.length >= 20, `expected >= 20 numbered sections, read ${headings.length}`)
  assert.ok(text.split(/\r?\n/).some((l) => FREE_HEADING.test(l)), 'the "Fora do núcleo" section must exist')
  const ids = extensionIds(ROOT)
  const found = lines.flatMap(({ n, line }) => {
    const why = violation(line, ids)
    return why ? [`${name}:${n} (${why}): ${line.trim()}`] : []
  })
  assert.deepEqual(found, [], `the core names extensions:\n${found.join('\n')}`)
})
