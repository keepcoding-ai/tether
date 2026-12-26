// What only the person did with the launch profiles, a pause under way, the patrol, the look and the unread mark of a pane, as
// functions (src/daemon/functions/{profiles,panes}.ts), on a real tetherd with a home of its own: a being of total reach does it and
// it is written in its name; to any other caller they do not exist; no secret of a profile in an answer, an error or the log.
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { FunctionOutcome } from '../../app/shared/functions.ts'
import { slotAttentionPath, slotMetaPath, slotPauseReportPath, slotRondaPath } from '../../src/core/paths.ts'
import { profilesPath, type Profile } from '../../src/core/profile.ts'
import { beingFunctionCaller } from '../../src/daemon/beings/caller.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { callFunctionTool } from '../../src/daemon/functions/mcp.ts'
import { paneFunctions } from '../../src/daemon/functions/panes.ts'
import { profileFunctions } from '../../src/daemon/functions/profiles.ts'
import type { FunctionCaller } from '../../src/daemon/functions/registry.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const READS = ['profile.list', 'pause.get', 'ronda.get']
const IDS = [...READS, 'profile.save', 'profile.delete', 'pause.remove', 'pause.cancel', 'pause.resume', 'pause.more-answer', 'ronda.set', 'ronda.off', 'pane.identity', 'pane.unread'].sort()
/** Each in a place a value could leave by: a variable, an argument, a glued one, the shell, a name written wrong, an option of an extension. */
const SECRETS = { env: 'zq-env-11', arg: 'zq-arg-22', plain: 'zq-plain-33', shell: 'zq-shell-44', wrong: 'zq-wrong-55', option: 'zq-option-66', fresh: 'zq-fresh-77' }

describe('the things of the person as functions', () => {
  const home = tempHome()
  const logs: string[] = []
  const said: string[] = []
  const log = (m: string): void => { logs.push(m) }
  const door = new DoorHost({ log, beings: true })
  const sol = beingFunctionCaller({ id: 'being-sol', name: 'Sol' })
  let daemon: Daemon
  let app: Recorder
  let s1: string, s2: string
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels

  const run = async (caller: FunctionCaller, id: string, input?: unknown): Promise<FunctionOutcome> => {
    const r = (await callFunctionTool(door.functions, caller, 'run', { id, ...(input !== undefined ? { input } : {}) }))!
    said.push(JSON.stringify(r))
    return r.structuredContent as FunctionOutcome
  }
  const done = async (id: string, input?: unknown): Promise<any> => {
    const r = await run(sol, id, input)
    assert.ok(r.ok, `${id}: ${JSON.stringify(r)}`)
    return r.output
  }
  const code = async (id: string, input?: unknown): Promise<string> => { const r = await run(sol, id, input); return r.ok ? 'ok' : r.code }
  const wrote = (what: string): number => logs.filter((l) => l === `functions: o ser "Sol" (being-sol) ${what}`).length
  const stored = (id: string): Profile | undefined => (JSON.parse(readFileSync(profilesPath(home), 'utf8')) as { profiles: Profile[] }).profiles.find((p) => p.id === id)
  const attention = async (id: string): Promise<string | undefined> => (await app.client.request({ t: 'list' })).slots!.find((s) => s.slotId === id)?.attention

  const turn = async (id: string, kind: 'start' | 'done'): Promise<void> => {
    writeFileSync(slotAttentionPath(home, id), JSON.stringify({ ts: new Date().toISOString(), kind }))
    await waitUntil(() => (daemon.slots().find((s) => s.slotId === id)?.turn === 'busy') === (kind === 'start'), 10_000, `${id} ${kind}`)
  }

  before(async () => {
    contribution.channels = () => []
    mkdirSync(join(home, 'work'))
    writeFileSync(join(home, 'agent.cjs'), "process.stdout.write('READY\\r\\n'); process.stdin.on('data', () => {}); setInterval(() => {}, 60000)")
    const claude: AgentAdapter = {
      name: 'claude', sessionExists: async () => 'unknown', title: async (b) => b.title,
      plan: (input): LaunchPlan => {
        const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && e[0] !== 'NODE_TEST_CONTEXT'))
        return { command: process.execPath, args: [join(home, 'agent.cjs')], cwd: input.slot.cwd, env }
      },
    }
    daemon = await startDaemon({ home, pipe: uniquePipe(home), door, log, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude }, channelOf: () => 'listening' } as never)
    const { registry } = door.beings!
    await registry.ready
    await registry.add('Sol', { desks: 'all', house: 'yes' })
    await registry.add('Casa', { house: 'yes' })
    await registry.add('Mesas', { desks: 'all' })
    await registry.add('Ana')
    app = await Recorder.connect(daemon.pipe)
    s1 = (await app.client.request({ t: 'create', kind: 'claude', cwd: join(home, 'work'), start: true })).slot!.slotId
    s2 = (await app.client.request({ t: 'create', kind: 'claude', cwd: join(home, 'work'), start: true })).slot!.slotId
  })
  after(async () => { app?.close(); await daemon?.close(); contribution.channels = savedChannels; await removeHome(home) })

  test('to a being with only the house, only the desks or none they do not exist, as an invented id; nor to who is no being', async () => {
    const input: Record<string, Record<string, unknown>> = {
      'profile.save': { name: 'Intruso', agent: 'claude' }, 'profile.delete': { profile: 'claude', confirm: true }, 'pause.remove': { pane: s1 }, 'pause.cancel': { confirm: true },
      'pause.more-answer': { pane: s1, accept: true }, 'ronda.get': { pane: s1 }, 'ronda.set': { pane: s1 }, 'ronda.off': { pane: s1 }, 'pane.identity': { pane: s1, hue: 1 }, 'pane.unread': { pane: s1 },
    }
    const file = readFileSync(profilesPath(home), 'utf8')
    const others = ['Casa', 'Mesas', 'Ana'].map((name) => beingFunctionCaller({ id: `being-${name.toLowerCase()}`, name }))
    for (const caller of others) for (const id of IDS) {
      assert.equal(door.functions.describe(caller, id), undefined, id)
      assert.deepEqual(await run(caller, id, input[id] ?? {}), JSON.parse(JSON.stringify(await run(caller, 'pane.nope', {})).replace('pane.nope', id)))
    }
    // The function itself refuses, with no catalog in front of it.
    const never = new Proxy({ total: (id: string) => !door.isolated(id), log }, { get: (t, k) => (k in t ? t[k as 'log'] : () => assert.fail(`${String(k)} was asked`)) }) as never
    const pane: FunctionCaller = { verb: { slotId: s1, state: { slotId: s1 } as SlotState, via: 'mcp', proven: true }, by: { slotId: s1 } }
    const all = [...profileFunctions(never), ...paneFunctions(never)]
    assert.deepEqual(all.map((f) => f.info.id).sort(), IDS)
    for (const caller of [...others, pane]) for (const fn of all) await assert.rejects(async () => fn.run(caller, input[fn.info.id] ?? {}), { code: 'unknown-function' }, fn.info.id)
    assert.equal(readFileSync(profilesPath(home), 'utf8'), file)
    for (const { info } of all) assert.deepEqual([info.scope, info.secret, info.houseEffect === undefined], ['person', true, READS.includes(info.id)], info.id)
  })

  test('profiles: a total being creates, edits what it names and deletes; the values stay in the file and nowhere else', async () => {
    const made = await done('profile.save', { name: 'Obra', agent: 'claude', args: ['--api-key', SECRETS.arg, SECRETS.plain, '--verbose'], env: { API_TOKEN: SECRETS.env, MODE: 'x' } })
    assert.deepEqual([made.id, made.created, made.args, made.env], ['obra', true, 4, ['API_TOKEN', 'MODE']])
    // An option of an extension put by the person stays through an edit, and only its name is told.
    await app.client.request({ t: 'profile-save', profile: { ...stored('obra')!, extensions: { browser: { token: SECRETS.option } } } })
    const row = (await done('profile.list')).profiles.find((p: any) => p.id === 'obra')
    assert.deepEqual([row.env, row.args[1], row.args[3], row.options], [['API_TOKEN', 'MODE'], '[redacted]', '--verbose', { browser: ['token'] }])
    said.pop() // an argument that does not look like a secret is shown, as in every view of a profile

    await done('profile.save', { profile: 'obra', name: 'Obra 2', env: { MORE: SECRETS.fresh }, removeEnv: ['MODE'], default: false })
    assert.deepEqual(stored('obra'), {
      id: 'obra', name: 'Obra 2', agent: 'claude', args: ['--api-key', SECRETS.arg, SECRETS.plain, '--verbose'], env: { API_TOKEN: SECRETS.env, MORE: SECRETS.fresh }, extensions: { browser: { token: SECRETS.option } },
    })
    await done('profile.save', { name: 'Casca', agent: 'shell', shell: { command: 'node', args: [`--token=${SECRETS.shell}`] } })
    await done('profile.save', { profile: 'casca', shell: { command: 'pwsh' } })
    assert.deepEqual(stored('casca')!.shell, { command: 'pwsh', args: [`--token=${SECRETS.shell}`] })

    const before = readFileSync(profilesPath(home), 'utf8')
    const masks = [{ args: ['--api-key', '[redacted]'] }, { env: { API_TOKEN: '•••' } }]
    for (const m of masks) assert.equal(await code('profile.save', { profile: 'obra', ...m }), 'masked-value')
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ profile: 'obra', env: { [`KEY=${SECRETS.wrong}`]: 'x' } }, /env: a name/], [{ profile: 'obra', args: ['ok', `--session-id=${SECRETS.wrong}`] }, /args\[1\]/],
      [{ profile: 'obra', shell: { command: SECRETS.wrong } }, /shell: only/], [{ profile: 'obra', name: 'casca' }, /another profile has this name/],
      [{ name: 'X', agent: SECRETS.wrong }, /agent: it is not/], [{ name: ' ', agent: 'claude' }, /name: it is empty/],
    ]
    for (const [input, why] of bad) {
      const r = await run(sol, 'profile.save', input)
      assert.ok(!r.ok && r.code === 'invalid-profile' && why.test(r.message), JSON.stringify(r))
    }
    assert.equal(await code('profile.save', { profile: SECRETS.wrong, name: 'x' }), 'unknown-profile')
    assert.equal(await code('profile.save', { name: 'x' }), 'invalid-input')
    assert.equal(await code('profile.save', { profile: 'obra', [SECRETS.wrong]: SECRETS.wrong, args: SECRETS.wrong }), 'invalid-input')
    assert.equal(await code('profile.save', { profile: 'obra', agent: 'codex' }), 'invalid-input')
    assert.equal(await code('profile.delete', { profile: 'obra' }), 'needs-confirm')
    assert.equal(readFileSync(profilesPath(home), 'utf8'), before, 'nothing was written by a refusal')

    await done('profile.delete', { profile: 'obra', confirm: true })
    assert.equal(stored('obra'), undefined)
    assert.equal(await code('profile.delete', { profile: 'obra', confirm: true }), 'unknown-profile')
    assert.deepEqual([wrote('criou o perfil obra'), wrote('mudou o perfil obra'), wrote('apagou o perfil obra')], [1, 1, 1])
    const text = [...said, ...logs].join('\n')
    for (const [where, v] of Object.entries(SECRETS)) assert.equal(text.includes(v), false, where)
  })

  test('the look and the unread mark of a pane, by its id', async () => {
    assert.deepEqual(await done('pane.identity', { pane: s1, emblem: 'reviewer', hue: 216 }), { pane: s1, emblem: 'reviewer', hue: 216 })
    assert.deepEqual(await done('pane.identity', { pane: s1, clear: ['emblem'] }), { pane: s1, hue: 216 })
    const meta = JSON.parse(readFileSync(slotMetaPath(home, s1), 'utf8')) as { emblem?: string; hue?: number }
    assert.deepEqual([meta.emblem, meta.hue], [undefined, 216])
    assert.equal(await code('pane.identity', { pane: s1 }), 'invalid-input')
    assert.equal(await code('pane.identity', { pane: 'nope', hue: 1 }), 'unknown-slot')
    const at = await attention(s1)
    assert.deepEqual(await done('pane.unread', { pane: s1 }), { pane: s1, changed: true })
    assert.notEqual(await attention(s1), at)
    assert.equal((await done('pane.unread', { pane: s1 })).changed, false)
    assert.equal((await done('pane.unread', { pane: s1, unread: false })).changed, true)
    assert.equal(await attention(s1), at)
    assert.equal(await code('pane.unread', { pane: 'nope' }), 'unknown-slot')
    assert.deepEqual([wrote(`mudou o emblema ou a cor do painel ${s1}`), wrote(`marcou o painel ${s1} como não lido`), wrote(`marcou o painel ${s1} como lido`)], [2, 1, 1])
  })

  test('the patrol of a pane: what the being writes reaches the agent with its name, and the log has none of it', async () => {
    contribution.channels = savedChannels
    try {
      assert.deepEqual(await done('ronda.get', { pane: s1 }), {})
      const set = await done('ronda.set', { pane: s1, interval: '30m', nudge: 's3cret nudge', criterion: 's3cret end' })
      assert.deepEqual([set.outcome, set.patrol.intervalMinutes, set.patrol.nudge, set.patrol.criterion], ['created', 30, 'Sol: s3cret nudge', 'Sol: s3cret end'])
      assert.equal((JSON.parse(readFileSync(slotRondaPath(home, s1), 'utf8')) as { nudge: string }).nudge, 'Sol: s3cret nudge')
      const quiet = await done('ronda.set', { pane: s1, nudge: '' })
      assert.deepEqual([quiet.patrol.nudge, quiet.patrol.criterion], [undefined, 'Sol: s3cret end'])
      assert.equal(await code('ronda.set', { pane: s1, interval: 'never' }), 'bad-request')
      assert.equal(await code('ronda.set', { pane: s1, nudge: 'x'.repeat(401) }), 'invalid-input')
      assert.equal(await code('ronda.off', { pane: s1 }), 'ronda-criterion')
      assert.equal((await done('ronda.off', { pane: s1, force: true })).outcome, 'off')
      assert.equal((await done('ronda.off', { pane: s1 })).outcome, 'was-off')
      assert.equal(await code('ronda.get', { pane: 'nope' }), 'unknown-slot')
    } finally { contribution.channels = () => [] }
    assert.deepEqual([wrote(`ajustou a ronda do painel ${s1}`), wrote(`desligou a ronda do painel ${s1}`)], [2, 1])
    assert.doesNotMatch(logs.join('\n'), /s3cret/)
  })

  test('a pause under way: read, left by one pane, resumed and cancelled', async () => {
    assert.deepEqual(await done('pause.get'), {})
    for (const [id, input] of [['pause.cancel', {}], ['pause.resume', {}], ['pause.remove', { pane: s1 }], ['pause.more-answer', { pane: s1, accept: true }]] as const) assert.equal(await code(id, input), 'no-pause', id)
    const start = async (ids: string[]): Promise<string> => {
      for (const id of ids) await turn(id, 'start')
      return (await app.client.request({ t: 'pause-start', slotIds: ids })).pause!.id
    }
    const report = (id: string, batchId: string, kind: string, more: object = {}): void => appendFileSync(slotPauseReportPath(home, id), JSON.stringify({ ts: new Date().toISOString(), batchId, kind, ...more }) + '\n')
    const entry = async (id: string): Promise<any> => (await done('pause.get')).pause?.panes.find((p: any) => p.pane === id)
    const comes = async (what: string, ok: () => Promise<boolean>): Promise<void> => { for (let i = 0; i < 300; i++) { if (await ok()) return; await sleep(20) } assert.fail(what) }

    const first = await start([s1, s2])
    assert.deepEqual([(await done('pause.get')).pause.id, (await entry(s1)).state], [first, 'listening'])
    assert.equal(await code('pause.more-answer', { pane: s1, accept: true }), 'bad-request', 'it asked for no more time')
    report(s1, first, 'more', { minutes: 5, text: 'falta um teste' })
    await comes('more time asked', async () => (await entry(s1)).more !== undefined)
    await done('pause.more-answer', { pane: s1, accept: true })
    assert.deepEqual((await entry(s1)).more, { minutes: 5, reason: 'falta um teste', answer: 'accepted' })
    assert.equal(await code('pause.resume'), 'bad-request', 'nobody stopped yet')
    assert.equal(await code('pause.remove', { pane: 'nope' }), 'unknown-slot')
    assert.equal(await code('pause.resume', { panes: ['nope'] }), 'unknown-slot')
    const left = (await done('pause.remove', { pane: s2 })).pause
    assert.equal(left.panes.find((p: any) => p.pane === s2).state, 'removed')
    report(s1, first, 'done', { text: 'do passo 3' })
    await comes('stopped', async () => (await entry(s1)).state === 'stopped')
    assert.equal((await entry(s1)).note, 'do passo 3')
    await turn(s1, 'done')
    await done('pause.resume', { panes: [s1] })
    await comes('the pause ends once all resumed', async () => (await done('pause.get')).pause === undefined)
    await turn(s2, 'done')

    const second = await start([s1])
    assert.equal(await code('pause.cancel'), 'needs-confirm')
    assert.equal((await done('pause.get')).pause.id, second)
    assert.equal((await done('pause.cancel', { confirm: true })).pause.state, 'closed')
    assert.deepEqual(await done('pause.get'), {})
    assert.deepEqual([`aceitou mais tempo ao painel ${s1} na pausa ${first}`, `tirou o painel ${s2} da pausa ${first}`, `retomou da pausa ${first}: ${s1}`, `cancelou a pausa ${second}`].map(wrote), [1, 1, 1, 1])
    assert.doesNotMatch(logs.join('\n'), /do passo 3|falta um teste/)
  })
})
