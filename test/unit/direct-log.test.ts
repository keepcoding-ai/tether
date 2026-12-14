// The Direto log (src/agents/direct-log.ts): an agent's transcript read as chat events, newest page first, walking back
// by cursor. Fixtures under test/fixtures/direct-log/ follow the real shapes of Claude Code and Codex transcripts with
// placeholder content.
import assert from 'node:assert/strict'
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readDirectLog, type DirectEvent } from '../../src/agents/direct-log.ts'

const FIX = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', 'fixtures', 'direct-log')
const CLAUDE = join(FIX, 'claude.jsonl')
const CODEX = join(FIX, 'codex.jsonl')
const GARBAGE = join(FIX, 'garbage.jsonl')

let dir: string
before(() => { dir = mkdtempSync(join(tmpdir(), 'tether-direct-log-')) })
after(() => { rmSync(dir, { recursive: true, force: true }) })

const brief = (evs: DirectEvent[]): string[] => evs.map((e) => `${e.kind}: ${e.text}`)

/** Every page, oldest page first, and how many calls it took. */
async function walk(file: string, engine: string, limit: number, chunk?: number): Promise<{ events: DirectEvent[]; pages: number }> {
  const pages: DirectEvent[][] = []
  let cursor: string | null | undefined
  do {
    const p = await readDirectLog(file, engine, { cursor, limit, ...(chunk ? { chunk } : {}) })
    pages.push(p.events)
    assert.ok(p.cursor === null || Number(p.cursor) < Number(cursor ?? Infinity), 'the cursor always moves back')
    cursor = p.cursor
  } while (cursor)
  return { events: pages.reverse().flat(), pages: pages.length }
}

describe('Claude transcript', () => {
  test('person, agent, activities and asks; noise left out', async () => {
    const p = await readDirectLog(CLAUDE, 'claude', { limit: 100 })
    assert.equal(p.degraded, false)
    assert.equal(p.cursor, null)
    assert.deepEqual(brief(p.events), [
      'me: /model opus',
      'activity: Saída do comando: Set model to opus',
      'me: lê o README e roda os testes',
      'agent: Vou ler o README primeiro.',
      'activity: Leu C:\\proj\\README.md',
      'activity: Rodou: npm test',
      'activity: Falhou: Exit code 1 2 failing',
      'ask: Conserto os 2 testes agora?',
      'activity: Usou tether: channels_say',
      'activity: Conversa compactada',
      'me: olha esse print [imagem]',
      'agent: Vi o print: o botão está cortado.',
    ])
  })

  test('ids come from the line uuid, times from the line, detail keeps the long form', async () => {
    const { events } = await readDirectLog(CLAUDE, 'claude', { limit: 100 })
    const byText = (t: string): DirectEvent => events.find((e) => e.text === t)!
    assert.equal(byText('me: lê o README e roda os testes'.slice(4)).id, 'u-04')
    assert.equal(byText('me: lê o README e roda os testes'.slice(4)).at, '2026-12-01T10:01:00.000Z')
    assert.equal(byText('Vou ler o README primeiro.').id, 'a-02#0')
    assert.equal(byText('Leu C:\\proj\\README.md').id, 'a-02#1')
    assert.equal(byText('Rodou: npm test').detail, 'Roda os testes\nnpm test\necho fim')
    assert.equal(byText('Conserto os 2 testes agora?').detail, '- Sim\n- Depois')
    assert.equal(new Set(events.map((e) => e.id)).size, events.length)
  })
})

describe('Codex rollout', () => {
  test('messages and tool calls; harness, outputs, polling and repeats left out', async () => {
    const p = await readDirectLog(CODEX, 'codex', { limit: 100 })
    assert.equal(p.degraded, false)
    assert.deepEqual(brief(p.events), [
      'me: lista os arquivos e corrige o typo',
      'agent: Vou listar os arquivos.',
      'activity: Rodou: Get-ChildItem -Name',
      'activity: Rodou: git status --short',
      'ask: Pede permissão para rodar npm install',
      'activity: Editou src/a.ts',
      'agent: Corrigi o typo em src/a.ts.',
      'activity: Conversa compactada',
      'activity: Interrompido',
    ])
    assert.equal(p.events[0]!.id, 'msg_u1')
    assert.equal(p.events[0]!.at, '2026-12-02T09:00:04.000Z')
    assert.equal(p.events[4]!.detail, 'precisa de rede\nnpm install')
  })
})

describe('pagination', () => {
  for (const [name, file, engine] of [['claude', CLAUDE, 'claude'], ['codex', CODEX, 'codex']] as const) {
    test(`${name}: newest page first, the cursor walks back to the start, nothing lost or repeated`, async () => {
      const all = (await readDirectLog(file, engine, { limit: 1000 })).events
      const first = await readDirectLog(file, engine, { limit: 3 })
      assert.deepEqual(first.events, all.slice(-3), 'the first page is the newest, in chronological order')
      assert.ok(first.cursor)
      for (const chunk of [undefined, 64, 17]) {
        const { events, pages } = await walk(file, engine, 2, chunk)
        assert.deepEqual(events, all, `chunk ${chunk ?? 'default'}`)
        assert.ok(pages >= Math.ceil(all.length / 3))
      }
    })
  }

  test('a cursor past the end or not a number reads from the end', async () => {
    const all = (await readDirectLog(CODEX, 'codex', { limit: 2 })).events
    assert.deepEqual((await readDirectLog(CODEX, 'codex', { limit: 2, cursor: '999999999' })).events, all)
    assert.deepEqual((await readDirectLog(CODEX, 'codex', { limit: 2, cursor: 'x' })).events, all)
    assert.deepEqual(await readDirectLog(CODEX, 'codex', { limit: 2, cursor: '0' }), { events: [], cursor: null, degraded: false })
  })

  test('a line over maxLine is skipped without stopping the walk', async () => {
    const f = join(dir, 'big.jsonl')
    copyFileSync(CLAUDE, f)
    const huge = { parentUuid: null, type: 'assistant', uuid: 'big', message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(5000) }] } }
    appendFileSync(f, `${JSON.stringify(huge)}\n`)
    appendFileSync(f, `${JSON.stringify({ type: 'user', uuid: 'last', message: { role: 'user', content: 'depois' } })}\n`)
    const p = await readDirectLog(f, 'claude', { limit: 100, chunk: 256, maxLine: 1000 })
    assert.equal(p.events.at(-1)!.text, 'depois')
    assert.ok(!p.events.some((e) => e.id === 'big'))
    assert.equal(p.events.length, 13)
  })

  test('the scan budget ends a page early with a cursor that still moves back', async () => {
    const { events: all } = await walk(CLAUDE, 'claude', 1000)
    const pages: DirectEvent[][] = []
    let cursor: string | null | undefined
    do {
      const p = await readDirectLog(CLAUDE, 'claude', { cursor, limit: 1000, chunk: 128, scanBudget: 512 })
      pages.push(p.events)
      cursor = p.cursor
    } while (cursor)
    assert.ok(pages.length > 1)
    assert.deepEqual(pages.reverse().flat(), all)
  })
})

describe('tolerance', () => {
  test('garbage lines are skipped, an unknown tool is told by name, the line being written waits', async () => {
    const p = await readDirectLog(GARBAGE, 'claude', { limit: 100 })
    assert.deepEqual(brief(p.events), ['me: primeira', 'activity: Usou FerramentaNova', 'agent: segunda'])
  })

  test('a missing file is empty', async () => {
    assert.deepEqual(await readDirectLog(join(dir, 'nao-existe.jsonl'), 'claude', { limit: 10 }), { events: [], cursor: null, degraded: false })
  })

  test('an empty file and a file with no whole line are empty', async () => {
    const empty = join(dir, 'empty.jsonl')
    writeFileSync(empty, '')
    assert.deepEqual(await readDirectLog(empty, 'codex', {}), { events: [], cursor: null, degraded: false })
    const partial = join(dir, 'partial.jsonl')
    writeFileSync(partial, '{"type":"user","uuid":"p","message":{"role":"user","content":"meio')
    assert.deepEqual(await readDirectLog(partial, 'claude', {}), { events: [], cursor: null, degraded: false })
  })

  test('CRLF line ends read the same', async () => {
    const f = join(dir, 'crlf.jsonl')
    writeFileSync(f, readFileSync(CODEX, 'utf8').replace(/\r?\n/g, '\r\n'))
    const noOffsets = (evs: DirectEvent[]): DirectEvent[] => evs.map((e) => ({ ...e, id: e.id.startsWith('@') ? '@' : e.id }))
    const crlf = (await readDirectLog(f, 'codex', { limit: 100 })).events
    assert.deepEqual(noOffsets(crlf), noOffsets((await readDirectLog(CODEX, 'codex', { limit: 100 })).events), 'only offset ids move')
  })

  test('an engine without a parser is degraded', async () => {
    assert.deepEqual(await readDirectLog(CLAUDE, 'soul', {}), { events: [], cursor: null, degraded: true })
    assert.deepEqual(await readDirectLog(CLAUDE, 'toString', {}), { events: [], cursor: null, degraded: true })
  })
})
