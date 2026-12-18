// Launch profiles: the file (defaults on first read, corrupt → backup + defaults, atomic writes), validation
// (args and env tether owns), ids, editing, and how a slot's profile resolves (current profile, else snapshot).
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { SlotMeta } from '../../src/core/event.ts'
import {
  findProfile,
  isUnsafe,
  launchOf,
  mergeMissingMotors,
  parseProfilesFile,
  ProfileError,
  ProfileStore,
  profilesPath,
  removeProfile,
  slotProfile,
  slugify,
  snapshotProfile,
  uniqueId,
  upsertProfile,
  validateProfile,
  type Profile,
} from '../../src/core/profile.ts'
import { defaultProfiles, readProfiles, writeProfiles } from '../../src/core/profile-sync.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { createSlot, readSlot, writeSlotMeta } from '../../src/core/store.ts'
import { tempDirs } from './tmp.helpers.ts'
import { AGENT_EXTENSIONS, agentsOn } from './registry.helpers.ts'

const homes = tempDirs('tether-profiles-')
after(() => homes.cleanup())

// The person turned on every agent extension (settings extensions.enabled): the lists below hold every agent CLI. A fresh install is the last describe.
let registryOn = agentsOn(AGENT_EXTENSIONS)
after(() => registryOn.dispose())

const meta = (extra: Partial<SlotMeta> = {}): SlotMeta => ({
  v: 1, slotId: 'aa000001', agent: 'claude', cwd: 'D:\\x', args: [], createdAt: '2026-10-29T00:00:00.000Z', ...extra,
})

describe('defaults and the file', () => {
  test('defaults: Claude (default, no factory dev profile), soul -g (default), a default shell; Git Bash only when bash.exe exists', () => {
    const d = defaultProfiles({ ProgramFiles: 'C:\\nowhere-at-all', PATH: '' }, 'win32')
    assert.deepEqual(d.map((p) => p.id), ['claude', 'soul', 'hands', 'codex', 'codex-dev', 'codewhale', 'codewhale-dev', 'hermes', 'hermes-dev', 'omp', 'omp-dev', 'opencode', 'opencode-dev', 'openclaude', 'openclaude-dev', 'qwen', 'qwen-dev', 'grok', 'grok-dev', 'crush', 'crush-dev', 'aider', 'aider-dev', 'claude-pela-soul', 'powershell'])
    assert.deepEqual(d.find((p) => p.id === 'hands'), { id: 'hands', name: 'hands', agent: 'hands', args: [] }, 'hands: no -g, not a default')
    assert.ok(!d.some((p) => p.id === 'claude-dev'), 'no factory "Claude modo dev"')
    assert.deepEqual(d.find((p) => p.id === 'codex-dev')!.args, ['--dangerously-bypass-approvals-and-sandbox'])
    assert.deepEqual(d.find((p) => p.id === 'soul')!.args, ['-g'])
    for (const agent of ['claude', 'soul', 'shell'] as const) assert.equal(d.filter((p) => p.agent === agent && p.default).length, 1, `one default for ${agent}`)
    assert.ok(d.find((p) => p.id === 'powershell')!.shell?.command)
    const posix = defaultProfiles({ SHELL: '/bin/zsh', PATH: '' }, 'linux')
    assert.deepEqual(posix.filter((p) => p.agent === 'shell').map((p) => [p.id, p.default]), [['shell', true]])
  })

  test('first read creates profiles.json with the defaults; the second read gives the same list', () => {
    const home = homes.make()
    const first = readProfiles(home)
    assert.equal(first.problem, undefined)
    assert.ok(existsSync(profilesPath(home)))
    const onDisk = JSON.parse(readFileSync(profilesPath(home), 'utf8')) as { v: number; profiles: Profile[] }
    assert.equal(onDisk.v, 1)
    assert.deepEqual(readProfiles(home).profiles, first.profiles)
    assert.deepEqual(onDisk.profiles, first.profiles)
  })

  test('corrupt file: copied aside, defaults written, problem reported; nothing of the user is lost', () => {
    const home = homes.make()
    writeFileSync(profilesPath(home), '{"v":1,"profiles":[{"id":"x"', 'utf8')
    const r = readProfiles(home)
    assert.ok(r.problem && /inválido/.test(r.problem), r.problem)
    assert.ok(r.backup && existsSync(r.backup), 'backup kept')
    assert.equal(readFileSync(r.backup!, 'utf8'), '{"v":1,"profiles":[{"id":"x"')
    assert.deepEqual(r.profiles.map((p) => p.id), defaultProfiles().map((p) => p.id))
    assert.equal(readProfiles(home).problem, undefined, 'the rewritten file reads clean')
  })

  test('wrong shape (valid JSON) is corrupt too; a malformed entry is skipped and reported, the rest kept', () => {
    const home = homes.make()
    writeFileSync(profilesPath(home), '[]')
    assert.match(readProfiles(home).problem ?? '', /formato desconhecido/)
    const home2 = homes.make()
    writeFileSync(profilesPath(home2), JSON.stringify({ v: 1, profiles: [{ id: 'ok', name: 'Ok', agent: 'claude', args: [] }, { id: 'bad', name: 'Bad' }, 'junk'] }))
    const r = readProfiles(home2)
    // claude has a profile in the file (so no claude default); every other motor enters with its defaults, after the file's
    assert.deepEqual(r.profiles.map((p) => p.id), ['ok', ...defaultProfiles().filter((p) => p.agent !== 'claude').map((p) => p.id)])
    assert.match(r.problem ?? '', /2 perfil/)
    assert.equal(readdirSync(home2).filter((f) => f.includes('corrompido')).length, 0, 'no backup for a readable file')
  })

  test('writeProfiles is atomic: no temp file left, content complete', () => {
    const home = homes.make()
    const profiles: Profile[] = [{ id: 'a', name: 'A', agent: 'claude', args: ['--model', 'haiku'] }]
    writeProfiles(home, profiles)
    assert.deepEqual(readdirSync(home), ['profiles.json'])
    assert.deepEqual(parseProfilesFile(readFileSync(profilesPath(home), 'utf8')), { ok: true, profiles, skipped: 0 })
  })

  test('ProfileStore reloads through the executor when the file changed on disk (another process edited it)', async () => {
    const home = homes.make()
    const ex = createExecutor({ mode: 'inline' })
    const store = new ProfileStore(home, ex)
    assert.ok((await store.fresh()).length > 0)
    const edited: Profile[] = [{ id: 'only', name: 'Only', agent: 'soul', args: [] }]
    // mtime resolution: make sure the signature differs (size does)
    writeProfiles(home, edited)
    // the other motors come in from the defaults (in memory); soul has a profile in the file, so no soul default
    const others = defaultProfiles().filter((p) => p.agent !== 'soul')
    assert.deepEqual(await store.fresh(), [...edited, ...others])
    const saved = store.save({ name: 'Novo', agent: 'claude', args: [] })
    assert.equal(saved.profile.id, 'novo')
    assert.deepEqual(store.profiles().map((p) => p.id), ['only', ...others.map((p) => p.id), 'novo'])
    store.delete('only')
    assert.deepEqual(store.profiles().map((p) => p.id), [...others.map((p) => p.id), 'novo'])
    await ex.close()
  })
})

describe('defaults of a motor missing from the file (merged on read, per motor)', () => {
  const env = { ProgramFiles: 'C:\nowhere-at-all', PATH: '' }
  const defaults = defaultProfiles(env, 'win32')
  const mk = (id: string, agent: Profile['agent'], extra: Partial<Profile> = {}): Profile => ({ id, name: id, agent, args: [], ...extra })
  const ps = mk('powershell', 'shell', { default: true })

  test("a file without hands: the hands default enters, after the file's profiles", () => {
    const file = [mk('claude', 'claude'), mk('soul', 'soul'), mk('codex', 'codex'), ps]
    const out = mergeMissingMotors(file, defaults)
    assert.deepEqual(out.map((p) => p.id), ['claude', 'soul', 'codex', 'powershell', 'hands', 'codewhale', 'codewhale-dev', 'hermes', 'hermes-dev', 'omp', 'omp-dev', 'opencode', 'opencode-dev', 'openclaude', 'openclaude-dev', 'qwen', 'qwen-dev', 'grok', 'grok-dev', 'crush', 'crush-dev', 'aider', 'aider-dev', 'claude-pela-soul'])
    assert.deepEqual(out.find((p) => p.id === 'hands'), defaults.find((p) => p.id === 'hands'))
  })

  test('a file with a hands profile of another id: the hands default does not enter', () => {
    const file = [...defaults.filter((p) => p.agent !== 'hands'), mk('hands-lab', 'hands')]
    assert.deepEqual(mergeMissingMotors(file, defaults), file)
  })

  test('claude-dev without claude: the claude defaults do not come back (merge is per motor, not per id)', () => {
    const file = [mk('claude-dev', 'claude'), ...defaults.filter((p) => p.agent !== 'claude')]
    const out = mergeMissingMotors(file, defaults)
    assert.deepEqual(out, file)
    assert.ok(!out.some((p) => p.id === 'claude'))
  })

  test('shells follow the same rule: any shell profile in the file means no shell default enters', () => {
    const file = [...defaults.filter((p) => p.agent !== 'shell'), mk('my-zsh', 'shell')]
    assert.deepEqual(mergeMissingMotors(file, defaults), file)
    const noShell = defaults.filter((p) => p.agent !== 'shell')
    assert.deepEqual(mergeMissingMotors(noShell, defaults).map((p) => p.id), [...noShell.map((p) => p.id), 'powershell'])
  })

  test("id clash with another motor's profile: the entering default gets a free id, the file's is untouched; its default flag is kept", () => {
    const mine = mk('hands', 'claude', { default: true })
    const taken = mk('hands-2', 'codex')
    const out = mergeMissingMotors([mine, taken], [mk('hands', 'hands', { default: true })])
    assert.deepEqual(out.map((p) => [p.id, p.agent]), [['hands', 'claude'], ['hands-2', 'codex'], ['hands-3', 'hands']])
    assert.equal(out[0], mine)
    assert.equal(out[2]!.default, true)
  })

  test("name clash (case-insensitive): the entering default gets suffix 2, 3; the file's profile is untouched", () => {
    const file = [mk('mine', 'claude', { name: 'Hands' }), mk('mine-2', 'codex', { name: 'hands 2' })]
    const out = mergeMissingMotors(file, [mk('hands', 'hands')])
    assert.deepEqual(out.map((p) => [p.id, p.name]), [['mine', 'Hands'], ['mine-2', 'hands 2'], ['hands', 'hands 3']])
  })

  test('reading does not write: a file lacking motors is merged in memory and stays byte-identical on disk', () => {
    const home = homes.make()
    const onlyClaude: Profile[] = [mk('claude-dev', 'claude', { args: ['--dangerously-skip-permissions'] })]
    writeProfiles(home, onlyClaude)
    const before = readFileSync(profilesPath(home), 'utf8')
    const r = readProfiles(home)
    assert.equal(r.problem, undefined)
    assert.deepEqual(r.profiles.map((p) => p.id), ['claude-dev', ...defaultProfiles().filter((p) => p.agent !== 'claude').map((p) => p.id)])
    assert.ok(r.profiles.some((p) => p.agent === 'hands'), 'hands shows up for a home that predates it')
    assert.equal(readFileSync(profilesPath(home), 'utf8'), before)
    assert.deepEqual(readdirSync(home), ['profiles.json'])
  })

  test('editing writes the merged list: the entering defaults reach the disk only when the user saves', () => {
    const home = homes.make()
    writeProfiles(home, [mk('claude-dev', 'claude')])
    const { profiles } = upsertProfile(readProfiles(home).profiles, { name: 'Outro', agent: 'claude', args: [] })
    writeProfiles(home, profiles)
    assert.ok(parseProfilesFile(readFileSync(profilesPath(home), 'utf8')).ok)
    assert.ok(JSON.parse(readFileSync(profilesPath(home), 'utf8')).profiles.some((p: Profile) => p.agent === 'hands'))
  })
})

describe('validation', () => {
  const base = { name: 'X', agent: 'claude' as const, args: [] as string[] }

  test('claude: the args tether controls are refused, each with its reason; --flag=value forms too', () => {
    for (const arg of ['--resume', '-r', '--continue', '-c', '--session-id', '--settings', '--fork-session', '--resume=abc', '--settings=x.json']) {
      const v = validateProfile({ ...base, args: ['--model', 'haiku', arg] })
      assert.equal(v.errors.length, 1, arg)
      assert.ok(v.errors[0]!.startsWith(`o argumento ${arg} não pode ficar no perfil: `), v.errors[0])
    }
    assert.match(validateProfile({ ...base, args: ['--fork-session'] }).errors[0]!, /bifurcar é uma ação por retomada/)
    assert.deepEqual(validateProfile({ ...base, args: ['--dangerously-skip-permissions', '--model', 'opus', '--resume-x'] }).errors, [])
  })

  test('soul: -r/--resume, -c/--continue, --session-id, --fork-session refused; -g, -P, --strategy fine', () => {
    for (const arg of ['-r', '--resume', '-c', '--continue', '--session-id', '--fork-session']) {
      assert.equal(validateProfile({ ...base, agent: 'soul', args: [arg] }).errors.length, 1, arg)
    }
    assert.deepEqual(validateProfile({ ...base, agent: 'soul', args: ['-g', '-P', 'guga', '--strategy', 'anthropic'] }).errors, [])
  })

  test('shell profiles: args are free (the shell gets them), shell only for shell', () => {
    assert.deepEqual(validateProfile({ ...base, agent: 'shell', args: ['-c'], shell: { command: 'bash', args: ['--login'] } }).errors, [])
    assert.match(validateProfile({ ...base, shell: { command: 'bash', args: [] } }).errors[0]!, /shell só vale/)
    assert.match(validateProfile({ ...base, agent: 'shell', args: [], shell: { command: ' ', args: [] } }).errors[0]!, /executável/)
  })

  test('env: TETHER_* and SOUL_SESSION_REPORT refused; CLAUDE* warned except CLAUDE_CONFIG_DIR', () => {
    const v = validateProfile({ ...base, env: { TETHER_HOME: 'x', tether_slot_id: 'y', SOUL_SESSION_REPORT: 'z', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: 'D:\\outra-conta', NODE_ENV: 'dev' } })
    assert.equal(v.errors.length, 3, v.errors.join('\n'))
    assert.ok(v.errors.every((e) => /não pode ficar no perfil/.test(e)))
    assert.deepEqual(v.warnings.length, 1)
    assert.match(v.warnings[0]!, /CLAUDECODE/)
    assert.match(validateProfile({ ...base, env: { 'A B': '1' } }).errors[0]!, /nome de variável inválido/)
  })

  test('name required; bad id refused; bad agent refused', () => {
    assert.match(validateProfile({ ...base, name: '  ' }).errors[0]!, /precisa de um nome/)
    assert.match(validateProfile({ ...base, id: 'Não Slug' }).errors[0]!, /id inválido/)
    assert.match(validateProfile({ ...base, agent: 'vim' as 'claude' }).errors[0]!, /agente inválido/)
  })
})

describe('ids and editing', () => {
  test('slugify / uniqueId', () => {
    assert.equal(slugify('Claude modo dev'), 'claude-modo-dev')
    assert.equal(slugify('  Sessão à noite!  '), 'sessao-a-noite')
    assert.equal(slugify('***'), 'perfil')
    assert.equal(uniqueId('Claude', ['claude', 'claude-2']), 'claude-3')
  })

  test('upsert: new profile gets an id from its name; a new default clears the agent\'s previous default', () => {
    const start = defaultProfiles({ PATH: '' }, 'linux')
    const r = upsertProfile(start, { name: 'Claude opus', agent: 'claude', args: ['--model', 'opus'], default: true })
    assert.equal(r.profile.id, 'claude-opus')
    assert.deepEqual(r.profiles.filter((p) => p.agent === 'claude' && p.default).map((p) => p.id), ['claude-opus'])
    assert.ok(r.profiles.find((p) => p.id === 'soul')!.default, 'other agents untouched')
    assert.ok(!('default' in r.profiles.find((p) => p.id === 'claude')!), 'the old default lost the key, not set to false')
  })

  test('upsert: edit by id keeps the id and position; renaming to another profile\'s name is refused', () => {
    const start = defaultProfiles({ PATH: '' }, 'linux')
    const r = upsertProfile(start, { id: 'codex-dev', name: 'Codex dev', agent: 'codex', args: ['--dangerously-bypass-approvals-and-sandbox', '--model', 'x'] })
    assert.equal(r.profiles.findIndex((p) => p.id === 'codex-dev'), start.findIndex((p) => p.id === 'codex-dev'))
    assert.equal(r.profile.name, 'Codex dev')
    assert.throws(() => upsertProfile(start, { id: 'codex-dev', name: 'claude', agent: 'codex', args: [] }), (e: Error) => e instanceof ProfileError && /já existe um perfil chamado "Claude"/.test(e.message))
    assert.throws(() => upsertProfile(start, { name: 'Z', agent: 'claude', args: ['--resume'] }), (e: Error) => e instanceof ProfileError && /--resume/.test(e.message))
  })

  test('upsert returns warnings (CLAUDE* env) without blocking; remove unknown id throws; findProfile by id or unique name', () => {
    const start = defaultProfiles({ PATH: '' }, 'linux')
    const r = upsertProfile(start, { name: 'Conta 2', agent: 'claude', args: [], env: { CLAUDE_CONFIG_DIR: 'D:\\c2', CLAUDE_X: '1' } })
    assert.equal(r.warnings.length, 1)
    assert.deepEqual(r.profile.env, { CLAUDE_CONFIG_DIR: 'D:\\c2', CLAUDE_X: '1' })
    assert.throws(() => removeProfile(start, 'nope'), ProfileError)
    assert.equal(removeProfile(start, 'soul').some((p) => p.id === 'soul'), false)
    assert.equal(findProfile(start, 'codex modo DEV')?.id, 'codex-dev')
    assert.equal(findProfile(start, 'claude')?.id, 'claude')
    assert.equal(findProfile(start, 'nada'), undefined)
  })
})

describe('a slot and its profile', () => {
  const profiles: Profile[] = [
    { id: 'dev', name: 'Dev', agent: 'claude', args: ['--dangerously-skip-permissions'], env: { CLAUDE_CONFIG_DIR: 'D:\\c2' } },
    { id: 'bash', name: 'Git Bash', agent: 'shell', args: ['-c', 'echo oi'], shell: { command: 'C:\\git\\bash.exe', args: ['--login'] } },
  ]

  test('launchOf: a shell profile puts the shell first (what the shell adapter reads), env only when non-empty', () => {
    assert.deepEqual(launchOf(profiles[0]!), { args: ['--dangerously-skip-permissions'], env: { CLAUDE_CONFIG_DIR: 'D:\\c2' } })
    assert.deepEqual(launchOf(profiles[1]!), { args: ['C:\\git\\bash.exe', '--login', '-c', 'echo oi'] })
  })

  test('slotProfile: no profile → nothing; current profile → its launch and name; deleted → the snapshot, flagged missing', () => {
    assert.deepEqual(slotProfile(meta(), profiles), { missing: false })
    const m = meta()
    assert.equal(snapshotProfile(m, profiles[0]!), true)
    assert.deepEqual([m.profileId, m.profileArgs, m.profileEnv], ['dev', ['--dangerously-skip-permissions'], { CLAUDE_CONFIG_DIR: 'D:\\c2' }])
    assert.equal(snapshotProfile(m, profiles[0]!), false, 'unchanged snapshot reports no change')
    const live = slotProfile(m, profiles)
    assert.deepEqual(live, { id: 'dev', name: 'Dev', launch: launchOf(profiles[0]!), missing: false })
    // edited profile: the launch follows the CURRENT profile, the snapshot is stale until the next launch refreshes it
    const edited: Profile[] = [{ ...profiles[0]!, args: ['--model', 'opus'], env: undefined }]
    assert.deepEqual(slotProfile(m, edited).launch, { args: ['--model', 'opus'] })
    assert.equal(snapshotProfile(m, edited[0]!), true)
    assert.equal(m.profileEnv, undefined, 'env dropped from the snapshot with the profile')
    // deleted: the snapshot carries on
    const gone = slotProfile(m, [])
    assert.deepEqual(gone, { id: 'dev', launch: { args: ['--model', 'opus'] }, missing: true })
  })

  test('store: a meta with profile fields round-trips; an old meta without them still reads; a malformed profileEnv does not', () => {
    const home = homes.make()
    const m = meta({ profileId: 'dev', profileArgs: ['--x'], profileEnv: { A: '1' } })
    createSlot(home, m)
    assert.deepEqual(readSlot(home, m.slotId), m)
    const old = meta({ slotId: 'aa000002' })
    writeSlotMeta(home, old)
    const back = readSlot(home, old.slotId)!
    assert.deepEqual(back, old)
    assert.deepEqual(slotProfile(back, profiles), { missing: false })
    writeFileSync(join(home, 'slots', 'aa000003.json'), JSON.stringify({ ...meta({ slotId: 'aa000003' }), profileEnv: { A: 1 } }))
    assert.equal(readSlot(home, 'aa000003'), undefined)
  })

  test('isUnsafe', () => {
    assert.equal(isUnsafe(['--model', 'haiku']), false)
    assert.equal(isUnsafe(['--dangerously-skip-permissions']), true)
    assert.equal(isUnsafe(['--dangerously-bypass-approvals-and-sandbox']), true)
    assert.equal(isUnsafe(['--model', 'o3', '--yolo']), true)
    assert.equal(isUnsafe(['--dangerously-bypass-hook-trust']), false)
    assert.equal(isUnsafe(['--permission-mode', 'bypassPermissions']), true)
    assert.equal(isUnsafe(['--permission-mode=bypassPermissions']), true)
    assert.equal(isUnsafe(['--permission-mode', 'plan']), false)
    assert.equal(isUnsafe(['--permission-mode']), false)
  })
})

describe('a fresh install (no extension chosen by the person)', () => {
  before(() => { registryOn.dispose(); registryOn = agentsOn([]) })

  test('the default profiles are claude, codex, codex-dev and the shell: no soul, hands, qwen, grok, crush, aider or any other CLI that is off', () => {
    assert.deepEqual(defaultProfiles({ ProgramFiles: 'C:\\nowhere-at-all', PATH: '' }, 'win32').map((p) => p.id), ['claude', 'codex', 'codex-dev', 'powershell'])
    assert.deepEqual(defaultProfiles({ SHELL: '/bin/zsh', PATH: '' }, 'linux').map((p) => p.id), ['claude', 'codex', 'codex-dev', 'shell'])
  })

  test('the first read of profiles.json writes only those', () => {
    const home = homes.make()
    assert.deepEqual(readProfiles(home).profiles.filter((p) => p.agent !== 'shell').map((p) => p.id), ['claude', 'codex', 'codex-dev'])
  })
})
