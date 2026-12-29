// The Hands conductor, unit: screens assembled from the READING of the client's source (soul-cli ui/box-banner.ts, entry-text.ts,
// bypass-warning.ts, permission-views.ts, QuestionCard.tsx), not from a capture; a real capture may change the exact text. The acts
// run against a fake context that records what is written. No process, no daemon, no LLM.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { digitFor, handsConductor, sendChunks } from '../../extensions/conductor-hands/conductor.ts'
import { activate, manifest } from '../../extensions/conductor-hands/daemon.ts'
import { readHandsScreen } from '../../extensions/conductor-hands/screen.ts'
import { conductorRegistry, type ConductorContext, type ScreenText } from '../../extensions/for-agents/conductor-api.ts'
import type { OpeningWatch } from '../../extensions/for-agents/opening.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const W = 120
const RULE = '─'.repeat(W)
const banner = (draft: string): string[] => [`──── ana ${'─'.repeat(W - 12)}──`, `❯ ${draft}`, RULE]
const STATUS = '  Agent ana │ Model cheap │ Mode ● careful │ 26%'
const IDLE = [' ▌ diga oi', ' ● oi', ...banner(''), '  ? for shortcuts', STATUS]
const BUSY = [' ▌ diga oi', ' ∘ Julienning…', ...banner(''), '  Esc stops │ Enter queues after this turn', STATUS]
const PERMISSION = [
  ' ● Bash(rm -rf build)', RULE, ' Bash command', '  rm -rf build', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '',
  ' Esc to cancel · Tab to amend', ' ? waiting for your answer', ...banner('answer the card above'), STATUS,
]
const PERMISSION_ALWAYS = [
  ' ● Bash(npm test)', RULE, ' Bash command', '  npm test', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and don’t ask again for: npm test:*', '   3. No', '',
  ' Esc to cancel · Tab to amend', ' ? waiting for your answer', ...banner('answer the card above'), STATUS,
]
const QUESTION = [
  RULE, ' Qual banco usamos?', ' ❯ 1. Postgres', '   2. SQLite', '   3. Other', '', ' Enter to select · ↑/↓ to navigate · Esc to cancel',
  ' ? waiting for your answer', ...banner('answer the card above'), STATUS,
]
const HOST = [
  ' boot · onboarding', '', ' Which host do you want to connect to?', '', ' ❯ 1  Connect to a host   a remembered host, or a URL', '   0  Exit', '', ' 1 or ↑↓ Enter picks │ 0 or Esc leaves',
]
const HOST_PAGE = [' boot · settings', ' Which host?', ' ❯ 1  http://localhost:7000', '   2  https://hands.example.test', '   3  other…']
const BYPASS = [
  ' WARNING: Hands running in Bypass Permissions mode', '', ' Hands will not ask before running commands.', '', ' ❯ No, go back', '   Yes, I accept', '', ' Esc to cancel',
]
const BOX = ['╭' + '─'.repeat(W - 2) + '╮', '│ ❯' + ' '.repeat(W - 5) + '│', '╰' + '─'.repeat(W - 2) + '╯']

describe('conductor-hands: the screen', () => {
  test('the banner composer is idle; the busy footer is busy; the round box still reads', () => {
    assert.deepEqual(readHandsScreen(IDLE), { kind: 'idle' })
    assert.deepEqual(readHandsScreen(BUSY), { kind: 'busy' })
    assert.deepEqual(readHandsScreen([' ● oi', ...BOX, '  ? for shortcuts', STATUS]), { kind: 'idle' })
    assert.deepEqual(readHandsScreen([]), { kind: 'unknown' })
    assert.deepEqual(readHandsScreen([' texto solto', ' sem compositor']), { kind: 'unknown' })
  })

  test('the banner grown with a text just typed is held only when it is exactly that text', async () => {
    const HINT = '  \\, Ctrl+J or Ctrl+Enter for a new line'
    const top = banner('')[0]!
    const holds = (rows: string[], text = 'um\ndois'): Promise<boolean> =>
      handsConductor.holds!({ screen: async () => ({ screen: rows, history: [], cols: W, rows: 40, end: 0 }) } as unknown as ConductorContext, text)
    const grown = [' ● oi', top, '  ❯ um', '    dois', RULE, HINT, STATUS]
    assert.equal(readHandsScreen(grown).kind, 'unknown')
    assert.equal(await holds(grown), true)
    assert.equal(await holds([' ● oi', ...BOX.slice(0, 1), '│ ❯ um'.padEnd(W - 1) + '│', '│   dois'.padEnd(W - 1) + '│', BOX[2]!, HINT, STATUS]), true, 'the round box')
    assert.equal(await holds(grown, 'um\ndois\ntrês'), false)
    assert.equal(await holds([' ● oi', top, '  ❯ um', '  dois', RULE, HINT, STATUS]), false, 'a row out of the box')
    assert.equal(await holds([' ● oi', top, '  ❯ um', '    dois', RULE, '  Esc stops', STATUS]), false)
    assert.equal(await holds(PERMISSION), false)
  })

  test('a draft in the banner is still idle', () => {
    assert.deepEqual(readHandsScreen([' ● oi', ...banner('rascunho'), '  ? for shortcuts', STATUS]), { kind: 'idle' })
  })

  test('permission card: yes is 1, no is 2; the text is what is under the rule', () => {
    const s = readHandsScreen(PERMISSION)
    assert.equal(s.kind, 'permission')
    if (s.kind !== 'permission') return
    assert.equal(s.card.title, 'Bash command')
    assert.deepEqual(s.card.options.map((o) => o.id), ['yes', 'no'])
    assert.match(s.card.text, /rm -rf build/)
    assert.doesNotMatch(s.card.text, /Bash\(rm/)
  })

  test('permission card with "don’t ask again": the No is the third option', () => {
    const s = readHandsScreen(PERMISSION_ALWAYS)
    assert.equal(s.kind, 'permission')
    if (s.kind !== 'permission') return
    assert.deepEqual(s.options.map((o) => [o.n, o.role]), [[1, 'yes'], [2, 'yes'], [3, 'no']])
    assert.equal(digitFor(s, 'yes'), '1')
    assert.equal(digitFor(s, 'no'), '3')
    assert.equal(digitFor(s, 'always'), '2')
  })

  test('question card: options by number, no yes/no roles', () => {
    const s = readHandsScreen(QUESTION)
    assert.equal(s.kind, 'question')
    if (s.kind !== 'question') return
    assert.deepEqual(s.card.options.map((o) => o.id), ['1', '2', '3'])
    assert.equal(digitFor(s, '2'), '2')
    assert.throws(() => digitFor(s, 'yes'), { code: 'bad-request' })
  })

  test('host choice: the first page and the later ones are dialogs with their numbered rows', () => {
    const s = readHandsScreen(HOST)
    assert.equal(s.kind, 'dialog')
    if (s.kind !== 'dialog') return
    assert.equal(s.dialog, 'host')
    assert.equal(s.card.title, 'Which host do you want to connect to?')
    assert.deepEqual(s.card.options, [{ id: '1', label: 'Connect to a host' }, { id: '0', label: 'Exit' }])
    const p = readHandsScreen(HOST_PAGE)
    assert.equal(p.kind, 'dialog')
    if (p.kind === 'dialog') assert.deepEqual(p.card.options.map((o) => o.id), ['1', '2', '3'])
  })

  test('bypass warning: the refusal is first', () => {
    const s = readHandsScreen(BYPASS)
    assert.equal(s.kind, 'dialog')
    if (s.kind !== 'dialog') return
    assert.equal(s.dialog, 'bypass')
    assert.deepEqual(s.card.options.map((o) => o.label), ['No, go back', 'Yes, I accept'])
  })

  test('the words of a dialog in a conversation are not a dialog', () => {
    assert.deepEqual(readHandsScreen([' ● Which host do you want to connect to?', ...banner(''), '  ? for shortcuts', STATUS]), { kind: 'idle' })
    assert.deepEqual(readHandsScreen([' ● WARNING: Hands running in Bypass Permissions mode, disse ele', ...banner(''), '  ? for shortcuts', STATUS]), { kind: 'idle' })
  })

  test('a card left in the scrollback above the composer is history', () => {
    const old = [...PERMISSION.slice(0, 9), ...Array(12).fill(' ● continuando o trabalho'), ...banner(''), '  ? for shortcuts', STATUS]
    assert.deepEqual(readHandsScreen(old), { kind: 'idle' })
  })
})

function fakeCtx(screens: string[][], slotOver: Partial<SlotState> = {}): { ctx: ConductorContext; writes: unknown[]; keys: string[][] } {
  let i = 0
  const writes: unknown[] = []
  const keys: string[][] = []
  const slot = { slotId: 'p1', kind: 'hands', status: 'running', cwd: '\\work', ...slotOver } as unknown as SlotState
  const ctx: ConductorContext = {
    target: { paneId: 'p1', type: 'terminal', slot },
    slot: () => slot,
    agent: undefined,
    screen: async (): Promise<ScreenText> => ({ screen: screens[Math.min(i, screens.length - 1)]!, history: [], cols: 120, rows: 40, end: 0 }),
    write: async (c) => { writes.push(...c) },
    keys: async (k) => { keys.push([...k]); i++ },
    io: {} as unknown as ConductorContext['io'],
    home: 'C:\\home',
    log: () => {},
  }
  return { ctx, writes, keys }
}
/** An opening whose time passes by itself, watched until `ms`: what it told, and how it ended. */
function watched(ms: number): { watch: OpeningWatch; told: string[][] } {
  let t = 0
  const told: string[][] = []
  return { told, watch: { clock: { now: () => t, sleep: async (n) => { t += n } }, stopped: () => t > ms, standing: (rows) => { told.push(rows) } } }
}

const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => p.then(() => undefined, (e: { code?: string }) => e.code)

describe('conductor-hands: the acts', () => {
  test('matches a hands pane only and registers once', () => {
    assert.equal(manifest.id, 'conductor-hands')
    assert.deepEqual(manifest.requires, ['for-agents'])
    assert.equal(handsConductor.match({ paneId: 'a', type: 'terminal', slot: { kind: 'hands' } as SlotState }), 10)
    assert.equal(handsConductor.match({ paneId: 'a', type: 'terminal', slot: { kind: 'soul' } as SlotState }), undefined)
    const d = activate(undefined as never)
    try {
      assert.equal(conductorRegistry.get('hands'), handsConductor)
      assert.deepEqual(activate(undefined as never), [])
    } finally { for (const x of d) x.dispose() }
  })

  test('send: the same chunks as the Soul; refused over a card or a dialog', async () => {
    assert.deepEqual(sendChunks('olá'), [{ data: 'olá' }, { data: '\r', waitMs: 130 }])
    const f = fakeCtx([IDLE])
    await handsConductor.send!(f.ctx, 'um')
    assert.equal(f.writes.length, 2)
    for (const screen of [PERMISSION, QUESTION, HOST, BYPASS]) {
      const g = fakeCtx([screen])
      assert.equal(await codeOf(handsConductor.send!(g.ctx, '1')), 'busy')
      assert.deepEqual(g.writes, [])
    }
  })

  test('answer types nothing on a card that is not the one the person saw', async () => {
    const f = fakeCtx([PERMISSION])
    assert.equal(await codeOf(handsConductor.answer!(f.ctx, 'yes', () => false)), 'changed')
    assert.deepEqual(f.writes, [])
    await handsConductor.answer!(f.ctx, 'yes', (now) => now.state === 'permission')
    assert.equal(f.writes.length, 1)
  })

  test('answer no types the digit of the No label: 2, or 3 with "don’t ask again"', async () => {
    const a = fakeCtx([PERMISSION])
    await handsConductor.answer!(a.ctx, 'no')
    assert.deepEqual(a.writes, [{ data: '2' }])
    const b = fakeCtx([PERMISSION_ALWAYS])
    await handsConductor.answer!(b.ctx, 'no')
    assert.deepEqual(b.writes, [{ data: '3' }])
    const c = fakeCtx([PERMISSION])
    assert.equal(await codeOf(handsConductor.answer!(c.ctx, 'always')), 'unsupported')
    assert.equal(await codeOf(handsConductor.answer!(fakeCtx([IDLE]).ctx, 'no')), 'no-request')
    assert.equal(await codeOf(handsConductor.answer!(fakeCtx([HOST]).ctx, '1')), 'no-request')
  })

  test('detect reports the states; interrupt sends esc and sees the composer back', async () => {
    assert.deepEqual(await handsConductor.detect!(fakeCtx([IDLE]).ctx), { state: 'idle' })
    assert.deepEqual(await handsConductor.detect!(fakeCtx([BUSY]).ctx), { state: 'busy' })
    const p = await handsConductor.detect!(fakeCtx([PERMISSION]).ctx)
    assert.equal(p.state, 'permission')
    assert.equal((await handsConductor.detect!(fakeCtx([HOST]).ctx)).state, 'dialog')
    const f = fakeCtx([BUSY, IDLE])
    assert.deepEqual((await handsConductor.interrupt!(f.ctx)).value, { stopped: true })
    assert.deepEqual(f.keys, [['esc']])
  })

  test('boot: leaves the host choice to the person; accepts the bypass warning only on an unsafe guia', async () => {
    for (const [screen, says] of [[HOST, /Which host do you want/], [BYPASS, /Bypass Permissions mode/]] as const) {
      const f = fakeCtx([screen])
      const { watch, told } = watched(200_000)
      assert.equal(await handsConductor.boot!(f.ctx, watch), 'stopped', 'still waiting past 90 s: the prompt was not seen')
      assert.deepEqual(f.keys, [])
      assert.equal(told.length, 1)
      assert.match(told[0]!.join('\n'), says)
    }
    const unsafe = fakeCtx([BYPASS, IDLE], { unsafe: true })
    assert.equal(await handsConductor.boot!(unsafe.ctx), 'prompt')
    assert.deepEqual(unsafe.keys, [['down', 'enter']])
  })
})
