// "Abrir com ajuste" (app/renderer/chooser-adjust.ts): the profile's command line as text, the text read back (quotes,
// errors), the launch "só desta vez" (an agent's name stays first; a shell's executable leads its args), the profile
// "Salvar como perfil novo" saves, and that none of it ever changes the profile it started from. Plus the Esc ladder.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { Profile } from '../../src/daemon/protocol.ts'
import { adjustedLaunch, adjustedName, adjustedProfileInput, commandLineOf, isAdjustable, joinCommandLine, splitCommandLine } from '../../app/renderer/chooser-adjust.ts'
import { launchOf, slotProfile } from '../../src/core/profile.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { escLayer } from '../../app/renderer/chooser-rules.ts'

const deepFreeze = <T>(o: T): T => { if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v) } return o }

const CLAUDE: Profile = deepFreeze({ id: 'atrium', name: 'Atrium', agent: 'claude', args: ['--dangerously-skip-permissions'], cwd: 'C:\\atrium', default: true, env: { CLAUDE_CONFIG_DIR: 'C:\\cfg' }, extensions: { browser: { serveToAgents: true } } }) as Profile
const BASH: Profile = deepFreeze({ id: 'gitbash', name: 'Git Bash', agent: 'shell', args: ['-i'], shell: { command: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['--login'] } }) as Profile
const DEFAULT_SHELL: Profile = deepFreeze({ id: 'sh', name: 'Shell', agent: 'shell', args: [] }) as Profile

describe('the command line of a profile', () => {
  test('an agent: its name, then its args; a shell: the executable (quoted when it has spaces), its args, the profile\'s', () => {
    assert.equal(commandLineOf(CLAUDE), 'claude --dangerously-skip-permissions')
    assert.equal(commandLineOf(BASH), '"C:\\Program Files\\Git\\bin\\bash.exe" --login -i')
    assert.equal(commandLineOf(DEFAULT_SHELL), undefined, 'the default shell has no line')
    assert.equal(isAdjustable(CLAUDE), true)
    assert.equal(isAdjustable(DEFAULT_SHELL), false)
  })

  test('split: spaces separate, double quotes group, \\" is a quote, backslashes stay; an open quote is an error', () => {
    assert.deepEqual(splitCommandLine('  claude   --model  opus '), ['claude', '--model', 'opus'])
    assert.deepEqual(splitCommandLine('"C:\\Program Files\\x.exe" -a "b c" ""'), ['C:\\Program Files\\x.exe', '-a', 'b c', ''])
    assert.deepEqual(splitCommandLine('--msg "say \\"hi\\""'), ['--msg', 'say "hi"'])
    assert.deepEqual(splitCommandLine(''), [])
    assert.ok('error' in (splitCommandLine('claude "open') as object))
  })

  test('join and split go round', () => {
    for (const tokens of [['claude', '--x'], ['C:\\a b\\c.exe', '', 'say "hi"', 'plain']]) assert.deepEqual(splitCommandLine(joinCommandLine(tokens)), tokens)
  })
})

describe('only this time', () => {
  test('an agent launches with the args after its name; its name must stay first', () => {
    assert.deepEqual(adjustedLaunch(CLAUDE, 'claude --model opus'), { kind: 'claude', args: ['--model', 'opus'] })
    assert.deepEqual(adjustedLaunch(CLAUDE, 'Claude'), { kind: 'claude', args: [] })
    assert.ok('error' in adjustedLaunch(CLAUDE, 'soul --yolo'))
    assert.ok('error' in adjustedLaunch(CLAUDE, '   '))
    assert.ok('error' in adjustedLaunch(CLAUDE, 'claude "x'))
  })

  test('a shell launches with the executable first (the shell adapter reads args[0])', () => {
    assert.deepEqual(adjustedLaunch(BASH, '"C:\\Program Files\\Git\\bin\\bash.exe" --norc'), { kind: 'shell', args: ['C:\\Program Files\\Git\\bin\\bash.exe', '--norc'] })
    assert.deepEqual(adjustedLaunch(BASH, 'pwsh -NoLogo'), { kind: 'shell', args: ['pwsh', '-NoLogo'] })
    assert.ok('error' in adjustedLaunch(DEFAULT_SHELL, 'bash'))
  })

  test('the profile is never changed (frozen profiles: any write would throw)', () => {
    const before = JSON.stringify([CLAUDE, BASH])
    adjustedLaunch(CLAUDE, 'claude --other')
    adjustedProfileInput(CLAUDE, 'claude --other', 'Novo')
    adjustedLaunch(BASH, 'pwsh')
    adjustedProfileInput(BASH, 'pwsh -NoLogo', 'PS')
    assert.equal(JSON.stringify([CLAUDE, BASH]), before)
  })

  test('tetherd: the slot\'s launchArgs REPLACE the profile\'s args; the env stays; the saved profile is untouched', () => {
    const before = JSON.stringify([CLAUDE, BASH])
    const meta = (p: Profile, launchArgs?: string[]): SlotMeta => ({ v: 1, slotId: 's1', agent: p.agent, cwd: 'C:\\x', args: [], createdAt: '2026-12-12T00:00:00.000Z', hadConversation: false, profileId: p.id, ...(launchArgs ? { launchArgs } : {}) }) as SlotMeta
    // An agent: the edited args only (the profile's --dangerously-skip-permissions is gone), the profile's env kept.
    const edited = adjustedLaunch(CLAUDE, 'claude --model opus')
    if ('error' in edited) throw new Error(edited.error)
    const once = slotProfile(meta(CLAUDE, edited.args), [CLAUDE])
    assert.deepEqual(once, { id: 'atrium', name: 'Atrium', launch: { args: ['--model', 'opus'], env: { CLAUDE_CONFIG_DIR: 'C:\\cfg' } }, missing: false })
    // A shell: the edited executable leads, in place of the profile's shell command and args.
    assert.deepEqual(slotProfile(meta(BASH, ['pwsh', '-NoLogo']), [BASH]).launch, { args: ['pwsh', '-NoLogo'] })
    // Without the override: the profile as it is; a deleted profile's snapshot also takes the override.
    assert.deepEqual(slotProfile(meta(CLAUDE), [CLAUDE]).launch, launchOf(CLAUDE))
    assert.deepEqual(slotProfile({ ...meta(CLAUDE, ['--x']), profileArgs: ['--old'], profileEnv: { A: '1' } }, []).launch, { args: ['--x'], env: { A: '1' } })
    // An empty override is an override: no args at all.
    assert.deepEqual(slotProfile(meta(CLAUDE, []), [CLAUDE]).launch?.args, [])
    assert.equal(JSON.stringify([CLAUDE, BASH]), before)
    assert.deepEqual(launchOf(CLAUDE).args, ['--dangerously-skip-permissions'], 'the profile still launches with its own args')
  })
})

describe('Salvar como perfil novo', () => {
  test('a new profile: no id, never the default, the same agent, env, folder and options, the edited args', () => {
    const input = adjustedProfileInput(CLAUDE, 'claude --model opus', '  Atrium opus ')
    assert.deepEqual(input, { name: 'Atrium opus', agent: 'claude', args: ['--model', 'opus'], env: { CLAUDE_CONFIG_DIR: 'C:\\cfg' }, cwd: 'C:\\atrium', extensions: { browser: { serveToAgents: true } } })
    assert.ok(!('id' in (input as object)) && !('default' in (input as object)))
    if (!('error' in input)) { (input.env as Record<string, string>).X = '1'; input.extensions!.browser!.serveToAgents = false }
    assert.deepEqual(CLAUDE.env, { CLAUDE_CONFIG_DIR: 'C:\\cfg' }, 'copies, not the profile\'s own objects')
  })

  test('a shell: the edited executable, the rest as the profile\'s args', () => {
    assert.deepEqual(adjustedProfileInput(BASH, 'pwsh -NoLogo -NoProfile', 'PS'), { name: 'PS', agent: 'shell', args: ['-NoLogo', '-NoProfile'], shell: { command: 'pwsh', args: [] } })
  })

  test('a name is needed; a bad line is refused before saving', () => {
    assert.ok('error' in adjustedProfileInput(CLAUDE, 'claude', '  '))
    assert.ok('error' in adjustedProfileInput(CLAUDE, 'codex', 'X'))
    assert.equal(adjustedName(CLAUDE), 'Atrium (ajustado)')
  })
})

test('Esc: the adjusted line goes back first, before anything else', () => {
  assert.equal(escLayer({ query: 'x', recentsOpen: true, cheat: true, typed: true, adjust: true }), 'close-adjust')
  assert.equal(escLayer({ query: '', recentsOpen: false, typed: true }), 'clear-type')
})
