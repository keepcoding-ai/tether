// The Claude hook as Claude runs it: a child `node claude-hook.mjs <event>` with the payload on stdin.
import { test, describe, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { TetherEvent } from '../../src/core/event.ts'
import { tempDirs } from './tmp.helpers.ts'

const HOOK = resolve(import.meta.dirname, '../../src/report/claude-hook.mjs')
const CAPTURED = resolve(import.meta.dirname, '../../spike/captured-claude-events.jsonl')

interface Captured {
  slot: string
  event: 'SessionStart' | 'SessionEnd'
  payload: Record<string, unknown>
}

const homes = tempDirs('tether-hook-')
const tmpHome = (): string => homes.make()
after(() => homes.cleanup())

function runHook(args: string[], stdin: string | undefined, env: Record<string, string | undefined>) {
  return spawnSync(process.execPath, [HOOK, ...args], {
    input: stdin,
    encoding: 'utf8',
    env: { ...process.env, TETHER_HOME: undefined, TETHER_SLOT_ID: undefined, ...env },
    timeout: 20_000,
  })
}

function readEvents(home: string, slot: string): TetherEvent[] {
  const file = join(home, 'slots', `${slot}.jsonl`)
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as TetherEvent)
}

describe('claude-hook: captured payloads', () => {
  const captured = readFileSync(CAPTURED, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Captured)
  const home = tmpHome()
  const results: { c: Captured; stdout: string; status: number | null; stderr: string }[] = []

  before(() => {
    for (const c of captured) {
      const r = runHook([c.event], JSON.stringify(c.payload), { TETHER_HOME: home, TETHER_SLOT_ID: c.slot })
      results.push({ c, stdout: r.stdout, status: r.status, stderr: r.stderr })
    }
  })

  test('there are captured payloads of every kind the PRD lists', () => {
    const sources = new Set(captured.filter(c => c.event === 'SessionStart').map(c => c.payload.source))
    const reasons = new Set(captured.filter(c => c.event === 'SessionEnd').map(c => c.payload.reason))
    for (const s of ['startup', 'resume', 'clear', 'compact', 'fork']) assert.ok(sources.has(s), `SessionStart source=${s}`)
    for (const r of ['clear', 'resume', 'prompt_input_exit', 'other']) assert.ok(reasons.has(r), `SessionEnd reason=${r}`)
  })

  test('every run exits 0, prints nothing to stdout and nothing to stderr', () => {
    for (const r of results) {
      assert.equal(r.status, 0, `${r.c.event} ${r.c.payload.source ?? r.c.payload.reason}: ${r.stderr}`)
      assert.equal(r.stdout, '')
      assert.equal(r.stderr, '')
    }
  })

  test('each slot file holds exactly its own events, in order, as v1 events', () => {
    const bySlot = new Map<string, Captured[]>()
    for (const c of captured) bySlot.set(c.slot, [...(bySlot.get(c.slot) ?? []), c])
    assert.ok(bySlot.size >= 3, 'captured data covers several slots')
    for (const [slot, list] of bySlot) {
      const events = readEvents(home, slot)
      assert.equal(events.length, list.length, `slot ${slot}`)
      list.forEach((c, i) => {
        const ev = events[i]!
        const p = c.payload
        assert.equal(ev.v, 1)
        assert.equal(ev.slotId, slot)
        assert.equal(ev.agent, 'claude')
        assert.equal(ev.sessionId, p.session_id)
        assert.equal(ev.cwd, p.cwd)
        assert.deepEqual(ev.raw, p)
        assert.ok(!Number.isNaN(Date.parse(ev.ts)), 'ts is ISO')
        if (c.event === 'SessionStart') {
          assert.equal(ev.kind, 'start')
          assert.equal(ev.source, p.source)
          assert.deepEqual(ev.resume, { cwd: p.cwd, args: ['--resume', p.session_id] })
          if (typeof p.session_title === 'string') assert.equal(ev.title, p.session_title)
        } else {
          assert.equal(ev.kind, 'end')
          assert.equal(ev.source, p.reason)
          assert.equal(ev.resume, undefined)
        }
      })
    }
  })

  test('the clear payload carried a session_title and it became the event title', () => {
    const events = readEvents(home, 'slotI')
    const clear = events.find(e => e.source === 'clear' && e.kind === 'start')
    assert.ok(clear)
    assert.equal(clear.title, 'tether-teste')
  })
})

describe('claude-hook: never breaks Claude', () => {
  const okPayload = JSON.stringify({ session_id: 'abc', cwd: 'D:\\x', hook_event_name: 'SessionStart', source: 'startup' })

  test('garbage stdin: exit 0, no stdout, nothing recorded, a log line', () => {
    const home = tmpHome()
    const r = runHook(['SessionStart'], '{not json', { TETHER_HOME: home, TETHER_SLOT_ID: 's1' })
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
    assert.deepEqual(readEvents(home, 's1'), [])
    assert.match(readFileSync(join(home, 'tether.log'), 'utf8'), /bad stdin/)
  })

  test('empty stdin: exit 0, no stdout', () => {
    const home = tmpHome()
    const r = runHook(['SessionStart'], '', { TETHER_HOME: home, TETHER_SLOT_ID: 's1' })
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
    assert.deepEqual(readEvents(home, 's1'), [])
  })

  test('a JSON array or a payload without session_id is ignored', () => {
    const home = tmpHome()
    for (const input of ['[1,2]', '{"cwd":"x","source":"startup"}', 'null']) {
      const r = runHook(['SessionStart'], input, { TETHER_HOME: home, TETHER_SLOT_ID: 's1' })
      assert.equal(r.status, 0)
      assert.equal(r.stdout, '')
    }
    assert.deepEqual(readEvents(home, 's1'), [])
  })

  test('missing TETHER_SLOT_ID: exit 0 and nothing is written at all', () => {
    const home = tmpHome()
    const r = runHook(['SessionStart'], okPayload, { TETHER_HOME: home })
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
    assert.ok(!existsSync(join(home, 'slots')))
    assert.ok(!existsSync(join(home, 'tether.log')))
  })

  test('unwritable TETHER_HOME (a regular file): exit 0, no stdout', () => {
    const file = join(tmpHome(), 'not-a-dir')
    writeFileSync(file, 'x')
    const r = runHook(['SessionStart'], okPayload, { TETHER_HOME: file, TETHER_SLOT_ID: 's1' })
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
  })

  test('unknown hook name: exit 0, nothing recorded', () => {
    const home = tmpHome()
    const r = runHook(['PreToolUse'], okPayload, { TETHER_HOME: home, TETHER_SLOT_ID: 's1' })
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
    assert.deepEqual(readEvents(home, 's1'), [])
  })

  test('no argv: falls back to hook_event_name from the payload', () => {
    const home = tmpHome()
    const r = runHook([], okPayload, { TETHER_HOME: home, TETHER_SLOT_ID: 's1' })
    assert.equal(r.status, 0)
    const [ev] = readEvents(home, 's1')
    assert.equal(ev?.kind, 'start')
    assert.equal(ev?.sessionId, 'abc')
  })

  test('TETHER_HOME unset: resolves the default home under LOCALAPPDATA on Windows', () => {
    const fakeLocal = tmpHome()
    const r = runHook(['SessionStart'], okPayload, {
      TETHER_SLOT_ID: 's1',
      LOCALAPPDATA: fakeLocal,
      HOME: fakeLocal,
      USERPROFILE: fakeLocal,
      XDG_STATE_HOME: undefined,
    })
    assert.equal(r.status, 0)
    const home = process.platform === 'win32' ? join(fakeLocal, 'tether') : join(fakeLocal, '.local', 'state', 'tether')
    assert.equal(readEvents(home, 's1').length, 1)
  })

  test('stdin that never closes: still exits 0 by itself', async () => {
    const home = tmpHome()
    const started = Date.now()
    const child = spawn(process.execPath, [HOOK, 'SessionStart'], {
      env: { ...process.env, TETHER_HOME: home, TETHER_SLOT_ID: 's1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    child.stdout.on('data', (c: Buffer) => { stdout += c.toString() })
    child.stdin.write(okPayload) // never ended
    const code = await new Promise<number | null>((res) => child.on('exit', res))
    assert.equal(code, 0)
    assert.equal(stdout, '')
    assert.ok(Date.now() - started < 10_000, 'gave up on stdin on its own')
    // what arrived was recorded anyway
    assert.equal(readEvents(home, 's1').length, 1)
  })
})

describe('claude-hook: polite pause delivery', () => {
  const REQ = (batchId: string) => JSON.stringify({ v: 1, batchId, slotId: 's1', createdAt: '2026-01-01T00:00:00Z', text: 'pare com calma' })
  const plant = (home: string, batchId = 'b1') => {
    mkdirSync(join(home, 'slots'), { recursive: true })
    writeFileSync(join(home, 'slots', 's1.pause-request.json'), REQ(batchId))
  }
  const lines = (home: string) => {
    const f = join(home, 'slots', 's1.pause.jsonl')
    return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>) : []
  }
  const run = (home: string, event: string, extra: Record<string, unknown> = {}) =>
    runHook([event], JSON.stringify({ session_id: 'sid', cwd: 'C:/x', ...extra }), { TETHER_HOME: home, TETHER_SLOT_ID: 's1' })

  test('no request: stdout stays empty', () => {
    const home = tmpHome()
    for (const ev of ['PostToolUse', 'UserPromptSubmit', 'Stop']) {
      const r = run(home, ev)
      assert.equal(r.status, 0)
      assert.equal(r.stdout, '')
    }
    assert.deepEqual(lines(home), [])
  })

  test('request: PostToolUse and UserPromptSubmit print additionalContext once and log delivered', () => {
    const home = tmpHome()
    plant(home)
    const r = run(home, 'PostToolUse')
    const out = JSON.parse(r.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } }
    assert.deepEqual(out.hookSpecificOutput, { hookEventName: 'PostToolUse', additionalContext: 'pare com calma' })
    assert.deepEqual(lines(home).map(l => [l.kind, l.batchId]), [['delivered', 'b1']])
    assert.equal(run(home, 'PostToolUse').stdout, '', 'not redelivered for the same batch')
    assert.equal(lines(home).length, 1)
    const home2 = tmpHome()
    plant(home2)
    const r2 = run(home2, 'UserPromptSubmit')
    assert.equal((JSON.parse(r2.stdout) as { hookSpecificOutput: { hookEventName: string } }).hookSpecificOutput.hookEventName, 'UserPromptSubmit')
    assert.equal(readEvents(home2, 's1').length, 0)
    assert.ok(existsSync(join(home2, 'slots', 's1.attention')), 'UserPromptSubmit still writes the turn start')
  })

  test('request: Stop logs the last assistant message', () => {
    const home = tmpHome()
    plant(home)
    const r = run(home, 'Stop', { last_assistant_message: 'parei aqui' })
    assert.equal(r.stdout, '')
    const l = lines(home)
    assert.equal(l.length, 1)
    assert.equal(l[0]!.kind, 'stop')
    assert.equal(l[0]!.text, 'parei aqui')
    assert.equal(l[0]!.batchId, 'b1')
  })

  test('Stop records how many background agents are alive', () => {
    const home = tmpHome()
    plant(home)
    writeFileSync(join(home, 'slots', 's1.bg.a1'), '')
    writeFileSync(join(home, 'slots', 's1.bg.a2'), '')
    writeFileSync(join(home, 'slots', 's2.bg.zz'), '')
    run(home, 'Stop', { last_assistant_message: 'x' })
    assert.equal(lines(home)[0]!.background, 2)
    const home2 = tmpHome()
    plant(home2)
    run(home2, 'Stop', { last_assistant_message: 'x' })
    assert.equal('background' in lines(home2)[0]!, false)
  })

  test('subagent payloads (agent_id) are ignored', () => {
    const home = tmpHome()
    plant(home)
    for (const ev of ['PostToolUse', 'UserPromptSubmit', 'Stop']) {
      assert.equal(run(home, ev, { agent_id: 'a1', last_assistant_message: 'x' }).stdout, '')
    }
    assert.deepEqual(lines(home), [])
  })
})

describe('claude-hook: notices from tetherd', () => {
  const run = (home: string, event: string, extra: Record<string, unknown> = {}) =>
    runHook([event], JSON.stringify({ session_id: 'sid', cwd: 'C:/x', ...extra }), { TETHER_HOME: home, TETHER_SLOT_ID: 's1' })
  const file = (home: string) => join(home, 'slots', 's1.notices.jsonl')
  const leave = (home: string, ...texts: string[]) => {
    mkdirSync(join(home, 'slots'), { recursive: true })
    for (const text of texts) writeFileSync(file(home), JSON.stringify({ ts: '2026-01-01T00:00:00Z', text }) + '\n', { flag: 'a' })
  }
  const context = (stdout: string) => (JSON.parse(stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext

  test('PostToolUse takes every notice once (the file is consumed), one per line', () => {
    const home = tmpHome()
    leave(home, '[tether] processes: um', '[tether] processes: dois')
    const r = run(home, 'PostToolUse')
    assert.equal(r.status, 0)
    assert.equal(context(r.stdout), '[tether] processes: um\n[tether] processes: dois')
    assert.equal(existsSync(file(home)), false, 'consumed')
    assert.equal(run(home, 'PostToolUse').stdout, '', 'never delivered twice')
  })

  test('UserPromptSubmit delivers too and still writes the turn start', () => {
    const home = tmpHome()
    leave(home, 'recado')
    assert.equal(context(run(home, 'UserPromptSubmit').stdout), 'recado')
    assert.ok(existsSync(join(home, 'slots', 's1.attention')))
  })

  test('notices and a pause request go out as ONE JSON, the pause last', () => {
    const home = tmpHome()
    leave(home, 'recado')
    writeFileSync(join(home, 'slots', 's1.pause-request.json'), JSON.stringify({ v: 1, batchId: 'b1', slotId: 's1', createdAt: '2026-01-01T00:00:00Z', text: 'pare com calma' }))
    const r = run(home, 'PostToolUse')
    assert.equal(r.stdout.trim().split('\n').length, 1)
    assert.equal(context(r.stdout), 'recado\n\npare com calma')
  })

  test('subagents, Stop and other hooks leave the notices waiting', () => {
    const home = tmpHome()
    leave(home, 'recado')
    assert.equal(run(home, 'PostToolUse', { agent_id: 'a1' }).stdout, '')
    assert.equal(run(home, 'Stop').stdout, '')
    assert.equal(run(home, 'Notification', { notification_type: 'idle_prompt' }).stdout, '')
    assert.ok(existsSync(file(home)), 'still waiting for the main agent\'s next step')
  })
})

describe('claude-hook: the questions of AskUserQuestion', () => {
  const questions = [{ question: 'Color?', header: 'Color', options: [{ label: 'red' }, { label: 'blue' }], multiSelect: false }]
  const payload = (extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: 'sid', tool_name: 'AskUserQuestion', tool_input: { questions }, ...extra })
  const env = (home: string, more: Record<string, string> = {}) => ({ ...process.env, TETHER_HOME: home, TETHER_SLOT_ID: 's1', TETHER_AGENT: 'claude', ...more })
  const asks = (home: string): string[] => {
    const dir = join(home, 'slots')
    return existsSync(dir) ? readdirSync(dir).filter((n) => /^s1\.ask\.[a-z0-9]+\.json$/.test(n)) : []
  }
  /** The waiting hook: its process, what it printed and its exit code. */
  function waiting(home: string, stdin = payload()) {
    const child = spawn(process.execPath, [HOOK, 'Ask'], { env: env(home), stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (c: Buffer) => { out += c.toString() })
    const done = new Promise<{ code: number | null; out: string }>((res) => child.on('close', (code) => res({ code, out })))
    child.stdin.end(stdin)
    return { child, done }
  }
  const asked = async (home: string): Promise<string> => {
    for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (asks(home).length) return asks(home)[0]!
    throw new Error('no ask file')
  }
  const run = (home: string, event: string, stdin: string) => runHook([event], stdin, { TETHER_HOME: home, TETHER_SLOT_ID: 's1' })

  test('leaves the questions, waits, prints the answer and removes both files', async () => {
    const home = tmpHome()
    const hook = waiting(home)
    const name = await asked(home)
    const file = JSON.parse(readFileSync(join(home, 'slots', name), 'utf8')) as { id: string; pid: number; sessionId: string; questions: unknown }
    assert.equal(name, `s1.ask.${file.id}.json`)
    assert.deepEqual([file.pid, file.sessionId, file.questions], [hook.child.pid, 'sid', questions])
    writeFileSync(join(home, 'slots', `s1.ask.${file.id}.answer.json`), JSON.stringify({ answers: { 'Color?': 'blue' } }))
    const r = await hook.done
    assert.equal(r.code, 0)
    assert.deepEqual(JSON.parse(r.out), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput: { questions, answers: { 'Color?': 'blue' } } } } })
    assert.deepEqual(readdirSync(join(home, 'slots')), [])
  })

  test('the ask file removed: exits silent', async () => {
    const home = tmpHome()
    const hook = waiting(home)
    unlinkSync(join(home, 'slots', await asked(home)))
    assert.deepEqual(await hook.done, { code: 0, out: '' })
  })

  test('PostToolUse ends only the same questions; a new turn or session ends all, a subagent\'s Stop none', async () => {
    const home = tmpHome()
    const hook = waiting(home)
    const name = await asked(home)
    const plant = (file: string) => writeFileSync(join(home, 'slots', file), JSON.stringify({ questions: [{ question: 'Other?' }] }))
    plant('s1.ask.other.json')
    plant('s12.ask.other.json')
    run(home, 'AskDone', payload())
    assert.deepEqual(await hook.done, { code: 0, out: '' })
    assert.deepEqual(asks(home), ['s1.ask.other.json'], name)
    run(home, 'Stop', JSON.stringify({ session_id: 'sid', agent_id: 'a1' }))
    assert.equal(asks(home).length, 1)
    for (const event of ['UserPromptSubmit', 'Stop', 'SessionStart', 'SessionEnd']) {
      plant('s1.ask.other.json')
      run(home, event, JSON.stringify({ session_id: 'sid' }))
      assert.deepEqual(asks(home), [], event)
    }
    assert.ok(existsSync(join(home, 'slots', 's12.ask.other.json')))
  })

  test('another agent, another tool, no questions or bad stdin: exits at once with nothing', () => {
    const home = tmpHome()
    for (const [stdin, more] of [[payload(), { TETHER_AGENT: 'claude-soul' }], [payload({ tool_name: 'Bash' }), {}], [payload({ tool_input: { questions: [] } }), {}], ['{', {}]] as const) {
      const r = runHook(['Ask'], stdin, env(home, more))
      assert.deepEqual([r.status, r.stdout, asks(home).length], [0, '', 0], stdin)
    }
  })

  test('bypass refuses Bash, never AskUserQuestion nor ExitPlanMode', () => {
    const home = tmpHome()
    const ask = (tool: string) => run(home, 'PermissionRequest', payload({ tool_name: tool, permission_mode: 'bypassPermissions' })).stdout
    assert.match(ask('Bash'), /"behavior":"deny"/)
    assert.equal(ask('AskUserQuestion'), '')
    assert.equal(ask('ExitPlanMode'), '')
  })
})

describe('claude-hook: the plan of ExitPlanMode', () => {
  const env = (home: string, more: Record<string, string> = {}) => ({ ...process.env, TETHER_HOME: home, TETHER_SLOT_ID: 's1', TETHER_AGENT: 'claude', ...more })
  const payload = (plan: string, extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: 'sid', tool_name: 'ExitPlanMode', tool_input: { plan, planFilePath: 'C:\\x\\.claude\\plans\\a.md' }, ...extra })
  const asks = (home: string): string[] => {
    const dir = join(home, 'slots')
    return existsSync(dir) ? readdirSync(dir).filter((n) => /^s1\.ask\.[a-z0-9]+\.json$/.test(n)) : []
  }
  function waiting(home: string, stdin: string) {
    const child = spawn(process.execPath, [HOOK, 'Ask'], { env: env(home), stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (c: Buffer) => { out += c.toString() })
    const done = new Promise<{ code: number | null; out: string }>((res) => child.on('close', (code) => res({ code, out })))
    child.stdin.end(stdin)
    return { child, done }
  }
  const asked = async (home: string, not = ''): Promise<string> => {
    for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) {
      const name = asks(home).find((n) => n !== not)
      if (name) return name
    }
    throw new Error('no ask file')
  }
  const file = (home: string, name: string) => JSON.parse(readFileSync(join(home, 'slots', name), 'utf8')) as { id: string; pid: number; sessionId: string; plan: string }

  test('leaves the plan, and the words of a change refuse the dialog without stopping the turn', async () => {
    const home = tmpHome()
    const hook = waiting(home, payload('1. write it'))
    const name = await asked(home)
    const f = file(home, name)
    assert.deepEqual([f.pid, f.sessionId, f.plan, Object.keys(f).sort()], [hook.child.pid, 'sid', '1. write it', ['id', 'pid', 'plan', 'sessionId', 'ts']])
    writeFileSync(join(home, 'slots', `s1.ask.${f.id}.answer.json`), JSON.stringify({ changes: 'use ola' }))
    const r = await hook.done
    assert.deepEqual(JSON.parse(r.out), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'The user wants changes to the plan before approving it: use ola' } } })
    assert.deepEqual(readdirSync(join(home, 'slots')), [])
  })

  test('a new plan of the slot ends the older wait; AskDone ends it whatever the input; the plan is capped', async () => {
    const home = tmpHome()
    const first = waiting(home, payload('old'))
    const name = await asked(home)
    const second = waiting(home, payload('é'.repeat(40_000)))
    assert.deepEqual(await first.done, { code: 0, out: '' })
    const next = await asked(home, name)
    assert.ok(Buffer.byteLength(file(home, next).plan) <= 64 * 1024 && file(home, next).plan.length > 32_000)
    runHook(['AskDone'], JSON.stringify({ tool_name: 'ExitPlanMode', tool_input: {} }), env(home))
    assert.deepEqual(await second.done, { code: 0, out: '' })
    assert.deepEqual(asks(home), [])
  })

  test('a tool the main agent finished ends the plan wait and leaves a question\'s; a subagent\'s ends neither', async () => {
    const home = tmpHome()
    const hook = waiting(home, payload('p'))
    const name = await asked(home)
    writeFileSync(join(home, 'slots', 's1.ask.other.json'), JSON.stringify({ questions: [{ question: 'Other?' }] }))
    const done = (extra: Record<string, unknown>) => runHook(['PostToolUse'], JSON.stringify({ session_id: 'sid', tool_name: 'Write', ...extra }), env(home))
    done({ agent_id: 'a1' })
    assert.deepEqual(asks(home).sort(), [name, 's1.ask.other.json'].sort())
    assert.equal(done({}).stdout, '')
    assert.deepEqual(await hook.done, { code: 0, out: '' })
    assert.deepEqual(asks(home), ['s1.ask.other.json'])
  })

  test('no plan, or another agent: exits at once with nothing; an answer of the other shape too', async () => {
    const home = tmpHome()
    for (const [stdin, more] of [[payload(''), {}], [payload('p', { tool_input: {} }), {}], [payload('p'), { TETHER_AGENT: 'claude-soul' }]] as const) {
      const r = runHook(['Ask'], stdin, env(home, more))
      assert.deepEqual([r.status, r.stdout, asks(home).length], [0, '', 0], stdin)
    }
    const hook = waiting(home, payload('p'))
    const f = file(home, await asked(home))
    writeFileSync(join(home, 'slots', `s1.ask.${f.id}.answer.json`), JSON.stringify({ answers: {} }))
    assert.deepEqual(await hook.done, { code: 0, out: '' })
  })
})

describe('claude-hook: background command markers', () => {
  const SECRET = 'run-server --token hunter2-do-not-store'
  const run = (home: string, event: string, extra: Record<string, unknown> = {}) =>
    runHook([event], JSON.stringify({ session_id: 'sid', cwd: 'C:/x', ...extra }), { TETHER_HOME: home, TETHER_SLOT_ID: 's1' })
  const started = (id: unknown, description: string | null = 'probe job', extra: Record<string, unknown> = {}) => ({
    tool_name: 'Bash',
    tool_input: { command: SECRET, ...(description === null ? {} : { description }), run_in_background: true },
    tool_response: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id, backgroundOutputPath: 'C:\\t\\tasks\\out.output' },
    ...extra,
  })
  const task = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'shell', status: 'running', description: 'probe job', command: SECRET, ...extra })
  const notice = (id: string, status: string, code?: number) =>
    `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>Background command "probe job" ${status}${code === undefined ? '' : ` (exit code ${code})`}</summary>\n</task-notification>`
  interface Marker { v: number; id: string; kind: string; title: string; since: string; output?: string; sessionId?: string; end?: { at: string; how: string; code?: number } }
  const file = (home: string, id: string) => join(home, 'slots', `s1.work.${id}.json`)
  const marker = (home: string, id: string) => JSON.parse(readFileSync(file(home, id), 'utf8')) as Marker
  const names = (home: string): string[] => {
    const dir = join(home, 'slots')
    return existsSync(dir) ? readdirSync(dir).filter((n) => /^s1\.work\..*\.json$/.test(n)).sort() : []
  }
  const plant = (home: string, id: string, end?: Marker['end'], slot = 's1') => {
    mkdirSync(join(home, 'slots'), { recursive: true })
    writeFileSync(join(home, 'slots', `${slot}.work.${id}.json`), JSON.stringify({ v: 1, id, kind: 'command', title: 't', since: '2026-01-01T00:00:00.000Z', ...(end ? { end } : {}) }))
  }
  const quiet = (r: { status: number | null; stdout: string; stderr: string }) => assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''])

  test('rule 1: WorkStart with a backgroundTaskId leaves the marker', () => {
    const home = tmpHome()
    quiet(run(home, 'WorkStart', started('b870e41m5')))
    const m = marker(home, 'b870e41m5')
    assert.ok(!Number.isNaN(Date.parse(m.since)))
    assert.deepEqual(m, { v: 1, id: 'b870e41m5', kind: 'command', title: 'probe job', since: m.since, output: 'C:\\t\\tasks\\out.output', sessionId: 'sid' })
    assert.deepEqual(readdirSync(join(home, 'slots')), ['s1.work.b870e41m5.json'], 'no temp file left, nothing else reported')
  })

  test('rule 1: the title is one line of at most 120 characters, with a default', () => {
    const home = tmpHome()
    run(home, 'WorkStart', started('a', `  first\nsecond\t${'x'.repeat(200)}`))
    run(home, 'WorkStart', started('b', null))
    assert.equal(marker(home, 'a').title, `first second ${'x'.repeat(200)}`.slice(0, 120))
    assert.equal(marker(home, 'b').title, 'comando de fundo')
  })

  test('rule 1: the id is cleaned; without one (or without the field) nothing is written; an ended marker is not reopened', () => {
    const home = tmpHome()
    for (const id of [undefined, '', '../..', 7]) quiet(run(home, 'WorkStart', started(id)))
    quiet(run(home, 'WorkStart', { tool_name: 'Bash', tool_response: { stdout: '"backgroundTaskId":"fake"' } }))
    assert.deepEqual(names(home), [])
    run(home, 'WorkStart', started('../a.b'))
    assert.deepEqual(names(home), ['s1.work.ab.json'])
    const end = { at: '2026-01-02T00:00:00.000Z', how: 'completed' }
    plant(home, 'done', end)
    run(home, 'WorkStart', started('done'))
    assert.deepEqual(marker(home, 'done').end, end)
  })

  test('rule 2: the main Stop adds the missing shell tasks and ends the open markers not listed', () => {
    const home = tmpHome()
    plant(home, 'listed')
    plant(home, 'gone')
    plant(home, 'ended', { at: '2026-01-02T00:00:00.000Z', how: 'failed', code: 1 })
    quiet(run(home, 'Stop', { background_tasks: [task('listed'), task('new1', { description: 'new one' }), task('sub1', { type: 'subagent' })] }))
    assert.deepEqual(names(home), ['s1.work.ended.json', 's1.work.gone.json', 's1.work.listed.json', 's1.work.new1.json'])
    assert.equal(marker(home, 'listed').end, undefined)
    assert.equal(marker(home, 'gone').end?.how, 'unknown')
    assert.equal(marker(home, 'ended').end?.how, 'failed')
    const n = marker(home, 'new1')
    assert.deepEqual([n.title, n.kind, n.sessionId, 'output' in n, n.end], ['new one', 'command', 'sid', false, undefined])
    assert.ok(existsSync(join(home, 'slots', 's1.attention')), 'the turn is still reported')
  })

  test('rule 2: without background_tasks, or on a subagent\'s Stop, nothing is touched', () => {
    const home = tmpHome()
    plant(home, 'open')
    run(home, 'Stop')
    run(home, 'Stop', { agent_id: 'a1', background_tasks: [task('other')] })
    assert.deepEqual(names(home), ['s1.work.open.json'])
    assert.equal(marker(home, 'open').end, undefined)
    run(home, 'Stop', { background_tasks: [] })
    assert.equal(marker(home, 'open').end?.how, 'unknown')
  })

  test('rule 3: a task notification closes the markers it names', () => {
    const home = tmpHome()
    for (const id of ['ok', 'bad', 'stop']) plant(home, id)
    plant(home, 'lost', { at: '2026-01-02T00:00:00.000Z', how: 'unknown' })
    plant(home, 'firm', { at: '2026-01-02T00:00:00.000Z', how: 'killed' })
    const prompt = [notice('ok', 'completed', 0), notice('bad', 'failed', 2), notice('stop', 'stopped'), notice('lost', 'completed', 0), notice('firm', 'completed', 0), notice('nobody', 'completed', 0)].join('\n')
    quiet(run(home, 'UserPromptSubmit', { prompt }))
    const how = (id: string) => [marker(home, id).end?.how, marker(home, id).end?.code]
    assert.deepEqual(how('ok'), ['completed', 0])
    assert.deepEqual(how('bad'), ['failed', 2])
    assert.deepEqual(how('stop'), ['killed', undefined])
    assert.deepEqual(how('lost'), ['completed', 0])
    assert.deepEqual(how('firm'), ['killed', undefined])
    assert.ok(!Number.isNaN(Date.parse(marker(home, 'ok').end!.at)))
    assert.ok(!existsSync(file(home, 'nobody')))
    assert.ok(existsSync(join(home, 'slots', 's1.attention')), 'the turn start is still reported')
    const other = tmpHome()
    plant(other, 'kill')
    run(other, 'UserPromptSubmit', { prompt: notice('kill', 'killed') })
    assert.equal(marker(other, 'kill').end?.how, 'killed')
  })

  test('rule 4: TaskStop of a command closes its marker; a subagent\'s marker is still removed', () => {
    const home = tmpHome()
    plant(home, 'cmd1')
    writeFileSync(join(home, 'slots', 's1.bg.agent1'), '')
    quiet(run(home, 'SubagentKill', { tool_name: 'TaskStop', tool_input: { task_id: 'cmd1' } }))
    quiet(run(home, 'SubagentKill', { tool_name: 'TaskStop', tool_input: { task_id: 'agent1' } }))
    assert.equal(marker(home, 'cmd1').end?.how, 'killed')
    assert.ok(!existsSync(join(home, 'slots', 's1.bg.agent1')))
    assert.deepEqual(names(home), ['s1.work.cmd1.json'])
  })

  test('rule 5: a startup or resume drops the slot\'s markers; compact and clear keep them', () => {
    for (const [source, left] of [['startup', 0], ['resume', 0], ['compact', 2], ['clear', 2]] as const) {
      const home = tmpHome()
      plant(home, 'open')
      plant(home, 'ended', { at: '2026-01-02T00:00:00.000Z', how: 'completed' })
      plant(home, 'other', undefined, 's12')
      quiet(run(home, 'SessionStart', { source }))
      assert.equal(names(home).length, left, source)
      assert.ok(existsSync(join(home, 'slots', 's12.work.other.json')), source)
      assert.equal(readEvents(home, 's1').length, 1, source)
    }
  })

  test('rule 6: only the 5 most recently ended markers stay, open ones apart', () => {
    const home = tmpHome()
    for (let i = 1; i <= 6; i++) plant(home, `old${i}`, { at: `2026-01-0${i}T00:00:00.000Z`, how: 'completed' })
    plant(home, 'open')
    plant(home, 'now')
    run(home, 'UserPromptSubmit', { prompt: notice('now', 'completed', 0) })
    assert.deepEqual(names(home), ['now', 'old3', 'old4', 'old5', 'old6', 'open'].map((id) => `s1.work.${id}.json`))
  })

  test('rule 7: a subagent\'s command gets a marker too, and a failing write stays silent with exit 0', () => {
    const home = tmpHome()
    quiet(run(home, 'WorkStart', started('sub', 'from a subagent', { agent_id: 'a1' })))
    assert.equal(marker(home, 'sub').title, 'from a subagent')
    const notDir = join(tmpHome(), 'not-a-dir')
    writeFileSync(notDir, 'x')
    quiet(run(notDir, 'WorkStart', started('z')))
  })

  test('the command line is never written to any file of the home', () => {
    const home = tmpHome()
    run(home, 'WorkStart', started('a'))
    run(home, 'WorkStart', started('b', null))
    run(home, 'WorkStart', started('c', SECRET))
    run(home, 'Stop', { background_tasks: [task('a'), task('d', { description: SECRET }), task('e', { description: undefined })] })
    run(home, 'UserPromptSubmit', { prompt: notice('a', 'completed', 0) })
    run(home, 'SubagentKill', { tool_name: 'TaskStop', tool_input: { task_id: 'd' } })
    runHook(['WorkStart'], `{"tool_input":{"command":"${SECRET}"`, { TETHER_HOME: home, TETHER_SLOT_ID: 's1' })
    assert.deepEqual([marker(home, 'c').title, marker(home, 'd').title], ['comando de fundo', 'comando de fundo'])
    const all = (readdirSync(home, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name), 'utf8'))
    assert.ok(all.length >= 5)
    for (const content of all) assert.ok(!content.includes('hunter2'), content)
  })
})
