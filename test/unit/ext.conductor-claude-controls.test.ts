// Claude's controls (extensions/conductor-claude/controls.ts): the mode read from the footer of real screens (fixtures), the
// model alias from the status line, the fast state from the transcript's tail, and the acts against a fake context: the mode
// cycled by shift+tab until the footer shows it (or refused after a turn of the cycle), `/model` and `/effort` typed through
// `command`, `/fast` typed only when it changes something. No process, no daemon, no LLM.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { claudeConductor, openclaudeConductor } from '../../extensions/conductor-claude/conductor.ts'
import { claudeControls, cycleToMode, fastOfTranscriptTail, modelAlias, type ModeTiming } from '../../extensions/conductor-claude/controls.ts'
import { modeOfFooter, type ClaudeMode } from '../../extensions/conductor-claude/screen.ts'
import { ConductError, type ConductorContext, type Proven } from '../../extensions/for-agents/conductor-api.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const FIXTURES = new URL('../fixtures/screen/', import.meta.url)
const RULE = '─'.repeat(60)
const screenWith = (footer: string | undefined): string[] => ['● pronto', RULE, '❯ ', RULE, ...(footer === undefined ? ['  ? for shortcuts'] : [`  ${footer}`])]
const FOOTERS: Record<ClaudeMode, string | undefined> = {
  default: undefined,
  acceptEdits: '⏵⏵ accept edits on (shift+tab to cycle)',
  plan: '⏸ plan mode on (shift+tab to cycle)',
  auto: '⏵⏵ auto mode on (shift+tab to cycle)',
  bypassPermissions: '⏵⏵ bypass permissions on · esc to interrupt',
}

describe('the mode in the footer', () => {
  test('every Claude fixture with a footer reads auto or bypass; a pane cut above the footer reads nothing', () => {
    const seen: string[] = []
    for (const name of readdirSync(FIXTURES).filter((f) => f.startsWith('claude-'))) {
      const shots = JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')) as { label?: string; screen: string[] }[]
      shots.forEach((s, i) => {
        const footer = s.screen.find((r) => /⏵⏵/.test(r))
        const want = footer === undefined ? undefined : /bypass permissions/.test(footer) ? 'bypassPermissions' : 'auto'
        assert.equal(modeOfFooter(s.screen), want, `${name}#${i}`)
        seen.push(String(want))
      })
    }
    assert.ok(seen.includes('auto') && seen.includes('bypassPermissions') && seen.includes('undefined'), seen.join(','))
  })

  test('each mode by its footer; no mode row under the box is the default; a box with no footer row is unknown', () => {
    for (const [mode, footer] of Object.entries(FOOTERS)) assert.equal(modeOfFooter(screenWith(footer)), mode)
    assert.equal(modeOfFooter(['● pronto', RULE, '❯ ', RULE]), undefined)
    assert.equal(modeOfFooter(['● pronto', RULE, '❯ ']), undefined)
    assert.equal(modeOfFooter(screenWith('⏵⏵ some new mode on')), undefined)
  })
})

describe('the model, effort and fast reading', () => {
  test('the alias the model id or display name contains', () => {
    assert.equal(modelAlias('claude-opus-5-5', 'Opus 5.5'), 'opus')
    assert.equal(modelAlias(undefined, 'Sonnet 5'), 'sonnet')
    assert.equal(modelAlias('claude-haiku-5-5', undefined), 'haiku')
    assert.equal(modelAlias('claude-fable-1', 'FABLE'), 'fable')
    assert.equal(modelAlias('gpt-9', 'GPT 9'), undefined)
  })

  test('fast from the last assistant message with a usage; a cut first line is skipped', () => {
    const a = (speed?: string): string => JSON.stringify({ type: 'assistant', message: { usage: speed ? { speed } : {} } })
    const u = JSON.stringify({ type: 'user', message: { content: 'oi' } })
    assert.equal(fastOfTranscriptTail(`{"cut…\n${a('standard')}\n${a('fast')}\n${u}\n`), true)
    assert.equal(fastOfTranscriptTail(`${a('fast')}\n${a('standard')}\n`), false)
    assert.equal(fastOfTranscriptTail(`${a('fast')}\n${a()}\n`), undefined)
    assert.equal(fastOfTranscriptTail(u), undefined)
  })
})

const fastTiming: ModeTiming = { stepMs: 20, pollMs: 1, presses: 6, sleep: async () => {} }

/** A fake context whose screen is the footer of a mode that shift+tab advances along `cycle`. */
function cyclingContext(cycle: readonly ClaudeMode[], start: ClaudeMode, home = '', slotId = 's1'): { ctx: ConductorContext; keys: string[]; logs: string[] } {
  let at = cycle.indexOf(start)
  const keys: string[] = []
  const logs: string[] = []
  const ctx = {
    target: { paneId: slotId, type: 'terminal', slot: { slotId } as SlotState },
    slot: () => undefined,
    agent: undefined,
    screen: async () => ({ screen: screenWith(FOOTERS[cycle[at]!]), history: [], cols: 60, rows: 5, end: 0 }),
    write: async () => {},
    keys: async (k: readonly string[]) => { keys.push(...k); if (k.includes('shift+tab')) at = (at + 1) % cycle.length },
    io: { tryReadText: async (p: string) => { try { return readFileSync(p, 'utf8') } catch { return undefined } } },
    home,
    log: (m: string) => { logs.push(m) },
  } as unknown as ConductorContext
  return { ctx, keys, logs }
}

describe('the mode applied', () => {
  const CYCLE: ClaudeMode[] = ['default', 'acceptEdits', 'plan', 'auto']

  test('shift+tab until the footer shows the mode', async () => {
    const { ctx, keys } = cyclingContext(CYCLE, 'default')
    assert.deepEqual(await cycleToMode(ctx, 'plan', fastTiming), { value: undefined, proven: true })
    assert.deepEqual(keys, ['shift+tab', 'shift+tab'])
  })

  test('already there: nothing pressed', async () => {
    const { ctx, keys } = cyclingContext(CYCLE, 'auto')
    await cycleToMode(ctx, 'auto', fastTiming)
    assert.deepEqual(keys, [])
  })

  test('a mode not in the cycle: one full turn, back where it was, then unavailable', async () => {
    const { ctx, keys } = cyclingContext(CYCLE, 'acceptEdits')
    await assert.rejects(cycleToMode(ctx, 'bypassPermissions', fastTiming), (e: unknown) =>
      e instanceof ConductError && e.code === 'unavailable' && /Sem permissões/.test(e.message))
    assert.equal(keys.length, CYCLE.length)
  })

  test('a footer it cannot read: at most 6 presses, then unavailable', async () => {
    const { ctx, keys } = cyclingContext(['default'], 'default')
    ;(ctx as { screen: unknown }).screen = async () => ({ screen: ['nada'], history: [], cols: 60, rows: 1, end: 0 })
    await assert.rejects(cycleToMode(ctx, 'plan', fastTiming), (e: unknown) => e instanceof ConductError && e.code === 'unavailable')
    assert.equal(keys.length, 6)
  })
})

describe('the controls of the conductor', () => {
  const home = mkdtempSync(join(tmpdir(), 'tether-controls-'))
  after(() => rmSync(home, { recursive: true, force: true }))
  const transcript = join(home, 't.jsonl')
  const status = (o: unknown): void => { mkdirSync(join(home, 'context'), { recursive: true }); writeFileSync(join(home, 'context', 's1.json'), JSON.stringify(o)) }

  const make = (): { controls: ReturnType<typeof claudeControls>; commands: string[] } => {
    const commands: string[] = []
    const controls = claudeControls({
      command: async (_ctx, name, args): Promise<Proven<void>> => { commands.push(`/${name}${args ? ` ${args}` : ''}`); return { value: undefined, proven: true } },
      refuseOverCard: async () => {},
      modeTiming: fastTiming,
    })
    return { controls, commands }
  }

  test('Claude declares model, effort, mode and fast; OpenClaude declares none', () => {
    assert.deepEqual(claudeConductor.controls?.list.map((c) => c.id), ['model', 'effort', 'mode', 'fast'])
    assert.equal(openclaudeConductor.controls, undefined)
  })

  test('read: the status line, the footer and the transcript; what it cannot learn is absent, and it never throws', async () => {
    const { controls } = make()
    const { ctx } = cyclingContext(['default', 'plan'], 'plan', home)
    status({ transcript_path: transcript, model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, effort: { level: 'xhigh' } })
    writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { usage: { speed: 'fast' } } }) + '\n')
    assert.deepEqual(await controls.read(ctx), { model: { value: 'opus', display: 'Opus 5.5' }, effort: { value: 'xhigh' }, mode: { value: 'plan' }, fast: { value: true } })
    status('garbage')
    ;(ctx as { screen: unknown }).screen = async () => { throw new Error('no screen') }
    assert.deepEqual(await controls.read(ctx), {})
  })

  test('apply: /model and /effort through command; /fast only when it changes something', async () => {
    const { controls, commands } = make()
    const { ctx } = cyclingContext(['default'], 'default', home)
    status({ transcript_path: transcript })
    writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { usage: { speed: 'standard' } } }) + '\n')
    await controls.apply(ctx, 'model', 'sonnet')
    await controls.apply(ctx, 'effort', 'high')
    assert.deepEqual(await controls.apply(ctx, 'fast', false), { value: undefined, proven: true })
    assert.deepEqual(commands, ['/model sonnet', '/effort high'])
    assert.deepEqual(await controls.apply(ctx, 'fast', true), { value: undefined, proven: true })
    assert.deepEqual(commands, ['/model sonnet', '/effort high', '/fast'])
    await assert.rejects(controls.apply(ctx, 'nope', 'x'), (e: unknown) => e instanceof ConductError && e.code === 'bad-request')
  })
})
