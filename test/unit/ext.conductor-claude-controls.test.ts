// Claude's controls (extensions/conductor-claude/controls.ts): the mode read from the footer of real screens (fixtures), the
// model alias from the status line, the fast state from the transcript's tail, and the acts against a fake context: the mode
// cycled by shift+tab until the footer shows it (or refused after a turn of the cycle), `/model` and `/effort` typed through
// `command`, `/fast` typed only when it changes something, and what came of each (applied, kept, asks, unconfirmed) read from
// real screens, with no esc but on the notice its own `/fast` opened. No process, no daemon, no LLM.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { claudeConductor, openclaudeConductor } from '../../extensions/conductor-claude/conductor.ts'
import { claudeControls, closeNotice, cycleToMode, fastOfTranscriptTail, modelAlias, panelReason, type ChangeTiming, type ModeTiming } from '../../extensions/conductor-claude/controls.ts'
import { modeOfFooter, panelOf, type ClaudeMode } from '../../extensions/conductor-claude/screen.ts'
import { ConductError, type ConductorContext, type Proven, type ScreenText } from '../../extensions/for-agents/conductor-api.ts'
import { createScreenReaders } from '../../extensions/for-agents/screen/index.ts'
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

/** Claude Code 2.1.352 at 162x40 (the photo run of 17/12): the idle box in auto mode, and the panel `/fast` opened. */
interface Shot { label: string; cols: number; rows: number; screen: string[]; wrapped: boolean[] }
const CONTROLS_SHOTS = JSON.parse(readFileSync(new URL('claude-controls-162x40.json', FIXTURES), 'utf8')) as Shot[]
const shotOf = (label: string): Shot => CONTROLS_SHOTS.find((s) => s.label === label)!

/** The screen as the daemon reads it: the readers of the context (screen/readers.ts, default options) fed the rows' bytes. */
async function throughReader(shot: Shot): Promise<ScreenText> {
  // A row the next one continues is padded to the last column with no line feed, so the terminal marks the next one wrapped.
  const data = shot.screen.map((r, j) => (j === shot.screen.length - 1 ? r : shot.wrapped[j + 1] ? r + ' '.repeat(Math.max(0, shot.cols - [...r].length)) : `${r}\r\n`)).join('')
  return createScreenReaders().read('p1', () => ({ data, cols: shot.cols, rows: shot.rows, start: 0, end: data.length, reset: false }))
}

describe('the mode read through the daemon\'s reader (was "Modo —" on the first read, 2.1.352)', () => {
  test('the joined screen glues the bottom rule to the status line and loses the footer; the rows read auto', async () => {
    const shot = shotOf('idle-auto')
    assert.equal(modeOfFooter(shot.screen), 'auto')
    const read = await throughReader(shot)
    assert.equal(modeOfFooter(read.screen), undefined, 'the joined screen has no bottom rule')
    assert.equal(modeOfFooter(read.rowText!), 'auto')
  })

  test('the controls read the mode from the rows of the screen the context gives', async () => {
    const read = await throughReader(shotOf('idle-auto'))
    const controls = claudeControls({ command: async () => ({ value: undefined, proven: true }), refuseOverCard: async () => {} })
    const ctx = { target: { paneId: 's1', type: 'terminal' }, screen: async () => read, io: { tryReadText: async () => undefined }, home: '', log: () => {} } as unknown as ConductorContext
    assert.deepEqual((await controls.read(ctx)).mode, { value: 'auto' })
  })
})

describe('a panel in place of the box', () => {
  test('the /fast panel of 2.1.352: its lines, and what it says (its notice)', async () => {
    const shot = shotOf('fast-panel')
    const panel = panelOf(shot.screen)
    assert.ok(panel)
    assert.equal(panel.lines[0], '↯ Fast mode')
    assert.equal(panel.says, 'Fast mode requires usage credits · /usage-credits to turn them on')
    assert.ok(!panel.lines.some((l) => /esc to cancel/.test(l)))
    assert.equal(panelReason('fast', panel), 'o modo rápido pede créditos de uso')
    assert.match(panelReason('model', panel), /^o Claude abriu um painel em vez de mudar: "Fast mode requires usage credits/)
    assert.deepEqual(panelOf((await throughReader(shot)).rowText!), panel)
  })

  test('no panel: the idle box, a busy box (esc to interrupt), every Claude fixture without an esc-to-cancel footer', () => {
    assert.equal(panelOf(shotOf('idle-auto').screen), undefined)
    assert.equal(panelOf(['● pensando', RULE, '❯ ', RULE, '  ✻ Thinking… (esc to interrupt)']), undefined)
    assert.equal(panelOf([]), undefined)
    for (const name of readdirSync(FIXTURES).filter((f) => f.startsWith('claude-'))) {
      const shots = JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')) as { label?: string; screen: string[] }[]
      shots.forEach((sh, i) => { if (!sh.screen.some((r) => /esc to cancel|enter to (?:select|confirm)/i.test(r))) assert.equal(panelOf(sh.screen), undefined, `${name}#${i}`) })
    }
  })
})

const quick: ChangeTiming = { settleMs: 20, closeMs: 20, keptMs: 5, pollMs: 1, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }

/** A context whose screen is the /fast panel until `closesAfter` esc presses (then the idle box). */
function panelContext(closesAfter: number | 'never'): { ctx: ConductorContext; keys: string[]; logs: string[] } {
  const keys: string[] = []
  const logs: string[] = []
  const panel = shotOf('fast-panel').screen
  const idle = shotOf('idle-auto').screen
  const shown = (): string[] => (closesAfter !== 'never' && keys.filter((k) => k === 'esc').length >= closesAfter ? idle : panel)
  const ctx = {
    target: { paneId: 's1', type: 'terminal', slot: { slotId: 's1' } as SlotState },
    screen: async () => ({ screen: shown(), history: [], cols: 162, rows: 40, end: 0 }),
    keys: async (k: readonly string[]) => { keys.push(...k) },
    io: { tryReadText: async () => undefined },
    home: '',
    log: (m: string) => { logs.push(m) },
  } as unknown as ConductorContext
  return { ctx, keys, logs }
}

const ASKS = new URL('../fixtures/claude-asks/', import.meta.url)
interface Ask { cols: number; rows: number; screen: string[] }
const ask = (name: string): Ask => JSON.parse(readFileSync(new URL(`${name}.json`, ASKS), 'utf8')) as Ask

/** A context that shows `before` until the command is typed, then one screen of `then` per reading (the last one stays). */
function typedContext(before: string, then: string[]): { ctx: ConductorContext; controls: ReturnType<typeof claudeControls>; keys: string[]; commands: string[]; show(...names: string[]): void } {
  const keys: string[] = []
  const commands: string[] = []
  let queue = [ask(before)]
  const ctx = {
    target: { paneId: 's1', type: 'terminal', slot: { slotId: 's1' } as SlotState },
    screen: async () => { const s = queue.length > 1 ? queue.shift()! : queue[0]!; return { screen: s.screen, history: [], cols: s.cols, rows: s.rows, end: 0 } },
    keys: async (k: readonly string[]) => { keys.push(...k) },
    io: { tryReadText: async () => undefined },
    home: '',
    log: () => {},
  } as unknown as ConductorContext
  const controls = claudeControls({
    command: async (_c, name, args): Promise<Proven<void>> => { commands.push(`/${name}${args ? ` ${args}` : ''}`); queue = then.map(ask); return { value: undefined, proven: true } },
    refuseOverCard: async () => {},
    changeTiming: quick,
  })
  return { ctx, controls, keys, commands, show: (...names) => { queue = names.map(ask) } }
}

describe('a notice its own command opened', () => {
  test('esc closes it, read again before; unavailable with the reason in Portuguese', async () => {
    const { ctx, keys, logs } = panelContext(1)
    await assert.rejects(closeNotice(ctx, 'fast', panelOf(shotOf('fast-panel').screen)!, quick), (e: unknown) =>
      e instanceof ConductError && e.code === 'unavailable' && e.message === 'o modo rápido pede créditos de uso')
    assert.deepEqual(keys, ['esc'])
    assert.match(logs.join('\n'), /controle fast: o Claude abriu um painel .*1 esc, fechado/)
  })

  test('gone before the esc: nothing pressed', async () => {
    const { ctx, keys } = panelContext(0)
    await assert.rejects(closeNotice(ctx, 'fast', panelOf(shotOf('fast-panel').screen)!, quick), ConductError)
    assert.deepEqual(keys, [])
  })

  test('one that stays: a second esc, then unavailable saying it may have stayed open; above a running turn only one', async () => {
    const { ctx, keys } = panelContext('never')
    await assert.rejects(closeNotice(ctx, 'fast', panelOf(shotOf('fast-panel').screen)!, quick), (e: unknown) =>
      e instanceof ConductError && e.code === 'unavailable' && /pode ter ficado aberto/.test(e.message))
    assert.deepEqual(keys, ['esc', 'esc'])
    const over = typedContext('F16-fast-no-meio', [])
    await assert.rejects(closeNotice(over.ctx, 'fast', panelOf(ask('F16-fast-no-meio').screen)!, quick), ConductError)
    assert.deepEqual(over.keys, ['esc'])
  })

  test('/fast that opens it is refused; the same notice after /model is not this module\'s to close: the person sees it', async () => {
    const fast = typedContext('A0-depois-do-turno', ['E1-fast-sonnet-120'])
    await assert.rejects(fast.controls.apply(fast.ctx, 'fast', true), (e: unknown) => e instanceof ConductError && e.code === 'unavailable' && /créditos de uso/.test(e.message))
    assert.ok(fast.keys.every((k) => k === 'esc') && fast.keys.length > 0)
    const model = typedContext('A0-depois-do-turno', ['E1-fast-sonnet-120'])
    assert.equal((await model.controls.apply(model.ctx, 'model', 'sonnet')).state, 'asks')
    assert.deepEqual(model.keys, [])
  })
})

describe('what came of a change', () => {
  test('a question is left open for the person, and nothing is pressed; then kept, in its words', async () => {
    const t = typedContext('A0-depois-do-turno', ['A2-model-sonnet-pergunta-120'])
    const r = await t.controls.apply(t.ctx, 'model', 'sonnet')
    assert.deepEqual([r.state, r.proven, t.keys, t.commands], ['asks', true, [], ['/model sonnet']])
    assert.equal(await r.follow!(t.ctx), undefined, 'still on the screen')
    t.show('A4-depois-do-nao-tecla-2')
    assert.deepEqual(await r.follow!(t.ctx), { value: undefined, proven: true, state: 'kept', reason: 'Continuou no Haiku 5.5' })
    assert.deepEqual(t.keys, [])
  })

  test('a question with no word after it is unconfirmed; another question of the command is asked too', async () => {
    const t = typedContext('B4-effort-max-opus-com-cache', ['C1-seletor-modelo-120'])
    const r = await t.controls.apply(t.ctx, 'model', 'sonnet')
    assert.equal(r.state, 'asks')
    t.show('A2-model-sonnet-pergunta-120')
    const next = await r.follow!(t.ctx)
    assert.equal(next?.state, 'asks')
    t.show('B4-effort-max-opus-com-cache')
    assert.deepEqual(await next!.follow!(t.ctx), { value: undefined, proven: false, state: 'unconfirmed' })
  })

  test('Claude\'s own line under the command is the proof', async () => {
    const t = typedContext('A0-depois-do-turno', ['B2-effort-max'])
    const r = await t.controls.apply(t.ctx, 'effort', 'max')
    assert.deepEqual([r.state, r.proven], ['applied', true])
  })
})

describe('a second change right after one that was kept', () => {
  type Frame = { shot: string; history?: string[] }
  /** The screen shows `before` until the command is typed, then one frame per reading (the last stays); the status file says `status.now`. */
  function again(before: string, frames: Frame[]) {
    const timing: ChangeTiming = { settleMs: 400, closeMs: 20, keptMs: 150, pollMs: 1, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }
    const status = { now: 'haiku' }
    let queue: Frame[] = [{ shot: before }]
    const ctx = {
      target: { paneId: 's1', type: 'terminal', slot: { slotId: 's1' } as SlotState },
      screen: async () => { const f = queue.length > 1 ? queue.shift()! : queue[0]!; const a = ask(f.shot); return { screen: a.screen, history: f.history ?? [], cols: a.cols, rows: a.rows, end: 0 } },
      keys: async () => {},
      io: { tryReadText: async () => JSON.stringify({ model: { id: status.now, display_name: status.now } }) },
      home: '', log: () => {},
    } as unknown as ConductorContext
    const controls = claudeControls({
      command: async (): Promise<Proven<void>> => { queue = frames; return { value: undefined, proven: true } },
      refuseOverCard: async () => {}, changeTiming: timing,
    })
    return { ctx, controls, status, show: (...f: Frame[]) => { queue = f } }
  }
  const OLD_ROW: Frame = { shot: 'A0-depois-do-turno', history: ['❯ /model haiku', '  ⎿  Kept model as Haiku 5.5'] }
  const FLASH: Frame = { shot: 'A4-depois-do-nao-tecla-2' }
  const GONE: Frame = { shot: 'A0-depois-do-turno' }
  const ASKED: Frame = { shot: 'A2-model-sonnet-pergunta-120' }

  test('the old "Kept …" (flash gone and back, a late row) is no verdict before the question: asks; yes applies, no keeps', async () => {
    for (const end of ['yes', 'no'] as const) {
      const t = again('A4-depois-do-nao-tecla-2', [FLASH, GONE, FLASH, OLD_ROW, FLASH, ASKED])
      const r = await t.controls.apply(t.ctx, 'model', 'sonnet')
      assert.equal(r.state, 'asks')
      assert.equal(await r.follow!(t.ctx), undefined, 'still on the screen')
      if (end === 'yes') {
        // The old "Kept" is still in the footer: the status file is the proof.
        t.status.now = 'sonnet'
        t.show(FLASH)
        assert.equal((await r.follow!(t.ctx))?.state, 'applied')
      } else {
        // Claude's own answer of this change: a new row under its command.
        t.show({ shot: 'A4-depois-do-nao-tecla-2', history: ['❯ /model haiku', '  ⎿  Kept model as Haiku 5.5'] })
        assert.deepEqual(await r.follow!(t.ctx), { value: undefined, proven: true, state: 'kept', reason: 'Continuou no Haiku 5.5' })
      }
    }
  })

  test('proof that arrives within keptMs beats the stale "Kept …" in the footer', async () => {
    const t = again('A4-depois-do-nao-tecla-2', [ASKED])
    const r = await t.controls.apply(t.ctx, 'model', 'sonnet')
    assert.equal(r.state, 'asks')
    t.show(FLASH)
    setTimeout(() => { t.status.now = 'sonnet' }, 40)
    assert.equal((await r.follow!(t.ctx))?.state, 'applied')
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
      changeTiming: quick,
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
    const silent = { value: undefined, proven: false, state: 'unconfirmed' }
    assert.deepEqual(await controls.apply(ctx, 'model', 'sonnet'), silent, 'the screen said nothing: not proven')
    assert.deepEqual(await controls.apply(ctx, 'effort', 'high'), silent)
    assert.deepEqual(await controls.apply(ctx, 'fast', false), { value: undefined, proven: true })
    assert.deepEqual(commands, ['/model sonnet', '/effort high'])
    assert.deepEqual(await controls.apply(ctx, 'fast', true), silent)
    assert.deepEqual(commands, ['/model sonnet', '/effort high', '/fast'])
    await assert.rejects(controls.apply(ctx, 'nope', 'x'), (e: unknown) => e instanceof ConductError && e.code === 'bad-request')
  })
})
