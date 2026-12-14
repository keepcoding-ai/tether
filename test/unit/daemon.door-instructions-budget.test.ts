// The `instructions` of the `tether` MCP server are cut by Claude Code at DOOR_INSTRUCTIONS_MAX characters. The core's text
// and one summary line per extension must always arrive; the details of each extension follow only while they fit, whole.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'
import { ASK_INSTRUCTIONS, ASK_SUMMARY } from '../../src/daemon/ask.ts'
import { DOOR_INSTRUCTIONS, DOOR_INSTRUCTIONS_MAX, doorInstructions } from '../../src/daemon/door/mcp.ts'
import { INSTRUCTIONS as BOARDS, SUMMARY as BOARDS_SUMMARY } from '../../extensions/boards/daemon/verbs.ts'
import { INSTRUCTIONS as CHANNELS, SUMMARY as CHANNELS_SUMMARY } from '../../extensions/channels/daemon/verbs.ts'
import { INSTRUCTIONS as EFFORTS, SUMMARY as EFFORTS_SUMMARY } from '../../extensions/efforts/daemon/verbs.ts'
import { INSTRUCTIONS as FOR_AGENTS, SUMMARY as FOR_AGENTS_SUMMARY } from '../../extensions/for-agents/daemon/verbs.ts'
import { INSTRUCTIONS as ISSUES, SUMMARY as ISSUES_SUMMARY } from '../../extensions/issues/daemon/verbs.ts'
import { INSTRUCTIONS as PAUSE, SUMMARY as PAUSE_SUMMARY } from '../../extensions/pause/daemon.ts'

type P = { ext: string; texts: string[]; summary?: string }
// The real registration order of the extensions that pass instructions to the door.
const REAL: P[] = [
  { ext: 'core', texts: [ASK_INSTRUCTIONS], summary: ASK_SUMMARY },
  { ext: 'for-agents', texts: [FOR_AGENTS], summary: FOR_AGENTS_SUMMARY },
  { ext: 'channels', texts: [CHANNELS], summary: CHANNELS_SUMMARY },
  { ext: 'issues', texts: [ISSUES], summary: ISSUES_SUMMARY },
  { ext: 'boards', texts: [BOARDS], summary: BOARDS_SUMMARY },
  { ext: 'efforts', texts: [EFFORTS], summary: EFFORTS_SUMMARY },
  { ext: 'pause', texts: [PAUSE], summary: PAUSE_SUMMARY },
]

const summaryLine = (p: P): string => `[${p.ext}] ${p.summary}`

function assertSummariesFirst(text: string, ps: readonly P[]): void {
  const firstDetail = text.search(/\n\[[a-z-]+\]\n/)
  for (const p of ps) {
    const at = text.indexOf(summaryLine(p))
    assert.ok(at >= 0, `summary of ${p.ext} is missing`)
    assert.ok(firstDetail < 0 || at + summaryLine(p).length <= firstDetail, `summary of ${p.ext} comes after a detail`)
  }
}

describe('door instructions budget', () => {
  test('all the real extensions on: within the limit, every summary whole and before any detail', () => {
    const text = doorInstructions(REAL)
    assert.ok(text.length <= DOOR_INSTRUCTIONS_MAX, `${text.length} > ${DOOR_INSTRUCTIONS_MAX}`)
    assert.ok(text.startsWith(DOOR_INSTRUCTIONS))
    for (const p of REAL) assert.ok(p.summary && p.summary.length <= 200, `${p.ext}: summary missing or over 200 chars`)
    assertSummariesFirst(text, REAL)
  })

  test('every extension that registers instructions is in this test (a new one needs a summary)', () => {
    const root = fileURLToPath(new URL('../../extensions/', import.meta.url))
    const found = new Set<string>()
    const walk = (dir: string, ext: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (name === 'node_modules' || name === 'vendor') continue
        if (statSync(path).isDirectory()) { if (ext !== '' && !dir.includes('renderer')) walk(path, ext); continue }
        if (/\.ts$/.test(name) && readFileSync(path, 'utf8').includes('verbs.instructions(')) found.add(ext)
      }
    }
    for (const ext of readdirSync(root)) {
      const dir = join(root, ext)
      if (!statSync(dir).isDirectory()) continue
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) { if (name === 'daemon') walk(path, ext) }
        else if (/^daemon.*\.ts$/.test(name) && readFileSync(path, 'utf8').includes('verbs.instructions(')) found.add(ext)
      }
    }
    const known = new Set(REAL.map((p) => p.ext))
    for (const ext of found) assert.ok(known.has(ext), `extension ${ext} passes instructions to the door: add it to REAL with its SUMMARY`)
  })

  test('a fictitious extension with a huge text neither breaks the limit nor drops the other summaries', () => {
    const huge: P = { ext: 'huge', texts: ['x'.repeat(20000)], summary: 'A huge extension; read the verbs.' }
    const text = doorInstructions([...REAL.slice(0, 3), huge, ...REAL.slice(3)])
    assert.ok(text.length <= DOOR_INSTRUCTIONS_MAX)
    assertSummariesFirst(text, [...REAL, huge])
    assert.ok(!text.includes('xxxx'))
  })

  test('details are kept whole or omitted whole, in registration order', () => {
    const a: P = { ext: 'a', texts: ['A1 ' + 'a'.repeat(1000)], summary: 'sa' }
    const b: P = { ext: 'b', texts: ['B1 ' + 'b'.repeat(5000)], summary: 'sb' }
    const c: P = { ext: 'c', texts: ['C1 short'], summary: 'sc' }
    const text = doorInstructions([a, b, c])
    assert.ok(text.includes(a.texts[0]!) && text.includes('C1 short') && !text.includes('B1'))
    assert.ok(text.indexOf('A1') < text.indexOf('C1'))
  })

  test('without a summary, the first sentence of the text is used (200 chars at most)', () => {
    const text = doorInstructions([{ ext: 'x', texts: ['First sentence here. And the second.'] }])
    assert.ok(text.includes('[x] First sentence here.'))
  })
})
