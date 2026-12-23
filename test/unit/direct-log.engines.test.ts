// The Direto log beyond the first two parsers (src/agents/direct-log*.ts, src/agents/soul.ts): the turn's boundaries, a
// message of the agent written over several lines read as one (in a page, across pages and in the tail), what the person
// attached, prompts that arrive in the middle of a turn, and where an in-process soul keeps a session. Fixtures under
// test/fixtures/direct-log/ follow the real shapes with placeholder content.
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DETAIL_MAX } from '../../src/agents/direct-log-parse.ts'
import { claudeLine } from '../../src/agents/direct-log-claude.ts'
import { POS_PER_LINE, readDirectLog, readDirectTail, type DirectCarry, type DirectEvent } from '../../src/agents/direct-log.ts'
import { findSoulTranscript, SOUL_REMOTE_FORMAT, soulAdapter } from '../../src/agents/soul.ts'

const FIX = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', 'fixtures', 'direct-log')
const TURNS = join(FIX, 'claude-turns.jsonl')
const SOUL = join(FIX, 'soul-session.jsonl')
const CODEX = join(FIX, 'codex-turns.jsonl')
const SID = '00000000-0000-4000-8000-000000000000'

let dir: string
before(() => { dir = mkdtempSync(join(tmpdir(), 'tether-direct-engines-')) })
after(() => { rmSync(dir, { recursive: true, force: true }) })

/** `[turn] kind: text`, the turn mark only where the event has one. */
const told = (evs: DirectEvent[]): string[] => evs.map((e) => `${e.turn ? `[${e.turn}] ` : ''}${e.kind}: ${e.text}`)

async function walk(file: string, engine: string, limit: number, chunk?: number): Promise<DirectEvent[]> {
  const pages: DirectEvent[][] = []
  let cursor: string | null | undefined
  do {
    const p = await readDirectLog(file, engine, { cursor, limit, ...(chunk ? { chunk } : {}) })
    pages.push(p.events)
    assert.ok(p.cursor === null || Number(p.cursor) < Number(cursor ?? Infinity), 'the cursor always moves back')
    cursor = p.cursor
  } while (cursor)
  return pages.reverse().flat()
}

describe('Claude transcript: turns, pieces, origins', () => {
  test('the turn opens on what reaches an idle agent and closes on the final answer or an interruption', async () => {
    const p = await readDirectLog(TURNS, 'claude', { limit: 100 })
    assert.deepEqual(told(p.events), [
      '[start] me: arruma o build',
      'agent: Achei a causa do erro.\n\nVou pedir a um agente que confira.',
      'activity: Chamou um agente: Conferir o build',
      'activity: Mensagem de regente: segue no build, eu cuido do resto',
      'me: e roda o lint também',
      '[end] agent: Build arrumado.\n\nO lint também passou.',
      '[start] activity: Mensagem de regente: bom trabalho; agora abre o PR',
      '[end] agent: Recebido.',
      '[start] me: vê esse pdf e o print [imagem] [anexo]',
      'ask: O plano está pronto: aprova?',
      '[end] activity: Interrompido pela pessoa',
      '[start] activity: Mensagem de outra sessão: terminei a minha parte',
      '[end] agent: Anotado.',
      '[start] activity: Aviso de tarefa: O agente chamado terminou',
      '[end] agent: O agente terminou; sigo daqui.',
    ])
  })

  test('a message written over several lines is one event under the id of its first piece; `join` never leaves', async () => {
    const { events } = await readDirectLog(TURNS, 'claude', { limit: 100 })
    const first = events.find((e) => e.text.startsWith('Achei a causa'))!
    assert.equal(first.id, 'a-02')
    assert.equal(first.at, '2026-12-03T10:00:02.000Z')
    assert.equal(events.find((e) => e.text.startsWith('Build arrumado'))!.id, 'a-05')
    assert.ok(events.every((e) => !('join' in e)))
    assert.equal(new Set(events.map((e) => e.id)).size, events.length)
  })

  test('a sub-agent is one line: its inner lines, the hooks and the meta reminders stay out', async () => {
    const { events } = await readDirectLog(TURNS, 'claude', { limit: 100 })
    assert.equal(events.filter((e) => /agente chamado|resposta interna|confere o build inteiro|lembrete/.test(e.text) && e.kind !== 'activity').length, 0)
    assert.equal(events.filter((e) => e.text.startsWith('Chamou um agente')).length, 1)
  })

  test('a prompt that arrives in the middle of a turn opens none; a line that is not the person\'s is never `me`', async () => {
    const { events } = await readDirectLog(TURNS, 'claude', { limit: 100 })
    const queued = events.filter((e) => e.id.startsWith('q-'))
    assert.deepEqual(queued.map((e) => [e.kind, e.turn]), [['activity', undefined], ['me', undefined]])
    assert.deepEqual(events.filter((e) => e.kind === 'me').map((e) => e.id), ['u-01', 'q-02', 'u-05'])
    assert.equal(events.find((e) => e.id === 'u-07')!.detail, 'terminei a minha parte')
  })

  test('a page never ends in the middle of a message: every page size and chunk walks to the same events', async () => {
    const all = (await readDirectLog(TURNS, 'claude', { limit: 1000 })).events
    for (const limit of [1, 2, 3, 4, 5, 7]) {
      for (const chunk of [undefined, 64, 300]) {
        assert.deepEqual(await walk(TURNS, 'claude', limit, chunk), all, `limit ${limit}, chunk ${chunk ?? 'default'}`)
      }
    }
  })

  test('the page whose limit falls on the second piece goes back for the first, across the noise between them', async () => {
    // Newest first: a-10, u-08, a-09, u-07, u-06, a-08, u-05, a-07, u-03, then a-06 (the 10th), the second piece of msg_2.
    const p = await readDirectLog(TURNS, 'claude', { limit: 10 })
    assert.equal(p.events[0]!.id, 'a-05')
    assert.equal(p.events[0]!.text, 'Build arrumado.\n\nO lint também passou.')
    assert.equal(p.events[0]!.turn, 'end')
    assert.equal(p.events.length, 10)
    const older = await readDirectLog(TURNS, 'claude', { limit: 100, cursor: p.cursor })
    assert.equal(older.events.at(-1)!.id, 'q-02', 'the older page starts before the whole message')
  })

  test('an activity\'s detail is cut; what the agent said is kept whole', () => {
    const long = 'x'.repeat(DETAIL_MAX * 3)
    const bash = { type: 'assistant', uuid: 'a', message: { id: 'm', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Bash', input: { command: long } }] } }
    const [act] = claudeLine(JSON.stringify(bash), { offset: 0 })
    assert.equal(act!.detail!.length, DETAIL_MAX)
    assert.ok(act!.detail!.endsWith('…'))
    assert.ok(act!.text.length < 130)
    const said = { type: 'assistant', uuid: 'b', message: { id: 'm', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: long }] } }
    assert.equal(claudeLine(JSON.stringify(said), { offset: 0 })[0]!.text.length, long.length)
    const plan = { type: 'assistant', uuid: 'c', message: { id: 'm', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'ExitPlanMode', input: { plan: long } }] } }
    assert.equal(claudeLine(JSON.stringify(plan), { offset: 0 })[0]!.detail!.length, long.length, 'the plan she approves is whole')
  })
})

describe('Claude transcript: the plan', () => {
  const use = (name: string, input: Record<string, unknown>) => claudeLine(JSON.stringify({ type: 'assistant', uuid: 'a', message: { id: 'm', role: 'assistant', content: [{ type: 'tool_use', name, input }] } }), { offset: 0 })[0]!

  test('writing the plan\'s file says so, with the plan as detail; another file keeps its path', () => {
    for (const path of ['C:\\Users\\x\\.claude\\plans\\a.md', '/home/x/.claude/plans/a.md']) {
      const e = use('Write', { file_path: path, content: '# Plano' })
      assert.deepEqual([e.text, e.detail], ['Escreveu o plano', '# Plano'])
    }
    assert.equal(use('Write', { file_path: '/p/plans/a.md', content: 'x' }).text, 'Escreveu /p/plans/a.md')
  })

  test('editing the plan\'s file says so; another file keeps its path', () => {
    for (const name of ['Edit', 'MultiEdit']) {
      assert.equal(use(name, { file_path: 'C:\\Users\\x\\.claude\\plans\\a.md' }).text, 'Editou o plano')
      assert.equal(use(name, { file_path: '/p/plans/a.md' }).text, 'Editou /p/plans/a.md')
    }
  })

  test('the change asked from the chat is told as what she asked, any other error as a failure', () => {
    const result = (content: unknown, is_error = true) => claudeLine(JSON.stringify({ type: 'user', uuid: 'u', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', is_error, content }] } }), { offset: 0 })
    const asked = 'The user wants changes to the plan before approving it: use ola\ne só'
    for (const content of [asked, [{ type: 'text', text: asked }]]) {
      const [e] = result(content)
      assert.deepEqual([e!.kind, e!.text, e!.detail], ['activity', 'Mudança pedida no plano: use ola e só', 'use ola\ne só'])
    }
    assert.match(result(`Erro: ${asked}`)[0]!.text, /^Falhou: Erro: The user wants/)
    assert.deepEqual(result(asked, false), [])
  })

  test('ExitPlanMode says the plan only when its input names no plan file', () => {
    assert.equal(use('ExitPlanMode', { plan: 'p' }).detail, 'p')
    const e = use('ExitPlanMode', { plan: 'old', planFilePath: '/x/.claude/plans/a.md' })
    assert.deepEqual([e.text, e.detail], ['O plano está pronto: aprova?', undefined])
  })
})

describe('the tail of a message written in pieces', () => {
  const lines = (): string[] => readFileSync(TURNS, 'utf8').split('\n').filter(Boolean)
  const upTo = (id: string): number => lines().findIndex((l) => l.includes(`"uuid":"${id}"`))

  test('a piece that arrives later comes as the whole message under the id already sent', async () => {
    const f = join(dir, 'tail.jsonl')
    const all = lines()
    const cut = upTo('a-05') + 1
    writeFileSync(f, `${all.slice(0, cut).join('\n')}\n`)
    const start = readFileSync(f).length - Buffer.byteLength(`${all[cut - 1]}\n`)
    const t1 = await readDirectTail(f, 'claude', start)
    assert.deepEqual(told(t1.events), ['agent: Build arrumado.'])
    assert.equal(t1.events[0]!.id, 'a-05')
    assert.ok(t1.carry)
    assert.ok(!('join' in t1.events[0]!))

    // Noise only: nothing to send, the message may still grow.
    appendFileSync(f, `${all[cut]}\n`)
    const t2 = await readDirectTail(f, 'claude', t1.offset, { carry: t1.carry as DirectCarry })
    assert.deepEqual(t2.events, [])
    assert.ok(t2.carry)

    appendFileSync(f, `${all[cut + 1]}\n${all[cut + 2]}\n${all[cut + 3]}\n`)
    const t3 = await readDirectTail(f, 'claude', t2.offset, { carry: t2.carry as DirectCarry })
    assert.deepEqual(told(t3.events), ['[end] agent: Build arrumado.\n\nO lint também passou.', '[start] activity: Mensagem de regente: bom trabalho; agora abre o PR'])
    assert.equal(t3.events[0]!.id, 'a-05', 'the same id: the face replaces what it showed')
    assert.equal(t3.events[0]!.pos, t1.events[0]!.pos, 'the same pos: the carry keeps the head of the message that grows')
    assert.equal(t3.events[0]!.pos, start * POS_PER_LINE, 'the place of its first line')
    const page = (await readDirectLog(f, 'claude', { limit: 1000 })).events
    assert.equal(page.find((e) => e.id === 'a-05')!.pos, t1.events[0]!.pos, 'a page gives the joined message the same pos')
    assert.ok(t3.events[1]!.pos > t3.events[0]!.pos)
    assert.equal(t3.carry, undefined, 'an activity closed the message')
  })

  test('pieces in one read are one event; a carry that nothing goes on is not sent again', async () => {
    const all = await readDirectTail(TURNS, 'claude', 0)
    assert.deepEqual(told(all.events), told((await readDirectLog(TURNS, 'claude', { limit: 1000 })).events))
    const f = join(dir, 'tail2.jsonl')
    const ls = lines()
    writeFileSync(f, `${ls[upTo('a-07')]}\n`)
    const t1 = await readDirectTail(f, 'claude', 0)
    assert.ok(t1.carry)
    appendFileSync(f, `${ls[upTo('a-09')]}\n`)
    const t2 = await readDirectTail(f, 'claude', t1.offset, { carry: t1.carry as DirectCarry })
    assert.deepEqual(told(t2.events), ['[end] agent: Anotado.'])
  })
})

describe('Codex rollout: turns and images', () => {
  test('the person\'s message opens the turn, the final answer and the abort close it; an image is a mark', async () => {
    const p = await readDirectLog(CODEX, 'codex', { limit: 100 })
    assert.deepEqual(told(p.events), [
      '[start] me: o que tem nesse print? [imagem]',
      'agent: Vou olhar o print.',
      'activity: Usou spawn_agent',
      '[end] agent: É a tela de login, com o botão cortado.',
      '[start] me: [2 imagens]',
      'agent: Comparando as duas.',
      '[end] activity: Interrompido',
      '[start] activity: [tether canal sala] regente: segue',
      'agent: Sigo.',
    ])
    assert.deepEqual(await walk(CODEX, 'codex', 2, 128), p.events)
  })
})

describe('soul', () => {
  test('an in-process soul\'s session.jsonl reads with the Claude parser', async () => {
    const p = await readDirectLog(SOUL, 'claude', { limit: 100 })
    assert.equal(p.degraded, false)
    assert.deepEqual(told(p.events), [
      '[start] me: quem é você?',
      'activity: Usou Character',
      '[end] agent: Sou a Ana, a agente desta pasta.',
      'me: /resumo',
      'agent: Resumo: uma pergunta, uma resposta.',
    ])
  })

  const session = (root: string, profile: string, id = SID): string => {
    const d = join(root, '.soul', 'profiles', profile, 'sessions', id)
    mkdirSync(d, { recursive: true })
    return d
  }
  const binding = (cwd: string, args: string[] = [], sessionId = SID) => ({ sessionId, cwd, resume: { cwd, args: ['-r', sessionId, ...args] } })

  test('the session is found under the folder it ran in, whatever the profile', async () => {
    const root = join(dir, 'agent-a')
    session(root, 'ana', '00000000-0000-4000-8000-000000000009')
    const d = session(root, 'guga')
    writeFileSync(join(d, 'session.jsonl'), '')
    assert.deepEqual(await findSoulTranscript(binding(root, ['-g'])), { file: join(d, 'session.jsonl'), format: 'claude' })
    assert.deepEqual(await soulAdapter.transcript!({ slotId: 's', agent: 'soul', since: '', confirmed: true, ended: false, ...binding(root, ['-g', '-P', 'guga']) }), { file: join(d, 'session.jsonl'), format: 'claude' })
    assert.equal(await findSoulTranscript(binding(root, [], '00000000-0000-4000-8000-000000000001')), undefined, 'a session not on disk')
    assert.equal(await findSoulTranscript(binding(join(dir, 'no-such-agent'))), undefined)
    assert.equal(await findSoulTranscript(binding(root, [], '../x')), undefined, 'an id that is not an id is never a path')
  })

  test('`-a <folder>` is the agent root; a binding with no recipe uses its own folder', async () => {
    const root = join(dir, 'agent-b')
    const d = session(root, 'self')
    writeFileSync(join(d, 'session.jsonl'), '')
    assert.deepEqual(await findSoulTranscript(binding(join(dir, 'elsewhere'), ['-a', root, '-g'])), { file: join(d, 'session.jsonl'), format: 'claude' })
    assert.deepEqual(await findSoulTranscript({ sessionId: SID, cwd: root }), { file: join(d, 'session.jsonl'), format: 'claude' })
    assert.equal(await findSoulTranscript(binding(join(dir, 'elsewhere'), ['-a', 'by-name'])), undefined, 'an agent named, not a folder: looked for where it ran')
  })

  test('a segmented session answers its newest segment; a session on a server is degraded, with no file', async () => {
    const root = join(dir, 'agent-c')
    const d = session(root, 'self')
    mkdirSync(join(d, 'raw'))
    for (const n of ['000001.jsonl', '000412.jsonl', '000090.jsonl', 'notes.txt']) writeFileSync(join(d, 'raw', n), '')
    assert.deepEqual(await findSoulTranscript(binding(root)), { file: join(d, 'raw', '000412.jsonl'), format: 'claude' })
    const remote = await findSoulTranscript(binding(root, ['-a', 'ana', '-H', 'host.example']))
    assert.deepEqual(remote, { file: '', format: SOUL_REMOTE_FORMAT })
    assert.deepEqual(await readDirectLog(remote!.file, remote!.format, {}), { events: [], cursor: null, degraded: true })
  })
})
