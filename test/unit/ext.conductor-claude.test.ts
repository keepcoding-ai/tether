// The Claude conductor (C1), unit: the screens of the sonda of 21/11 (Claude Code 2.1.330) through `detect`, and the acts against a fake
// context that records what is written (the gate's side is the daemon's, proven in the E2E). No process, no daemon, no LLM.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { claudeConductor, sendPlan, submitLine, SUBMIT_TIMING, type Submitted } from '../../extensions/conductor-claude/conductor.ts'
import { manifest } from '../../extensions/conductor-claude/daemon.ts'
import { echoGap, readClaudeScreen, readClaudeText, sameLine } from '../../extensions/conductor-claude/screen.ts'
import { ConductError } from '../../extensions/for-agents/conductor-api.ts'
import type { ConductorContext, ScreenText } from '../../extensions/for-agents/conductor-api.ts'
import type { OpeningWatch } from '../../extensions/for-agents/opening.ts'
import { createScreenReaders } from '../../extensions/for-agents/screen/index.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const RULE = '─'.repeat(112)
const DASH = '╌'.repeat(112)
const HEAD = [' ▐▛███▛█   Claude Code v2.1.330', '▝▜██████▀  Haiku 5.5 · Claude Ultra', ' ▝▝   ▝▝   ~\\work\\bench']
const prompt = (footer: string, draft = ''): string[] => [RULE, `❯ ${draft}`, RULE, `  ${footer}`]

const IDLE = [...HEAD, '❯ Reply with only the word TWO', '● TWO', '✻ Baked for 1s · done 13:46', ...prompt('⏵⏵ auto mode on (shift+tab to cycle)')]
const BUSY = [...HEAD, '❯ Use the Bash tool to run exactly this command: node -e "setTimeout(()=>{},40000)"', '● Running node sleep command for 40 seconds', '  ⎿  $ node -e "setTimeout(()=>{},40000)"', '· Clauding… (6s · ↓ 99 tokens)', ...prompt('⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt')]
const INTERRUPTED = [...HEAD, '❯ Use the Bash tool to run exactly this command: node -e "setTimeout(()=>{},40000)"', '  No result recorded for 1 call', '  ⎿  $ node -e "setTimeout(()=>{},40000)"', '  ⎿  Interrupted · What should Claude do instead?', ...prompt('⏵⏵ auto mode on (shift+tab to cycle)')]
const PERMISSION = [
  ...HEAD, '❯ Use the Bash tool to run exactly: mkdir probe-dir-A', '● Creating directory probe-dir-A', '  ⎿  $ mkdir probe-dir-A',
  RULE, ' Bash command', ' Tip: auto mode handles these prompts for you — choose "switch to auto mode" below', ' Create directory probe-dir-A', DASH, ' mkdir probe-dir-A', DASH,
  ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and always allow access to', '      \\work\\bench', '      from this project',
  '   3. Yes, and switch to auto mode · auto mode handles these prompts for you', '   4. No', '', ' Esc to cancel · Tab to amend',
]
const PERMISSION_NPM = [
  ...HEAD, RULE, ' Bash command', ' Print npm version', DASH, ' npm --version', DASH, ' This command requires approval', ' Do you want to proceed?',
  ' ❯ 1. Yes', '   2. Yes, and don’t ask again for: npm *', '   3. Yes, and switch to auto mode · auto mode handles these prompts for you', '   4. No', ' Esc to cancel · Tab to amend',
]
const PERMISSION_NO_ALWAYS = [
  ...HEAD, RULE, ' Bash command', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and switch to auto mode · auto mode handles these prompts for you', '   3. No', ' Esc to cancel · Tab to amend',
]
const QUESTION = [
  ...HEAD, '❯ Use the AskUserQuestion tool to ask me whether I prefer red or blue. Do nothing else.',
  RULE, ' ☐ Color', '', 'Do you prefer red or blue?', '', '❯ 1. Red', '     Choose red', '  2. Blue', '     Choose blue', '  3. Type something.', RULE, '  4. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel',
]
const TRUST = [
  RULE, ' Accessing workspace:', ' \\work\\bench', '', ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source', " project, or work from your team). If not, take a moment to review what's in this folder first.",
  '', " Claude Code'll be able to read, edit, and execute files here.", '', ' Security guide', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel',
]
const TRUST_ON_YES = TRUST.map((r) => r.replace(' ❯ No, exit', '   No, exit').replace('   Yes, I trust', ' ❯ Yes, I trust'))
// Claude Code 2.1.348 launched by `hands launch claude` (issue #83): the hands' line on top, the plugins warning, a lowercase footer.
const TRUST_HANDS = [
  'launch: claude with Agent on http://localhost:47781', RULE, ' Accessing workspace:', '', ' C:\\Users\\x\\work', '',
  ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source',
  " project, or work from your team). If not, take a moment to review what's in this folder first.", '',
  " Claude Code'll be able to read, edit, and execute files here.", '', ' ⚠ This folder adds skills or plugins', '',
  ' Files here can run code and change settings without asking. Security guide: https://code.claude.com/docs/en/security', '',
  ' ❯ No, exit', '   Yes, I trust this folder', '', ' enter to confirm · esc to cancel',
]
const PASTED = [...HEAD, RULE, '❯ [Pasted text #1 +14 lines]', RULE, '  paste again to expand']

// The box of Claude Code 2.1.337 at 100 columns (sonda of 05/12, captured headless): the text is 96 columns wide.
const R100 = '─'.repeat(100)
const HEAD337 = [' ▐▛███▛█   Claude Code v2.1.337', '▝▜██████▀  Opus 5.5 with low effort · Claude Ultra', ' ▝▝   ▝▝   ~\\work\\bench', '', '']
const FOOT = '  ⏵⏵ auto mode on (shift+tab to cycle)                                ctrl+y to paste deleted text'
const box337 = (...inner: string[]): string[] => [...HEAD337, R100, ...inner, R100, FOOT]
const R57 = '─'.repeat(57)
const LONG = 'Use the Bash tool to run exactly this command and then report the full output back to me word by word please thanks a lot'

describe('conductor-claude: the screens of the sonda', () => {
  test('permission card: all its options: yes, always (the text varies) and no by name, the auto-mode one by its number', () => {
    const s = readClaudeScreen(PERMISSION)
    assert.equal(s.kind, 'permission')
    if (s.kind !== 'permission') return
    assert.equal(s.card.title, 'Bash command')
    assert.deepEqual(s.card.options.map((o) => o.id), ['yes', 'always', '3', 'no'])
    assert.match(s.card.options[1]!.label, /^Yes, and always allow access to .*from this project$/)
    assert.match(s.card.text, /mkdir probe-dir-A/)
    assert.match(s.card.text, /Do you want to proceed\?/)
    assert.doesNotMatch(s.card.text, /Esc to cancel/)
    assert.doesNotMatch(s.card.text, /Creating directory/)
  })

  test("the \"don't ask again\" wording of the sonda's first screen is also `always`", () => {
    const s = readClaudeScreen(PERMISSION_NPM)
    assert.equal(s.kind, 'permission')
    if (s.kind === 'permission') assert.deepEqual(s.card.options.map((o) => o.id), ['yes', 'always', '3', 'no'])
  })

  test('question of the agent: numbered options with the descriptions, told from a permission by the footer', () => {
    const s = readClaudeScreen(QUESTION)
    assert.equal(s.kind, 'question')
    if (s.kind !== 'question') return
    assert.equal(s.card.title, 'Color')
    assert.deepEqual(s.card.options.map((o) => o.id), ['1', '2', '3', '4'])
    assert.equal(s.card.options[0]!.label, 'Red · Choose red')
    assert.equal(s.card.options[3]!.label, 'Chat about this')
  })

  test('trust dialog: a dialog, with its two unnumbered options', () => {
    const s = readClaudeScreen(TRUST)
    assert.equal(s.kind, 'dialog')
    if (s.kind === 'dialog') assert.deepEqual(s.card.options.map((o) => o.label), ['No, exit', 'Yes, I trust this folder'])
  })

  test('busy, idle, interrupted, and a text it does not know', () => {
    assert.equal(readClaudeScreen(BUSY).kind, 'busy')
    assert.equal(readClaudeScreen(IDLE).kind, 'idle')
    assert.equal(readClaudeScreen(INTERRUPTED).kind, 'interrupted')
    assert.equal(readClaudeScreen(PASTED).kind, 'idle', 'a draft pasted in the box and not sent: nothing is running')
    assert.equal(readClaudeScreen(['', '']).kind, 'unknown')
    assert.equal(readClaudeScreen(['PS C:\\> dir']).kind, 'unknown')
  })

  test('boxText: the text in the prompt box, empty for the placeholder, wrapped rows joined, a newline kept', () => {
    assert.deepEqual(readClaudeScreen(box337('❯')), { kind: 'idle', boxText: '' })
    assert.deepEqual(readClaudeScreen(box337('❯ Try "fix typecheck errors"')), { kind: 'idle', boxText: '' }, 'the placeholder is an empty box')
    assert.deepEqual(readClaudeScreen(box337('❯ hello world')), { kind: 'idle', boxText: 'hello world' })
    assert.deepEqual(readClaudeScreen(box337('❯   indented text')), { kind: 'idle', boxText: '  indented text' })
    const wrapped = box337('❯ Use the Bash tool to run exactly this command and then report the full output back to me word by', '  word please thanks a lot')
    assert.deepEqual(readClaudeScreen(wrapped), { kind: 'idle', boxText: LONG }, 'a two-row box is not unknown; the wrap is joined')
    const hard = box337(`❯ ${'x'.repeat(96)}`, `  ${'x'.repeat(34)}`)
    assert.deepEqual(readClaudeScreen(hard), { kind: 'idle', boxText: 'x'.repeat(130) }, 'a word split hard is glued back')
    const newline = box337('❯ first line', '  second line')
    assert.deepEqual(readClaudeScreen(newline), { kind: 'idle', boxText: 'first line\nsecond line' })
    const stacked = box337('❯ /compact Also retain the decisions and the paths of context-x.md please', '  /compact Also retain the decisions and the paths of context-x.md please')
    assert.equal(readClaudeScreen(stacked).boxText, '/compact Also retain the decisions and the paths of context-x.md please\n/compact Also retain the decisions and the paths of context-x.md please', 'two glued copies of a command read as two lines')
    assert.equal(readClaudeScreen(IDLE).boxText, '')
    assert.equal(readClaudeScreen(PASTED).boxText, '[Pasted text #1 +14 lines]')
    assert.deepEqual(readClaudeScreen([...HEAD337, R100, '❯ draft', R100, '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt']), { kind: 'busy', boxText: 'draft' })
    assert.deepEqual(readClaudeScreen([...INTERRUPTED.slice(0, -4), R100, '❯ next', '  thing', R100, FOOT]), { kind: 'interrupted', boxText: 'next\nthing' })
  })

  test('boxText of a named session: the title rides on the top rule (Claude Code 2.1.337, the live failure of 06/12)', () => {
    // The tail of the screen of a pane whose session is named "stacking-input", read from the daemon on 06/12: the top rule
    // carries the title, the empty box is `❯` + NBSP, and under the bottom rule come the statusline, the mode line and the
    // list of background agents.
    const named = [
      ...HEAD337, '✻ Waiting for 1 background agent to finish', '',
      `${'─'.repeat(147)} stacking-input ─`, '❯\u00a0', '─'.repeat(164),
      '  Opus 5.5  effort: low  C:\\atrium', '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ↓ to manage', '',
      '  ● main', `  ◯ Knot  Reading lib.mjs and shot.mjs${' '.repeat(97)}1m 38s · ↓ 88.8k tokens  `, '',
    ]
    assert.deepEqual(readClaudeScreen(named), { kind: 'idle', boxText: '' }, 'an empty box under a titled rule is an empty box, not unknown')
    const draft = named.map((r) => (r === '❯\u00a0' ? '❯ /compact keep it' : r))
    assert.deepEqual(readClaudeScreen(draft), { kind: 'idle', boxText: '/compact keep it' })
    // The prompt mark is followed by a NO-BREAK SPACE (U+00A0) on the real screen, not a space: the placeholder and a typed line.
    const nbsp = (row: string): string[] => named.map((r) => (r === '❯\u00a0' ? row : r))
    assert.deepEqual(readClaudeScreen(nbsp('❯\u00a0Try "how do I log an error?"')), { kind: 'idle', boxText: '' }, 'the placeholder after an NBSP is an empty box')
    assert.deepEqual(readClaudeScreen(nbsp('❯\u00a0/compact keep it')), { kind: 'idle', boxText: '/compact keep it' }, "the NBSP is the mark, not the text")
    const prose = [...HEAD337, '──── a line of prose with dashes', '❯ hi', R100, FOOT]
    assert.equal(readClaudeScreen(prose).kind, 'unknown', 'a row that only starts with dashes is not a titled rule')
  })

  test('boxText at 57 columns: a long path ending a row is not a word split hard (Claude Code 2.1.339, the not-echoed of 08/12)', () => {
    // Captured headless (node-pty + the vendored xterm, rows unjoined as the conductor reads them) from Claude Code 2.1.339 at
    // 57 columns, the box 53 wide, after a bracketed paste of the line. Claude wraps like wrap-ansi with `hard`: a word longer
    // than the row is split where it stands (x1) or moved down first when that saves a break (x5); a word that fits moves down.
    const at57 = (...box: string[]): string[] => [...HEAD337, R57, ...box, R57, '  ⏵⏵ auto mode on (shift+tab to cycle)']
    const x1 = '/compact Also retain the information in C:/atrium/mind/effort/on/tether-desempenho-da-telaa/acordar.md. Keep the milestones and the decisions.'
    const split = at57(
      '❯\u00a0/compact Also retain the information in C:/atrium/min  ',
      '  d/effort/on/tether-desempenho-da-telaa/acordar.md.     ',
      '  Keep the milestones and the decisions.')
    assert.deepEqual(readClaudeScreen(split), { kind: 'idle', boxText: x1 }, 'the row under the split path is not full: "Keep" moved down and took a space')
    const x5 = '/compact Also retain the information in C:/atrium/mind/effort/on/tether-desempenho-da-telaaaaaa/acordar.md. Keep the milestones and the decisions.'
    const moved = at57(
      '❯\u00a0/compact Also retain the information in',
      '  C:/atrium/mind/effort/on/tether-desempenho-da-telaaaa  ',
      '  aa/acordar.md. Keep the milestones and the decisions.')
    assert.deepEqual(readClaudeScreen(moved), { kind: 'idle', boxText: x5 }, 'the long path moved down whole took a space; its hard split (a full row) is glued')
    // A full row whose last word ends at the edge, then a long word, reads as a split: the echo forgives that space, and only it.
    assert.equal(sameLine('see C:/a/very/long/pathC:/b', 'see C:/a/very/long/path C:/b'), true)
    assert.equal(sameLine('see C:/a\nC:/b', 'see C:/a C:/b'), false, 'a newline is not a wrap')
    assert.equal(sameLine(undefined, 'x'), false)
  })

  test('boxText: a suggestion shown faint after the mark is an empty box; a typed draft is the text', () => {
    const rows = box337('❯ pode rodar; só origem no H2b')
    const at = rows.findIndex((r) => r.startsWith('❯'))
    const faint = rows.map((_, i) => i === at)
    assert.deepEqual(readClaudeScreen(rows, faint), { kind: 'idle', boxText: '' }, 'a faint suggestion is not a draft')
    assert.deepEqual(readClaudeScreen(rows, rows.map(() => false)), { kind: 'idle', boxText: 'pode rodar; só origem no H2b' }, 'the same text in the normal style is a draft')
    assert.deepEqual(readClaudeScreen(rows), { kind: 'idle', boxText: 'pode rodar; só origem no H2b' }, 'no style information: the text counts, as before')
    const two = box337('❯ Use the Bash tool to run exactly this command and then report the full output back to me word by', '  word please thanks a lot')
    assert.deepEqual(readClaudeScreen(two, two.map((_, i) => i === at || i === at + 1)), { kind: 'idle', boxText: '' }, 'a faint suggestion of two rows is empty too')
    assert.equal(readClaudeScreen(two, two.map((_, i) => i === at)).boxText, LONG, 'only one faint row of two: it is a draft')
  })

  test('an old card in the scrollback above an idle screen is not a card', () => {
    const rows = ['  Do you want to proceed?', '  ❯ 1. Yes', '    2. No', ' Esc to cancel · Tab to amend', ...IDLE]
    assert.equal(readClaudeScreen(rows).kind, 'idle')
  })
})

// ---- the acts, against a fake context ----------------------------------------------------------------------------
function fakeCtx(screens: string[][], files: Record<string, string> = {}): { ctx: ConductorContext; writes: { data: string; waitMs?: number }[]; keys: { keys: string[]; gapMs?: number }[] } {
  let i = 0
  const writes: { data: string; waitMs?: number }[] = []
  const keys: { keys: string[]; gapMs?: number }[] = []
  const slot = { slotId: 'p1', kind: 'claude', status: 'running', cwd: '\\work' } as unknown as SlotState
  const ctx: ConductorContext = {
    target: { paneId: 'p1', type: 'terminal', slot },
    slot: () => slot,
    agent: undefined,
    screen: async (): Promise<ScreenText> => ({ screen: screens[Math.min(i, screens.length - 1)]!, history: [], cols: 120, rows: 40, end: 0 }),
    write: async (c) => { writes.push(...c) },
    // The next screen of the script appears after a key (the agent reacting).
    keys: async (k, o) => { keys.push({ keys: [...k], ...(o?.gapMs !== undefined ? { gapMs: o.gapMs } : {}) }); i++ },
    io: { tryReadText: async (p: string) => files[p.split(/[\\/]/).pop()!] } as unknown as ConductorContext['io'],
    home: 'C:\\home',
    log: () => {},
  }
  return { ctx, writes, keys }
}
// A Claude prompt box that reacts to the bytes: Ctrl+E Ctrl+U deletes one row, a bracketed paste lands in the box (or not, with
// `echo: false`), and each Enter does what `enters` says (default: submits, the box empties).
const PS = '\x1b[200~'
const PE = '\x1b[201~'
const CLR = '\x05\x15'
const FAST = { ...SUBMIT_TIMING, pollMs: 1, echoMs: 40, enterMs: 20, clearStepMs: 10 }
function boxSim(o: { box?: string; echo?: boolean; enters?: ('submit' | 'newline' | 'ignore')[]; busy?: boolean; title?: string } = {}): { ctx: ConductorContext; writes: string[]; box: () => string } {
  let box = o.box ?? ''
  let enter = 0
  const writes: string[] = []
  const foot = o.busy ? '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt' : FOOT
  const { ctx } = fakeCtx([IDLE])
  ctx.screen = async (): Promise<ScreenText> => {
    const rows = box.split('\n').map((r, i) => (i === 0 ? (r === '' ? '❯' : `❯ ${r}`) : `  ${r}`))
    const top = o.title ? `${'─'.repeat(100 - o.title.length - 3)} ${o.title} ─` : R100
    return { screen: [...HEAD337, top, ...rows, R100, foot], history: [], cols: 100, rows: 30, end: 0 }
  }
  ctx.write = async (chunks) => {
    for (const { data } of chunks) {
      writes.push(data)
      if (data.startsWith(CLR)) {
        for (let n = data.length / CLR.length; n > 0; n--) { const rows = box.split('\n'); rows.pop(); box = rows.join('\n') }
      } else if (data.startsWith(PS)) {
        if (o.echo !== false) box += data.slice(PS.length, -PE.length)
      } else if (data === '\r') {
        const what = o.enters?.[enter++] ?? 'submit'
        if (what === 'submit') box = ''
        else if (what === 'newline') box += '\n'
      }
    }
  }
  return { ctx, writes, box: () => box }
}
/** An opening whose time passes by itself, watched until `ms`: what it told, and how it ended. */
function watched(ms: number): { watch: OpeningWatch; told: string[][] } {
  let t = 0
  const told: string[][] = []
  return { told, watch: { clock: { now: () => t, sleep: async (n) => { t += n } }, stopped: () => t > ms, standing: (rows) => { told.push(rows) } } }
}

const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => p.then(() => undefined, (e: { code?: string }) => e.code)

describe('conductor-claude: the acts', () => {
  test('matches a claude pane only; type, keys and read are left to the terminal conductor', () => {
    assert.equal(manifest.id, 'conductor-claude')
    assert.deepEqual(manifest.requires, ['for-agents'])
    assert.equal(claudeConductor.match({ paneId: 'a', type: 'terminal', slot: { kind: 'claude' } as SlotState }), 10)
    assert.equal(claudeConductor.match({ paneId: 'a', type: 'terminal', slot: { kind: 'soul' } as SlotState }), undefined)
    assert.equal(claudeConductor.match({ paneId: 'a', type: 'note' }), undefined)
    assert.equal(claudeConductor.watch, true)
    for (const absent of ['read', 'type', 'keys']) assert.equal((claudeConductor as unknown as Record<string, unknown>)[absent], undefined)
    assert.deepEqual(claudeConductor.capabilities.map((c) => c.id), ['send', 'interrupt', 'answer', 'command'])
  })

  test('send: one line is submitted through the box; several lines are a bracketed paste, 400 ms, Enter', async () => {
    assert.deepEqual(sendPlan('olá'), { line: 'olá' })
    assert.deepEqual(sendPlan('a\nb\n'), { chunks: [{ data: '\x1b[200~a\rb\x1b[201~' }, { data: '\r', waitMs: 400 }] })
    assert.deepEqual(sendPlan('x\x1b[201~y'), { line: 'x[201~y' }, 'an escape in the text never reaches the terminal')
    assert.throws(() => sendPlan('  \n'), { code: 'bad-request' })
    const f = fakeCtx([IDLE])
    const r = await claudeConductor.send!(f.ctx, 'um\ndois')
    assert.equal(r.proven, true)
    assert.equal(f.writes.length, 2)
    const one = boxSim()
    assert.deepEqual(await claudeConductor.send!(one.ctx, 'olá'), { value: undefined, proven: true })
    assert.deepEqual(one.writes, [`${PS}olá${PE}`, '\r'])
  })

  test('send and command write nothing over a card', async () => {
    const f = fakeCtx([PERMISSION])
    assert.equal(await codeOf(claudeConductor.send!(f.ctx, '1')), 'busy')
    assert.equal(await codeOf(claudeConductor.command!(f.ctx, 'compact')), 'busy')
    assert.deepEqual(f.writes, [])
  })

  test('answer: yes, always and no are the digits of the options as read on the screen; a number is itself; no card is no-request', async () => {
    for (const [choice, digit] of [['yes', '1'], ['always', '2'], ['no', '4'], ['3', '3']] as const) {
      const f = fakeCtx([PERMISSION])
      await claudeConductor.answer!(f.ctx, choice)
      assert.deepEqual(f.writes, [{ data: digit }], choice)
    }
    assert.equal(await codeOf(claudeConductor.answer!(fakeCtx([PERMISSION]).ctx, '9')), 'bad-request')
    assert.equal(await codeOf(claudeConductor.answer!(fakeCtx([IDLE]).ctx, 'yes')), 'no-request')
    const q = fakeCtx([QUESTION])
    await claudeConductor.answer!(q.ctx, '2')
    assert.deepEqual(q.writes, [{ data: '2' }])
    const no = fakeCtx([QUESTION])
    await claudeConductor.answer!(no.ctx, 'no')
    assert.deepEqual(no.keys, [{ keys: ['esc'] }])
    assert.equal(await codeOf(claudeConductor.answer!(fakeCtx([QUESTION]).ctx, 'yes')), 'bad-request')
    assert.equal(await codeOf(claudeConductor.answer!(fakeCtx([PERMISSION_NO_ALWAYS]).ctx, 'always')), 'unsupported')
    const s = fakeCtx([PERMISSION])
    assert.equal(await codeOf(claudeConductor.answer!(s.ctx, 'session')), 'unsupported')
    assert.deepEqual([s.writes, s.keys], [[], []])
    const npm = fakeCtx([PERMISSION_NPM])
    await claudeConductor.answer!(npm.ctx, 'always')
    assert.deepEqual(npm.writes, [{ data: '2' }])
  })

  test('interrupt: one esc, then rereads the screen: stopped when the turn is no longer running', async () => {
    const f = fakeCtx([BUSY, INTERRUPTED])
    const r = await claudeConductor.interrupt!(f.ctx)
    assert.deepEqual(r, { value: { stopped: true }, proven: true })
    assert.deepEqual(f.keys, [{ keys: ['esc'] }])
  })

  test('command: the slash line pasted, Enter once the box shows it, proven when the box let it go (idle or busy)', async () => {
    const f = boxSim()
    assert.deepEqual(await claudeConductor.command!(f.ctx, 'compact'), { value: undefined, proven: true })
    assert.deepEqual(f.writes, [`${PS}/compact${PE}`, '\r'])
    const b = boxSim({ busy: true })
    assert.equal((await claudeConductor.command!(b.ctx, 'model', 'haiku')).proven, true)
    assert.deepEqual(b.writes, [`${PS}/model haiku${PE}`, '\r'])
    assert.equal(await codeOf(claudeConductor.command!(fakeCtx([IDLE]).ctx, '../x')), 'bad-request')
  })

  test('submitLine on a named session: the titled top rule is a box, the line goes (was `unreadable` before any byte)', async () => {
    const sim = boxSim({ title: 'stacking-input' })
    const line = '/compact Also retain the information in C:/atrium/.tmp/context-stacking-input.md (live test of the box fix)'
    assert.deepEqual(await submitLine(sim.ctx, line, FAST), { submitted: true })
    assert.deepEqual(sim.writes, [`${PS}${line}${PE}`, '\r'])
  })

  test('an unreadable box says why: the failed check and the outline of the screen, with no text in it', async () => {
    const rule = '─'.repeat(50)
    const screen = ['segredo do usuario', '', rule, '  sem a marca de prompt', '', rule, '  ⏵⏵ auto mode on']
    const seen = readClaudeScreen(screen, undefined, 50)
    assert.equal(seen.boxText, undefined)
    assert.deepEqual(seen.unreadable, { code: 'rule-without-prompt', shape: '50x7; rules@[2,5]; prompt@[]; tail=o_RI_RI' })
    assert.doesNotMatch(JSON.stringify(seen.unreadable), /segredo|prompt de|auto mode/)
    assert.equal(readClaudeScreen(['hello'], undefined, 50).unreadable?.code, 'no-rule')
    assert.equal(readClaudeScreen(['❯ x', 'y'], undefined, 50).unreadable?.code, 'prompt-without-top-rule')
    assert.equal(readClaudeScreen([rule, '❯ x', 'fora', rule], undefined, 50).unreadable?.code, 'row-not-indented')
    assert.equal(readClaudeScreen(['', ''], undefined, 50).unreadable?.code, 'blank-screen')
    assert.equal(readClaudeScreen([rule, '❯', rule], undefined, 50).unreadable, undefined)
    // The log line of the submit carries it; the reason of the result stays `unreadable`.
    const { ctx, logs } = (() => { const f = fakeCtx([IDLE]); const logs: string[] = []; f.ctx.log = (m) => { logs.push(m) }; return { ctx: f.ctx, logs } })()
    ctx.screen = async (): Promise<ScreenText> => ({ screen, history: [], cols: 50, rows: 7, end: 0 })
    assert.deepEqual(await submitLine(ctx, 'oi', FAST), { submitted: false, reason: 'unreadable', dirty: false })
    assert.deepEqual(logs, ['submit: não enviado (unreadable: rule-without-prompt; 50x7; rules@[2,5]; prompt@[]; tail=o_RI_RI) — próximo passo: read_screen desta guia'])
  })

  test('a 5-row pane that shows only the top rule (50x5, no `❯` row): refused as unreadable, nothing typed (decision: the tether refuses, never reads blind)', async () => {
    const rule = '─'.repeat(50)
    const f = fakeCtx([IDLE])
    const logs: string[] = []
    f.ctx.log = (m) => { logs.push(m) }
    f.ctx.screen = async (): Promise<ScreenText> => ({ screen: ['', '', '', rule, ''], history: [], cols: 50, rows: 5, end: 0 })
    assert.deepEqual(await submitLine(f.ctx, '/compact', FAST), { submitted: false, reason: 'unreadable', dirty: false })
    assert.deepEqual(f.writes, [])
    assert.match(logs.join(), /unreadable: rule-without-prompt; 50x5/)
    const r = await claudeConductor.command!(f.ctx, 'compact') as Submitted
    assert.deepEqual(r.unsent, { reason: 'unreadable', dirty: false })
    assert.deepEqual(f.writes, [])
  })

  test('submitLine at 57 columns: a compact line with a long path is echoed and goes (was `not-echoed` with the box clean)', async () => {
    // The box after the paste is the capture of Claude Code 2.1.339 at 57 columns (see the boxText test of the same day).
    const line = '/compact Also retain the information in C:/atrium/mind/effort/on/tether-desempenho-da-telaa/acordar.md. Keep the milestones and the decisions.'
    const rows = ['❯\u00a0/compact Also retain the information in C:/atrium/min  ', '  d/effort/on/tether-desempenho-da-telaa/acordar.md.     ', '  Keep the milestones and the decisions.']
    let box: string[] = ['❯\u00a0']
    const writes: string[] = []
    const { ctx } = fakeCtx([IDLE])
    ctx.screen = async (): Promise<ScreenText> => ({ screen: [...HEAD337, R57, ...box, R57, '  ⏵⏵ auto mode on (shift+tab to cycle)'], history: [], cols: 57, rows: 30, end: 0 })
    ctx.write = async (chunks) => {
      for (const { data } of chunks) {
        writes.push(data)
        if (data === `${PS}${line}${PE}`) box = rows
        else if (data === '\r' || data.startsWith(CLR)) box = ['❯\u00a0']
      }
    }
    assert.deepEqual(await submitLine(ctx, line, FAST), { submitted: true })
    assert.deepEqual(writes, [`${PS}${line}${PE}`, '\r'])
  })

  test('submitLine at 47 columns: the space after a full row opens the next row unseen; the word that wrapped for it is not a newline (was `not-echoed` with 361 = 361, 662188b9 of 09/12)', async () => {
    // Capture of Claude Code 2.1.341 at 47x30 (node-pty + the vendored xterm, one line per screen row): Claude wraps like
    // wrap-ansi with `trim: false` and trims when it draws, so after the full 6th row the space takes a column of the 7th row
    // (36 seen) and the next word, which the eye says fits, went down. The old reading put a newline there: 361 = 361, not same.
    const [shot] = JSON.parse(readFileSync(new URL('../fixtures/screen/claude-lead-space-47x30.json', import.meta.url), 'utf8')) as { cols: number; rows: number; line: string; screen: string[]; ghost: boolean[] }[]
    const line = shot!.line
    assert.equal(line.length, 361)
    const seen = readClaudeScreen(shot!.screen, shot!.ghost, shot!.cols)
    assert.equal(seen.boxText, line, 'the box reads the pasted line, with no newline')
    const prompt = shot!.screen.findIndex((r) => r.startsWith('❯'))
    const bottom = shot!.screen.findIndex((r, j) => j > prompt && r.startsWith('─'))
    const empty = shot!.screen.flatMap((r, j) => (j === prompt ? ['❯\u00a0'] : j > prompt && j < bottom ? [] : [r]))
    let shown = empty
    const writes: string[] = []
    const logs: string[] = []
    const { ctx } = fakeCtx([IDLE])
    ctx.log = (m) => { logs.push(m) }
    ctx.screen = async (): Promise<ScreenText> => ({ screen: shown, ghost: shown.map(() => false), history: [], cols: 47, rows: 30, end: 0 })
    ctx.write = async (chunks) => {
      for (const { data } of chunks) {
        writes.push(data)
        if (data === `${PS}${line}${PE}`) shown = shot!.screen
        else if (data === '\r' || data.startsWith(CLR)) shown = empty
      }
    }
    assert.deepEqual(await submitLine(ctx, line, FAST), { submitted: true }, logs.join('\n'))
    assert.deepEqual(writes, [`${PS}${line}${PE}`, '\r'])
  })

  test('echoGap: the failed check of the echo and where, as positions and char classes, never the text', () => {
    assert.equal(echoGap('abc def', 'abc def'), undefined)
    assert.equal(echoGap(undefined, 'x'), 'caixa ilegível')
    assert.equal(echoGap('abc\ndef', 'abc def'), 'quebra de linha na caixa @[3] onde a linha tem espaço (dobra lida como quebra)')
    assert.equal(echoGap('abc', 'abc def'), 'comprimento difere (3 de 7): primeira diferença @3 (fim por espaço)')
    assert.equal(echoGap('abç dxf', 'abc def'), 'conteúdo difere em 2 posição(ões) @[2,5]; a primeira: letra por ascii')
    assert.equal(echoGap('xy', 'abc def', 2), 'caixa cortada (2 linha(s) acima): o fim visível não é o fim da linha')
    for (const g of [echoGap('segredo\nx', 'segredo x'), echoGap('segredo', 'segredo y')]) assert.doesNotMatch(g!, /segredo/)
  })

  test('submitLine in a short pane: a cut box (`↑ N more`, no `❯` row) shows the line by its tail, and the Enter goes (was `not-echoed`)', async () => {
    // Capture of Claude Code 2.1.340 at 49x14: the boot screen (empty box) and the box after the paste (its tail only).
    const shots = JSON.parse(readFileSync(new URL('../fixtures/screen/claude-box-cut-49x14.json', import.meta.url), 'utf8')) as { label: string; cols: number; rows: number; screen: string[]; ghost: boolean[] }[]
    const boot = shots.find((x) => x.label === 'boot')!
    const cut = shots.find((x) => x.label === 'L1')!
    assert.deepEqual(readClaudeScreen(cut.screen, cut.ghost).kind, 'idle')
    const line = '/compact Also retain the information in C:/atrium/.tmp/context-tether-god.md. Read mind/effort/on/mesa-tether/wake.md in full on waking.'
    let shown = boot
    const writes: string[] = []
    const { ctx } = fakeCtx([IDLE])
    ctx.screen = async (): Promise<ScreenText> => ({ screen: shown.screen, history: [], cols: shown.cols, rows: shown.rows, end: 0, ghost: shown.ghost } as ScreenText)
    ctx.write = async (chunks) => {
      for (const { data } of chunks) {
        writes.push(data)
        if (data.startsWith(PS)) shown = cut
        else if (data === '\r') shown = boot
      }
    }
    assert.deepEqual(await submitLine(ctx, line, FAST), { submitted: true })
    assert.deepEqual(writes, [`${PS}${line}${PE}`, '\r'])
  })

  test('submitLine at 47 columns through the real reader: a full row Claude pads to the last column wraps the next one (isWrapped), and the rule glued to the `❯` row is still the top of the box (was `no-rule`, sonda 2.1.341 of 09/12)', async () => {
    // Capture of Claude Code 2.1.341 at 47x30, one line per screen row with the isWrapped flag of each (the box text ciphered).
    // Claude fills its rows to the last column, so the row after a full one (the top rule, the `❯` row, the bottom rule) is
    // marked wrapped; the joined reading glued `─…─❯ …` and `─…─  ⏵⏵ …` and the box was not found.
    const shots = JSON.parse(readFileSync(new URL('../fixtures/screen/claude-wrapped-rule-47x30.json', import.meta.url), 'utf8')) as { label: string; cols: number; rows: number; line: string; screen: string[]; wrapped: boolean[] }[]
    // The bytes that rebuild the rows and their flags: a row the next one continues is padded to the last column, no line feed.
    const bytesOf = (rows: readonly string[], wrapped: readonly boolean[], cols: number): string =>
      rows.map((r, j) => (j === rows.length - 1 ? r : wrapped[j + 1] ? r + ' '.repeat(Math.max(0, cols - [...r].length)) : `${r}\r\n`)).join('')
    // The screen as the conductor gets it: the readers of the context (screen/readers.ts, default options), fed those bytes.
    const read = async (rows: readonly string[], wrapped: readonly boolean[], cols: number, h: number): Promise<ScreenText> => {
      const data = bytesOf(rows, wrapped, cols)
      return createScreenReaders().read('p1', () => ({ data, cols, rows: h, start: 0, end: data.length, reset: false }))
    }
    for (const shot of shots) {
      const prompt = shot.screen.findIndex((r) => r.startsWith('❯'))
      const bottom = shot.screen.findIndex((r, j) => j > prompt && r.startsWith('─'))
      assert.ok(shot.wrapped[prompt] && shot.wrapped[bottom + 1], `${shot.label}: the \`❯\` row and the footer are wrapped rows`)
      const keep = (j: number): boolean => j <= prompt || j >= bottom
      const full = await read(shot.screen, shot.wrapped, shot.cols, shot.rows)
      const empty = await read(shot.screen.flatMap((r, j) => (j === prompt ? ['❯\u00a0'] : keep(j) ? [r] : [])), shot.wrapped.filter((_, j) => keep(j)), shot.cols, shot.rows)
      let shown = empty
      const writes: string[] = []
      const logs: string[] = []
      const { ctx } = fakeCtx([IDLE])
      ctx.log = (m) => { logs.push(m) }
      ctx.screen = async (): Promise<ScreenText> => shown
      ctx.write = async (chunks) => {
        for (const { data } of chunks) {
          writes.push(data)
          if (data === `${PS}${shot.line}${PE}`) shown = full
          else if (data === '\r' || data.startsWith(CLR)) shown = empty
        }
      }
      assert.deepEqual(await submitLine(ctx, shot.line, FAST), { submitted: true }, `${shot.label}\n${logs.join('\n')}`)
      assert.deepEqual(writes, [`${PS}${shot.line}${PE}`, '\r'], shot.label)
    }
  })

  test('the box above a list of background agents is found: the list under it pushes the bottom rule past the last 8 rows (was `unreadable`)', () => {
    // Capture of Claude Code 2.1.340 at 120x30: 8 background subagents and 9 shells; under the box the footer, a blank row,
    // `● main`, five agent rows and `↓ 3 more`; the box shows a faint suggestion (ghost), which is not typed text.
    const [shot] = JSON.parse(readFileSync(new URL('../fixtures/screen/claude-bg-tasks-120x30.json', import.meta.url), 'utf8')) as { cols: number; rows: number; screen: string[]; ghost: boolean[] }[]
    assert.deepEqual(readClaudeScreen(shot!.screen, shot!.ghost), { kind: 'idle', boxText: '' })
  })

  test('a box cut at the bottom of a short pane (no bottom rule, no footer) is found and reads empty (was `unreadable`)', () => {
    // Capture of Claude Code 2.1.340 at 50x7 and 50x6 with --dangerously-skip-permissions: the screen ends on the `❯` row,
    // under the top rule; Claude draws neither the bottom rule nor the footer. The `❯` row is a faint suggestion, the dim
    // placeholder `Try "…"`, or empty: none of it is typed text.
    for (const name of ['claude-short-pane-50x7.json', 'claude-short-pane-50x6.json']) {
      const shots = JSON.parse(readFileSync(new URL(`../fixtures/screen/${name}`, import.meta.url), 'utf8')) as { label: string; screen: string[]; ghost: boolean[] }[]
      for (const s of shots) assert.deepEqual(readClaudeScreen(s.screen, s.ghost), { kind: 'idle', boxText: '' }, `${name} ${s.label}`)
    }
  })

  test('a `❯` glued to the end of the top or bottom rule is not a prompt: the box still reads empty (real a8cafadb, 50x29)', () => {
    for (const name of ['claude-titled-rule-arrow-50x29.json',
      'claude-rule-arrow-variants-50x29.json']) {
      const shots = JSON.parse(readFileSync(new URL(`../fixtures/screen/${name}`, import.meta.url), 'utf8')) as { label: string; screen: string[]; ghost: boolean[] }[]
      for (const s of shots) assert.equal(readClaudeScreen(s.screen, s.ghost).boxText, '', `${name} ${s.label}`)
    }
  })

  test('a box with wide chars (CJK, emoji) reads by display width: a wrap is a wrap, a newline stays a newline (50 columns, through the real reader)', async () => {
    // xterm puts a wide char in one cell and leaves the next one empty, so the text is not doubled; but a wide char takes two columns,
    // and the wrap of Claude (string-width) breaks the row at 46 columns, which are 23 wide chars, not 46.
    const cols = 50
    const R = '─'.repeat(cols)
    const read = async (rows: string[]): Promise<ReturnType<typeof readClaudeScreen>> => {
      const data = [R, ...rows, R, '  ⏵⏵ auto mode on'].join('\r\n')
      const t = await createScreenReaders().read('p1', () => ({ data, cols, rows: 12, start: 0, end: data.length, reset: false }))
      return readClaudeText(t)
    }
    const cjk = (n: number): string => '界'.repeat(n)
    const cases: { label: string; rows: string[]; line: string }[] = [
      { label: 'short cjk', rows: ['❯\u00a0你好世界'], line: '你好世界' },
      { label: 'short emoji', rows: ['❯\u00a0ok 😀 done'], line: 'ok 😀 done' },
      { label: 'cjk split hard at the last column', rows: [`❯\u00a0${cjk(23)}`, `  ${cjk(7)}`], line: cjk(30) },
      { label: 'cjk row of 45 columns (the next wide char did not fit)', rows: [`❯\u00a0${cjk(22)}a`, `  ${cjk(5)}`], line: `${cjk(22)}a${cjk(5)}` },
      { label: 'emoji split hard', rows: [`❯\u00a0${'😀'.repeat(23)}`, `  ${'😀'.repeat(4)}`], line: '😀'.repeat(27) },
      { label: 'a cjk word moved down to the next row took a space', rows: [`❯\u00a0${cjk(20)}`, `  ${cjk(4)}`], line: `${cjk(20)} ${cjk(4)}` },
    ]
    for (const c of cases) {
      const seen = await read(c.rows)
      assert.equal(seen.boxText, c.line, c.label)
      assert.equal(sameLine(seen.boxText, c.line), true, c.label)
    }
    // A real newline between short rows stays one.
    assert.equal((await read(['❯\u00a0你好', '  世界'])).boxText, '你好\n世界')
  })

  test('the box of a real atrium-god screen (shells and agents under it, 50x31) reads empty (was `unknown`, /compact `unreadable`)', () => {
    // The tether's read-screen of a live pane, text only (no cell attributes), the trailing spaces cut: the rules show 30 wide.
    // Under the box come the model line, the footer and the list of shells and agents, so the bottom rule is past the last 8 rows.
    const [shot] = JSON.parse(readFileSync(new URL('../fixtures/screen/claude-atrium-god-shells-50x31.json', import.meta.url), 'utf8')) as { screen: string[]; ghost: boolean[] }[]
    assert.equal(readClaudeScreen(shot!.screen, shot!.ghost).boxText, '')
  })

  test('submit: a leftover of the tether in the box is cleared first, one row per Ctrl+E Ctrl+U; never Ctrl+C or Esc', async () => {
    const f = boxSim({ box: 'old\nleftover' })
    assert.deepEqual(await submitLine(f.ctx, '/compact', FAST), { submitted: true })
    assert.deepEqual(f.writes, [CLR, CLR, `${PS}/compact${PE}`, '\r'])
    assert.equal(f.writes.some((w) => w.includes('\x03') || w === '\x1b'), false)
  })

  test('submit: an Enter that became a newline is cleared and redone from the paste', async () => {
    const f = boxSim({ enters: ['newline'] })
    const line = '/compact Also retain the decisions and the paths of context-x.md please'
    assert.deepEqual(await submitLine(f.ctx, line, FAST), { submitted: true })
    assert.deepEqual(f.writes, [`${PS}${line}${PE}`, '\r', CLR, CLR, `${PS}${line}${PE}`, '\r'])
    assert.equal(f.box(), '')
  })

  test('submit: not-echoed logs the cause as lengths, ghost rows and shape, never the box text', async () => {
    const rule = '─'.repeat(50)
    const logs: string[] = []
    const f = fakeCtx([IDLE])
    f.ctx.log = (m) => { logs.push(m) }
    f.ctx.screen = async (): Promise<ScreenText> => ({ screen: [rule, '❯ sugestao-escondida', rule], ghost: [false, true, false], history: [], cols: 50, rows: 3, end: 0 })
    assert.deepEqual(await submitLine(f.ctx, 'abcdefgh', FAST), { submitted: false, reason: 'not-echoed', dirty: false })
    assert.deepEqual(logs, ['submit: não enviado (not-echoed: caixa com 0 caractere(s) depois da colagem, esperados 8; comprimento difere (0 de 8): primeira diferença @0 (fim por ascii); 1 linha(s) ghost; 50x3; rules@[0,2]; prompt@[1]; tail=RPR) — próximo passo: read_screen desta guia'])
    assert.doesNotMatch(logs.join(), /sugestao/)
  })

  test('submit: the box never shows the line -> unsent, no Enter, blind clears queued behind the paste', async () => {
    const f = boxSim({ echo: false })
    assert.deepEqual(await submitLine(f.ctx, '/compact', FAST), { submitted: false, reason: 'not-echoed', dirty: false })
    assert.equal(f.writes.includes('\r'), false)
    assert.equal(f.writes.at(-1), CLR.repeat(2))
    const r = await claudeConductor.command!(boxSim({ echo: false }).ctx, 'compact') as Submitted
    assert.deepEqual(r, { value: undefined, proven: false, unsent: { reason: 'not-echoed', dirty: false } })
  })

  test('submit: the Enter never taken after 3 tries -> unsent and the box left dirty', async () => {
    const f = boxSim({ enters: ['ignore', 'ignore', 'ignore', 'ignore'] })
    assert.deepEqual(await submitLine(f.ctx, '/compact', FAST), { submitted: false, reason: 'not-taken', dirty: true })
    assert.equal(f.writes.filter((w) => w === '\r').length, 3)
    assert.equal(f.box(), '/compact')
  })

  test('submit: every Enter a newline through every redo -> unsent newline, the box cleared', async () => {
    const f = boxSim({ enters: ['newline', 'newline', 'newline'] })
    assert.deepEqual(await submitLine(f.ctx, '/compact', FAST), { submitted: false, reason: 'newline', dirty: false })
    assert.equal(f.writes.filter((w) => w.startsWith(PS)).length, 3)
  })

  test('detect: card, question, idle (also after an interrupt), busy, dialog', async () => {
    const d = async (s: string[]): Promise<string> => (await claudeConductor.detect!(fakeCtx([s]).ctx)).state
    assert.deepEqual([await d(PERMISSION), await d(QUESTION), await d(IDLE), await d(INTERRUPTED), await d(BUSY), await d(TRUST)], ['permission', 'question', 'idle', 'idle', 'busy', 'dialog'])
  })

  test('launchArgs: --model is proven; the effort flag is not', () => {
    assert.deepEqual(claudeConductor.launchArgs!({ model: 'haiku', cwd: 'x' }), { value: ['--model', 'haiku'], proven: true })
    assert.deepEqual(claudeConductor.launchArgs!({ model: 'haiku', effort: 'low', cwd: 'x' }), { value: ['--model', 'haiku', '--effort', 'low'], proven: false })
  })

  test('boot: takes the cursor to "Yes" and presses Enter only there, once, and ends at the prompt; with no dialog it sends no key', async () => {
    const f = fakeCtx([TRUST, TRUST_ON_YES, IDLE])
    await claudeConductor.boot!(f.ctx)
    assert.deepEqual(f.keys, [{ keys: ['down'] }, { keys: ['enter'] }])
    const g = fakeCtx([IDLE])
    await claudeConductor.boot!(g.ctx)
    assert.deepEqual(g.keys, [])
  })

  test('boot: a pane that ends first is `ended`; the person at the trust dialog (`with-user`) neither ends the wait nor hides the question', async () => {
    const gone = fakeCtx([TRUST])
    gone.ctx.slot = () => ({ slotId: 'p1', kind: 'claude', status: 'exited' } as unknown as SlotState)
    assert.equal(await claudeConductor.boot!(gone.ctx), 'ended')
    const busy = fakeCtx([TRUST])
    busy.ctx.keys = async () => { throw new ConductError('with-user', 'a guia está com a pessoa agora') }
    const { watch, told } = watched(200_000)
    const logged: string[] = []
    busy.ctx.log = (m) => { logged.push(m) }
    assert.equal(await claudeConductor.boot!(busy.ctx, watch), 'stopped')
    assert.deepEqual(logged, [])
    assert.equal(told.length, 1)
  })

  test('boot: another key moved the cursor (to "Yes" first, or back to "No"): never an Enter on "No, exit"', async () => {
    // Someone else already took the cursor to "Yes": only the Enter.
    const f = fakeCtx([TRUST_ON_YES, IDLE])
    await claudeConductor.boot!(f.ctx)
    assert.deepEqual(f.keys, [{ keys: ['enter'] }])
    // The boot's `down` crossed another `down` and the cursor wrapped back to "No": one more `down`, then the Enter on "Yes".
    const g = fakeCtx([TRUST, TRUST, TRUST_ON_YES, IDLE])
    await claudeConductor.boot!(g.ctx)
    assert.deepEqual(g.keys, [{ keys: ['down'] }, { keys: ['down'] }, { keys: ['enter'] }])
  })

  test('boot: the trust dialog of Claude 2.1.348 under the hands (lowercase footer, the plugins warning) is answered', async () => {
    const f = fakeCtx([TRUST_HANDS, TRUST_HANDS.map((r) => r.replace(' ❯ No, exit', '   No, exit').replace('   Yes, I trust', ' ❯ Yes, I trust')), IDLE])
    await claudeConductor.boot!(f.ctx)
    assert.deepEqual(f.keys, [{ keys: ['down'] }, { keys: ['enter'] }])
  })

  test('lastAnswer: the file of the pane that the Stop hook wrote; `at` is its ts', async () => {
    const ts = '2026-11-21T20:00:00.000Z'
    const f = fakeCtx([IDLE], { 'p1.answer.json': JSON.stringify({ ts, sessionId: 's1', text: 'feito', from: 'claude-stop' }) })
    assert.deepEqual(await claudeConductor.lastAnswer!(f.ctx), { value: { text: 'feito', at: ts, source: 'claude-stop', turn: 's1' }, proven: true })
    assert.equal(await claudeConductor.lastAnswer!(fakeCtx([IDLE]).ctx), undefined)
    assert.equal(await claudeConductor.lastAnswer!(fakeCtx([IDLE], { 'p1.answer.json': '{half' }).ctx), undefined)
  })
})
