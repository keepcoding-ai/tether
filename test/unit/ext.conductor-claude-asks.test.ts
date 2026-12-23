// What Claude asks on the screen, read from real captures (test/fixtures/claude-asks, Claude Code 2.1.352; the two lists of sessions
// are made up): every request is a card with its closed list or a view answered with keys, idle and in the middle of a turn, at 120
// and 60 columns; every other capture, and the conversation or the box showing a copy of a request, is none. And the acts: an
// option with no number is reached by arrows, each read back before the next, and Enter only on the wanted one.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { claudeConductor } from '../../extensions/conductor-claude/conductor.ts'
import { displayWidth, readClaudeScreen } from '../../extensions/conductor-claude/screen.ts'
import type { ConductorContext, Detected } from '../../extensions/for-agents/conductor-api.ts'

interface Shot { cols: number; rows: number; screen: string[] }
const DIR = new URL('../fixtures/claude-asks/', import.meta.url)
const NAMES = readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
const shot = (name: string): Shot => JSON.parse(readFileSync(new URL(`${name}.json`, DIR), 'utf8')) as Shot
const read = (s: Shot): ReturnType<typeof readClaudeScreen> => readClaudeScreen(s.screen, undefined, s.cols)

/** `state | title | options as id:label, or the keys of the view`; `+` before the state: a turn goes on under it. */
const SWITCH = (m: string): string => `dialog | Switch model? | 1:Yes, switch to ${m} / 2:No, go back`
const PICK = 'dialog | Select model | [up down s enter esc]'
const MKDIR = 'permission | Bash command | yes:Yes / always:Yes, and don\'t ask again for mkdir probe-a * and echo ok * commands in C:\\work\\bench-for-the-screens-of-these-tests-and-not / 3:Yes, and switch to auto mode · auto mode handles these prompts for you / no:No'
const WRITE = (f: string): string => `permission | Create file | yes:Yes / session:Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab) / no:No${f}`
const ASKS: Record<string, string> = {
  'A2-model-sonnet-pergunta-120': SWITCH('Sonnet 5.5'), 'A3-model-sonnet-pergunta-60': SWITCH('Sonnet 5.5'), 'A5-pergunta-medida2': SWITCH('Sonnet 5.5'),
  'A7-pergunta-medida3': SWITCH('Sonnet 5.5'), 'A8-cursor-no-nao': SWITCH('Sonnet 5.5'), 'C4-depois-do-s': SWITCH('Sonnet 5.5'),
  'C1-seletor-modelo-120': PICK, 'C2-seletor-modelo-60': 'dialog | Select model | [s enter esc]', 'C3-seletor-no-sonnet': PICK, 'C5-seletor-s-depois-do-nao': PICK,
  'C7-esforco-120': 'dialog | Effort | [left right enter esc]', 'C8-esforco-60': 'dialog | Effort | [left right enter esc]', 'C9-esforco-xhigh-120': 'dialog | Effort | [left right s enter esc]',
  'E1-fast-sonnet-120': 'dialog | Fast mode | [esc]', 'E2-fast-60': 'dialog | Fast mode | [esc]',
  'F1-seletor-no-meio-do-turno': `+${PICK}`, 'F3-seletor-depois-do-nao-no-meio': `+${PICK}`, 'F2-seletor-s-no-meio': `+${SWITCH('Fable 5.2')}`,
  'F7-model-typed-no-meio': `+${SWITCH('Haiku 5.5')}`, 'F9-typed-no-meio-60': `+${SWITCH('Haiku 5.5')}`,
  'F13-esforco-barra-no-meio': '+dialog | Effort | [left right enter esc]', 'F16-fast-no-meio': '+dialog | Fast mode | [esc]', 'F17-fast-no-meio-60': '+dialog | Fast mode | [esc]',
  's02-bash-permissao': MKDIR, 's04-write-permissao': WRITE(''), 's05-write-depois-1': WRITE(''), 's50-hook-lento-dialogo': WRITE(''),
  's06-ask-3-perguntas': 'question | Color? | 1:red / 2:blue / 3:Type something else', 's07-ask-depois-1': 'question | Size? | 1:small / 2:large / 3:Type something else',
  's08-ask-extras-multi': 'dialog | Ask | [up down left right space esc]', 's09-ask-multi-marcado': 'dialog | Ask | [up down enter esc]',
  's10-ask-revisao': 'question | Ask | 1:Submit answers / 2:Cancel',
  's12-ask-texto-livre': 'dialog | Ask · Fruit | [up down enter esc]', 's13-ask-texto-digitado': 'dialog | Ask · Fruit | [up down enter esc]',
  's17-subagente-webfetch': 'permission | Fetch · from the web-fetch agent | yes:Yes / always:Yes, and don\'t ask again for example.com / no:No, and tell Claude what to do differently',
  's20-config': 'dialog | Settings | [down up esc]', 's20-permissions': 'dialog | Permissions | [down left right / esc]',
  's21-resume': 'dialog | Resume session (1 of 12) | [space enter esc]', 's22-rewind': 'dialog | Rewind | [up down enter esc]',
  's24-exit-com-fundo': 'dialog | Background work is running | 1:Exit and stop tasks / 2:Move to background and exit / 3:Stay',
  's26-plano': 'dialog | Would you like to proceed? | 1:Yes, and use auto mode / 2:Yes, manually approve edits / 3:Tell Claude what to change',
  ...Object.fromEntries(['s54-plano-guia-nomeada', 's55-plano-opcao-3', 's57-plano-arquivo-no-home'].map((n) => [n, 'dialog | Ready to code? | 1:Yes, and use auto mode / 2:Yes, manually approve edits / 3:Tell Claude what to change'])),
  's56-plano-texto-digitado': 'dialog | Ready to code? | 1:Yes, and use auto mode / 2:Yes, manually approve edits / 3:use a palavra ola',
  's31-mcp-permissao': 'permission | Tool use | yes:Yes / always:Yes, and don\'t ask again for this tool in this project / no:No',
  's32-elicitation': 'dialog | MCP server “elic” requests your input | [up down backspace esc]',
  's40-primeira-vez-1': 'dialog | Choose the text style that looks best with your terminal | 1:Auto (match terminal) / 2:Dark mode / 3:Light mode / 4:Dark mode (colorblind-friendly) / 5:Light mode (colorblind-friendly) / 6:Dark mode (ANSI colors only) / 7:Light mode (ANSI colors only)',
  's41-primeira-vez-2': 'dialog | Select login method | 1:Claude account with subscription · Individual, Team, or Enterprise / 2:Anthropic Console account · API usage billing / 3:3rd-party platform · Bedrock, Microsoft Foundry, Google Vertex AI',
  's42-confianca-pasta': 'dialog | New MCP server found in this project: projsrv | 1:Use this MCP server / 2:Use this and all future MCP servers in this project / 3:Continue without using this MCP server',
}

function line(s: ReturnType<typeof readClaudeScreen>): string {
  if (!('card' in s)) return s.kind
  const { card } = s
  return `${card.busy ? '+' : ''}${s.kind} | ${card.title} | ${card.view ? `[${card.view.keys.map((k) => k.key).join(' ')}]` : card.options.map((o) => `${o.id}:${o.label}`).join(' / ')}`
}

describe('the requests in the captures', () => {
  test('each request, by its state, title and options (or keys)', () => {
    const seen: Record<string, string> = {}
    for (const name of Object.keys(ASKS)) seen[name] = line(read(shot(name)))
    assert.deepEqual(seen, ASKS)
  })

  test('every other capture is the conversation, idle, busy or interrupted (or a blank screen)', () => {
    const wrong = NAMES.filter((n) => !(n in ASKS)).map((n) => `${n}: ${line(read(shot(n)))}`).filter((l) => !/: (?:idle|busy|interrupted)$/.test(l))
    assert.deepEqual(wrong, ['s43-depois-esc-mcp: unknown'])
    assert.ok(NAMES.length - Object.keys(ASKS).length > 50)
  })

  test('the cursor is in no label, title or text of a card; in a view it stays where it is drawn', () => {
    for (const name of Object.keys(ASKS)) {
      const s = read(shot(name))
      assert.ok('card' in s)
      assert.ok(![s.card.title, s.card.text, ...s.card.options.map((o) => o.label)].some((t) => t.includes('❯')), name)
    }
    const picker = read(shot('C1-seletor-modelo-120'))
    assert.ok('card' in picker && picker.card.view!.rows.some((r) => r.startsWith('❯ 5.  Haiku 5.5')))
  })

  test('the cursor on another row is the same card', () => {
    const a = read(shot('A7-pergunta-medida3'))
    const b = read(shot('A8-cursor-no-nao'))
    assert.ok('card' in a && 'card' in b)
    assert.deepEqual(a.card, b.card)
  })

  test('an option with no number knows the marked one; a numbered one is answered by its digit', () => {
    const marked = (n: string): number | undefined => { const s = read(shot(n)); return 'card' in s ? s.marked : undefined }
    assert.deepEqual(['s42-confianca-pasta', 's40-primeira-vez-1', 's41-primeira-vez-2', 'A2-model-sonnet-pergunta-120'].map(marked), [2, 0, 0, undefined])
  })
})

// ---- false alarms ---------------------------------------------------------------------------------------------------------------------

const FOOT = '  ⏵⏵ auto mode on (shift+tab to cycle)'
const regionOf = (s: Shot): string[] => {
  let last = s.screen.length - 1
  while (last >= 0 && s.screen[last]!.trim() === '') last--
  const rules = s.screen.flatMap((r, i) => (/^─{20,}$/.test(r) && i < last ? [i] : []))
  return s.screen.slice(rules.length > 0 ? rules[rules.length - 1]! : Math.max(0, last - 12), last + 1)
}

describe('a copy of a request is not one', () => {
  for (const [what, frame] of Object.entries({
    'said by the agent': (r: string[]) => ['● Aparece isto na tela:', '', ...r.map((x) => `  ${x}`), ''],
    'the last thing the agent said': (r: string[]) => ['● É assim:', ...r.map((x) => `  ${x}`)],
    'in a tool\'s output': (r: string[]) => ['● Bash(type tela.txt)', ...r.map((x, i) => (i === 0 ? `  ⎿  ${x}` : `     ${x}`))],
    'in a message of the person': (r: string[]) => r.map((x, i) => (i === 0 ? `❯ ${x}` : `  ${x}`)),
  })) {
    test(`${what}: idle and in the middle of a turn`, () => {
      for (const name of Object.keys(ASKS)) {
        const s = shot(name)
        const R = '─'.repeat(s.cols)
        const copy = frame(regionOf(s)).map((r) => r.slice(0, s.cols))
        const idle = readClaudeScreen([...copy, '', R, '❯', R, FOOT], undefined, s.cols)
        assert.equal(line(idle), 'idle', name)
        const busy = readClaudeScreen([...copy, '', '✻ Swooping… (3s · ↓ 124 tokens)', '', R, '❯', R, `${FOOT} · esc to interrupt`], undefined, s.cols)
        assert.equal(line(busy), 'busy', name)
      }
    })
  }

  test('a draft in the box, whole, cut at the bottom by a short pane, or cut at the top', () => {
    for (const name of Object.keys(ASKS)) {
      const s = shot(name)
      const R = '─'.repeat(s.cols)
      const draft = regionOf(s).filter((r) => !/^─+$/.test(r)).map((r, i) => `${i === 0 ? '❯' : ' '} ${r}`.slice(0, s.cols))
      const whole = readClaudeScreen(['● pronto', '', R, ...draft, R, FOOT], undefined, s.cols)
      assert.equal(line(whole), 'idle', name)
      assert.ok(!('card' in readClaudeScreen(['● pronto', '', R, ...draft], undefined, s.cols)), `${name}, cut at the bottom`)
      assert.ok(!('card' in readClaudeScreen([`${'─'.repeat(10)} ↑ 4 more ${'─'.repeat(s.cols - 20)}`, ...draft.slice(1)], undefined, s.cols)), `${name}, cut at the top`)
    }
  })

  test('menus and footers an agent writes', () => {
    const R = '─'.repeat(80)
    for (const said of [
      ['● Escolha:', '  1. Sim', '  2. Não', '', '  Enter to select · Esc to cancel'],
      ['● 1. Primeiro', '  2. Segundo', '  esc to cancel'],
      ['● Use:', '', `  ${'─'.repeat(78)}`, '  Switch model?', '  ❯ 1. Yes', '    2. No', '', '  enter to confirm · esc to cancel'],
      ['● ❯ 1. Yes', '  ❯ 2. No', '  ↑/↓ to navigate · enter to continue'],
    ]) {
      assert.equal(line(readClaudeScreen([...said, '', R, '❯', R, FOOT], undefined, 80)), 'idle')
      assert.ok(!('card' in readClaudeScreen(said, undefined, 80)), 'even with the box not drawn yet')
      assert.equal(line(readClaudeScreen([...said, '', '✽ Musing… (2s)', '', R, '❯ rascunho', R, FOOT], undefined, 80)), 'busy')
    }
  })

  test('a titled rule as the last row, under the footer, is no part of the request', () => {
    for (const name of ['s02-bash-permissao', 's06-ask-3-perguntas', 's26-plano']) {
      const s = shot(name)
      let last = s.screen.length - 1
      while (s.screen[last]!.trim() === '') last--
      const titled = `${'─'.repeat(s.cols - 12)} uma-guia ─`
      assert.equal(line(readClaudeScreen([...s.screen.slice(0, last + 1), titled], undefined, s.cols)), ASKS[name], name)
    }
  })

  test('a copy of a request with the box\'s top rule under it, the box not drawn yet, is not one', () => {
    for (const name of Object.keys(ASKS)) {
      const s = shot(name)
      const copy = ['● É assim:', ...regionOf(s).map((r) => `  ${r}`.slice(0, s.cols))]
      assert.ok(!('card' in readClaudeScreen([...copy, `${'─'.repeat(s.cols - 12)} uma-guia ─`], undefined, s.cols)), name)
    }
  })

  test('a screen not known: its region when it is under a rule; the row of the turn with the box not drawn is busy', () => {
    const R = '─'.repeat(80)
    const s = readClaudeScreen(['● feito', '', R, '  Something new', '', '  press any key'], undefined, 80)
    assert.deepEqual([s.kind, s.kind === 'unknown' ? s.region : undefined], ['unknown', ['  Something new', '', '  press any key']])
    assert.equal(readClaudeScreen(['● feito', '', '✻ Swooping… (3s · ↓ 124 tokens)'], undefined, 80).kind, 'busy')
  })

  test('no row of a fixture is wider than its screen', () => {
    for (const n of NAMES) { const s = shot(n); assert.ok(s.screen.every((r) => displayWidth(r) <= s.cols), n) }
  })
})

// ---- the answer ---------------------------------------------------------------------------------------------------------------------------

/** A list on a screen whose cursor the arrows move; `stuck`: they do not; `after` rewrites the screen once that many keys came. */
function listContext(name: string, opts: { stuck?: boolean; swap?: { after: number; to: string } } = {}): { ctx: ConductorContext; keys: string[]; typed: string[] } {
  const base = shot(name)
  const keys: string[] = []
  const typed: string[] = []
  const first = read(base)
  assert.ok('card' in first)
  const rows = first.options.map((o) => base.screen.findIndex((r) => r.replace(/^\s*❯?\s*[✔]?\s*/, '').startsWith(o.n === undefined ? o.label : `${o.n}. `)))
  let at = first.marked!
  const draw = (): string[] => base.screen.map((r, i) => (rows.includes(i) ? r.replace('❯', ' ').replace(/^ ( *)/, (m) => m) : r)).map((r, i) => {
    if (i !== rows[at]) return r
    const col = base.screen[rows[first.marked!]!]!.indexOf('❯')
    return `${r.slice(0, col)}❯${r.slice(col + 1)}`
  })
  const ctx = {
    target: { paneId: 's1', type: 'terminal' },
    screen: async () => {
      const swapped = opts.swap && keys.length >= opts.swap.after ? shot(opts.swap.to) : undefined
      const screen = swapped ? swapped.screen : draw()
      return { screen, history: [], cols: base.cols, rows: base.rows, end: 0 }
    },
    keys: async (k: readonly string[]) => { for (const x of k) { keys.push(x); if (!opts.stuck) at = Math.max(0, Math.min(rows.length - 1, at + (x === 'down' ? 1 : x === 'up' ? -1 : 0))) } },
    write: async (c: readonly { data: string }[]) => { typed.push(...c.map((x) => x.data)) },
    io: { tryReadText: async () => undefined }, home: '', log: () => {},
  } as unknown as ConductorContext
  return { ctx, keys, typed }
}
const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => p.then(() => undefined, (e: { code?: string }) => e.code)

describe('the answer', () => {
  test('arrows to the wanted option, then Enter', async () => {
    const up = listContext('s42-confianca-pasta')
    await claudeConductor.answer!(up.ctx, '1')
    assert.deepEqual([up.keys, up.typed], [['up', 'up', 'enter'], []])
    const down = listContext('s40-primeira-vez-1')
    await claudeConductor.answer!(down.ctx, '3')
    assert.deepEqual(down.keys, ['down', 'down', 'enter'])
    const here = listContext('s41-primeira-vez-2')
    await claudeConductor.answer!(here.ctx, '1')
    assert.deepEqual(here.keys, ['enter'])
    assert.equal(await codeOf(claudeConductor.answer!(listContext('s42-confianca-pasta').ctx, '4')), 'bad-request')
  })

  test('never a blind Enter: a cursor that does not move, or another screen on the way', async () => {
    const stuck = listContext('s42-confianca-pasta', { stuck: true })
    const real = Date.now
    let now = real()
    Date.now = () => (now += 400)
    try { assert.equal(await codeOf(claudeConductor.answer!(stuck.ctx, '1')), 'failed') } finally { Date.now = real }
    assert.ok(!stuck.keys.includes('enter'))
    const swapped = listContext('s42-confianca-pasta', { swap: { after: 1, to: 's43-depois-esc-mcp' } })
    assert.equal(await codeOf(claudeConductor.answer!(swapped.ctx, '1')), 'changed')
    assert.deepEqual(swapped.keys, ['up'])
  })

  test('a request the person did not see is not answered; a view takes no choice', async () => {
    const asked: Detected[] = []
    const other = listContext('s42-confianca-pasta')
    assert.equal(await codeOf(claudeConductor.answer!(other.ctx, '1', (d) => { asked.push(d); return false })), 'changed')
    assert.deepEqual([other.keys, asked.map((d) => d.state)], [[], ['dialog']])
    const s = shot('C1-seletor-modelo-120')
    const typed: unknown[] = []
    const ctx = { screen: async () => ({ ...s, history: [], end: 0 }), write: async (c: unknown) => { typed.push(c) }, keys: async (k: unknown) => { typed.push(k) } } as unknown as ConductorContext
    assert.equal(await codeOf(claudeConductor.answer!(ctx, '1')), 'unsupported')
    assert.deepEqual(typed, [])
  })

  test('each of the four options of a command\'s permission goes by its digit, named or not', async () => {
    const s = shot('s02-bash-permissao')
    const typed: string[] = []
    const ctx = { screen: async () => ({ ...s, history: [], end: 0 }), write: async (c: { data: string }[]) => { typed.push(...c.map((x) => x.data)) }, keys: async () => {} } as unknown as ConductorContext
    for (const c of ['yes', 'always', '3', 'no']) await claudeConductor.answer!(ctx, c)
    assert.deepEqual(typed, ['1', '2', '3', '4'])
  })
})
