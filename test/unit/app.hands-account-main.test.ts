// The account at an organization, the side that runs the hands (app/main/hands-account-main.ts), against a fake hands
// (fixtures/fake-hands.mjs, pointed by TETHER_HANDS_CMD): no network, a home of its own for each test.
import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ENV_HANDS_CMD, handsDataDir } from '../../src/agents/hands.ts'
import type { HandsAccountState } from '../../src/agents/hands-account.ts'
import { markBySignIn, readBySignIn } from '../../app/main/hands-by-sign-in.ts'
import { HandsAccount, registerHandsAccount, type HandsAccountTimes } from '../../app/main/hands-account-main.ts'
import { tempDirs } from './tmp.helpers.ts'

const FAKE = fileURLToPath(new URL('./fixtures/fake-hands.mjs', import.meta.url))
const ORG = 'https://agentes.exemplo.com'
const CODE = `using ${ORG}\nasking this host for a login code…\n\nyour code\n  KTRP-4821\n\nopen ${ORG}/device?user_code=KTRP-4821\n(tried to open your browser too)\n\nwaiting for approval (the code is valid for 10 minutes)…\n`
const SIGNED = 'signed in as eu@exemplo.com · house 0b1c — the key is stored in there\n'
const LIST = JSON.stringify([{ id: 'sara', persona_name: 'Sara' }, { id: 'bento', persona_name: 'Bento' }])
const AGENTS = [{ id: 'sara', name: 'Sara' }, { id: 'bento', name: 'Bento' }]

const dirs = tempDirs('tether-hands-account-')
const VARS = [ENV_HANDS_CMD, 'FAKE_HANDS_PLAN', 'HANDS_SESSION_EVENTS', 'HANDS_SHARED_FOLDERS']
const before = Object.fromEntries(VARS.map((k) => [k, process.env[k]]))
const accounts: HandsAccount[] = []
let home = ''
let planFile = ''
let states: HandsAccountState[] = []
let logs: string[] = []

interface Step { out?: string; err?: string | string[]; code?: number; wait?: string; hang?: boolean }
const plan = (p: Record<string, Step>): void => writeFileSync(planFile, JSON.stringify(p))
interface Ran { pid: number; args: string[]; cwd: string; configDir: string; noUpdate: string; report?: string; shared?: string }
const ran = (): Ran[] => (existsSync(`${planFile}.log`) ? readFileSync(`${planFile}.log`, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Ran) : [])
const accountFile = (): string => join(home, 'hands', 'account.json')
const remember = (address = ORG): void => { mkdirSync(join(home, 'hands'), { recursive: true }); writeFileSync(accountFile(), JSON.stringify({ v: 1, address })) }
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(what: string, ok: () => boolean): Promise<void> {
  const end = Date.now() + 15_000
  while (!ok()) {
    if (Date.now() > end) assert.fail(`waited for ${what}; states ${JSON.stringify(states)}; logs ${JSON.stringify(logs)}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}
const last = (): HandsAccountState | undefined => states.at(-1)
function account(times: Partial<HandsAccountTimes> = {}): HandsAccount {
  const a = new HandsAccount({ home, times, onChange: (s) => states.push(s), log: (m) => logs.push(m) })
  accounts.push(a)
  return a
}

beforeEach(() => {
  home = dirs.make()
  planFile = join(home, 'plan.json')
  states = []
  logs = []
  process.env[ENV_HANDS_CMD] = `"${process.execPath}" "${FAKE}"`
  process.env.FAKE_HANDS_PLAN = planFile
})
afterEach(async () => {
  for (const a of accounts.splice(0)) a.stop()
  await until('every process to end', () => ran().every((r) => !alive(r.pid)))
  for (const k of VARS) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k] }
})
after(() => dirs.cleanup())

test('no account: out, and a list asks to sign in without running anything', async () => {
  const a = account()
  assert.deepEqual(await a.state(), { state: 'out' })
  const r = await a.listAgents()
  assert.equal(!r.ok && r.problem.kind, 'no-account')
  assert.deepEqual(ran(), [])
})

test('signing in: the code comes out, then in, then the agents; only the address is kept', async () => {
  const go = join(home, 'go')
  plan({ login: { err: [CODE.slice(0, 70), CODE.slice(70), SIGNED], wait: go }, agents: { out: LIST } })
  process.env.HANDS_SESSION_EVENTS = 'x'
  process.env.HANDS_SHARED_FOLDERS = 'y'
  const a = account()
  assert.deepEqual(await a.signIn(`${ORG}/app/`), { ok: true })
  await until('the code', () => { const s = last(); return s?.state === 'entering' && s.code !== undefined })
  assert.deepEqual(last(), { state: 'entering', address: ORG, code: 'KTRP-4821', url: `${ORG}/device?user_code=KTRP-4821`, browserOpened: true })
  const again = await a.signIn(ORG)
  assert.equal(!again.ok && again.problem.kind, 'busy')
  assert.ok(!existsSync(accountFile()), 'nothing is kept before the end')
  writeFileSync(go, '')
  await until('the agents', () => { const s = last(); return s?.state === 'in' && s.agents !== undefined })
  assert.deepEqual(last(), { state: 'in', address: ORG, agents: AGENTS })
  assert.deepEqual(states.map((s) => s.state), ['entering', 'entering', 'in', 'in'])
  assert.deepEqual(JSON.parse(readFileSync(accountFile(), 'utf8')), { v: 1, address: ORG })
  assert.deepEqual(readdirSync(join(home, 'hands')), ['account.json'], 'no temp file left')
  const [login, list] = ran()
  assert.deepEqual(login!.args, ['login', '-H', ORG])
  assert.deepEqual(list!.args, ['agents', '-H', ORG, '--json'])
  for (const r of [login!, list!]) assert.deepEqual([r.configDir, r.noUpdate, r.report, r.shared], [handsDataDir(home), '1', undefined, undefined])
  assert.ok(!JSON.stringify([states, logs]).includes('eu@exemplo.com'))
})

test('a new start remembers the address; an empty list is a success; calls at once share one process', async () => {
  remember()
  plan({ agents: { out: '[]\n' } })
  const a = account()
  assert.deepEqual(await a.state(), { state: 'in', address: ORG })
  const [x, y] = await Promise.all([a.listAgents(), a.listAgents()])
  assert.deepEqual(x, { ok: true, address: ORG, agents: [] })
  assert.deepEqual(y, x)
  assert.equal(ran().length, 1)
  assert.deepEqual(await a.state(), { state: 'in', address: ORG, agents: [] })
})

test('a list that fails says why, in the state too', async () => {
  remember()
  const a = account()
  plan({ agents: { out: LIST } })
  assert.ok((await a.listAgents()).ok)
  const fail = async (step: Step): Promise<string | undefined> => { plan({ agents: step }); const r = await a.listAgents(); return r.ok ? undefined : r.problem.kind }
  assert.equal(await fail({ err: 'hands: fetch failed\n', code: 1 }), 'unreachable')
  const offline = await a.state()
  assert.ok(offline.state === 'in' && offline.problem?.kind === 'unreachable' && offline.agents?.length === 2, 'the last list stays with no network')
  assert.equal(await fail({ err: 'hands: key_expired\n', code: 1 }), 'expired')
  const expired = await a.state()
  assert.ok(expired.state === 'in' && expired.problem?.kind === 'expired' && expired.agents === undefined)
  logs = []
  assert.equal(await fail({ err: 'hands: odd sup_segredo123 thing\n', code: 1 }), 'not-understood')
  assert.ok(logs.length === 1 && logs[0]!.includes('odd') && !logs[0]!.includes('segredo'), logs.join())
  assert.equal(await fail({ out: 'not json' }), 'not-understood')
  assert.equal(await fail({ err: `hands: no access key for ${ORG} — no hosts.json entry in x\n`, code: 1 }), 'no-account')
  assert.deepEqual(await a.state(), { state: 'out', address: ORG }, 'the address stays to fill the field')
})

test('a hands that never answers is ended at the deadline', async () => {
  remember()
  plan({ agents: { hang: true } })
  const r = await account({ listMs: 1500 }).listAgents()
  assert.equal(!r.ok && r.problem.kind, 'unreachable')
  assert.equal(ran().length, 1)
  await until('the process to end', () => !alive(ran()[0]!.pid))
})

test('no hands to run', async () => {
  remember()
  process.env[ENV_HANDS_CMD] = join(home, 'nao-existe.exe')
  const a = account()
  const list = await a.listAgents()
  assert.equal(!list.ok && list.problem.kind, 'hands-missing')
  await a.signIn(ORG)
  await until('the end', () => { const s = last(); return s?.state === 'in' && s.problem?.kind === 'hands-missing' })
})

test('a bad address starts nothing', async () => {
  const r = await account().signIn('http://agentes.exemplo.com')
  assert.equal(!r.ok && r.problem.kind, 'invalid-address')
  assert.deepEqual([ran(), states], [[], []])
})

test('cancelling ends the sign-in and only it', async () => {
  remember()
  plan({ login: { err: [CODE, ''], hang: true }, agents: { out: LIST, wait: join(home, 'go') } })
  const a = account()
  const list = a.listAgents()
  await a.signIn('https://outra.exemplo.com')
  await until('the code', () => { const s = last(); return s?.state === 'entering' && s.code !== undefined })
  await until('both processes', () => ran().length === 2)
  const pid = (c: string): number => ran().find((r) => r.args[0] === c)!.pid
  a.cancelSignIn()
  assert.deepEqual(last(), { state: 'in', address: ORG }, 'the account from before stays, with no problem')
  await until('the sign-in to end', () => !alive(pid('login')))
  assert.ok(alive(pid('agents')), 'the list goes on')
  writeFileSync(join(home, 'go'), '')
  assert.ok((await list).ok)
  assert.equal(JSON.parse(readFileSync(accountFile(), 'utf8')).address, ORG)
})

test('cancelled before the hands even started, it never starts', async () => {
  plan({ login: { hang: true } })
  const a = account()
  await a.state()
  const r = a.signIn(ORG)
  await until('entering', () => last()?.state === 'entering')
  a.cancelSignIn()
  assert.deepEqual(await r, { ok: true })
  assert.deepEqual(last(), { state: 'out' })
  assert.deepEqual(ran(), [])
})

test('a sign-in that fails says why and keeps no address', async () => {
  const a = account({ codeMs: 1500 })
  const fail = async (step: Step): Promise<void> => { states = []; plan({ login: step }); await a.signIn(ORG); await until('the end', () => last()?.state === 'out') }
  const problem = (): string | undefined => { const s = last(); return s?.state === 'out' ? s.problem?.kind : undefined }
  await fail({ err: [CODE, 'hands: the login was denied\n'], code: 1 })
  assert.equal(problem(), 'denied')
  await fail({ err: CODE.replace('your code', 'le code') + '', hang: true })
  assert.equal(problem(), 'not-understood', 'a text it does not know ends the process, it does not wait')
  await fail({ err: `using ${ORG}\n`, hang: true })
  assert.equal(problem(), 'unreachable', 'the code never came')
  assert.ok(!existsSync(accountFile()))
})

test('the code out, the deadline follows its validity', async () => {
  plan({ login: { err: [CODE.replace('10 minutes', '1 seconds'), ''], hang: true } })
  await account({ graceMs: 200 }).signIn(ORG)
  await until('the end', () => { const s = last(); return s?.state === 'out' && s.problem?.kind === 'code-expired' })
})

test('signing out: over, over here only, or not at all', async () => {
  remember()
  const a = account()
  plan({ logout: { err: 'hands: C:\\x\\hosts.json could not be read: NOT revoked\n', code: 1 } })
  const no = await a.signOut()
  assert.equal(!no.ok && no.problem.kind, 'not-understood')
  assert.equal((await a.state()).state, 'in')
  assert.ok(existsSync(accountFile()))

  plan({ logout: { out: 'signed out\n' } })
  assert.deepEqual(await a.signOut(), { ok: true })
  assert.deepEqual(await a.state(), { state: 'out' })
  assert.ok(!existsSync(accountFile()))
  assert.deepEqual(ran().at(-1)!.args, ['logout', '-H', ORG])

  remember()
  plan({ logout: { err: 'hands: 1 key(s) are STILL VALID on the server (key ids: k1) — the host did not answer (fetch failed)\n', code: 1 } })
  const b = account()
  const kept = await b.signOut()
  assert.ok(kept.ok && kept.problem?.kind === 'not-revoked')
  assert.equal((await b.state()).state, 'out')
})

test('signing in right after asking to sign out waits for it', async () => {
  remember()
  plan({ logout: {}, login: { err: CODE + SIGNED }, agents: { out: LIST } })
  const a = account()
  const out = a.signOut()
  await a.signIn('https://outra.exemplo.com')
  assert.deepEqual(await out, { ok: true })
  await until('the agents', () => { const s = last(); return s?.state === 'in' && s.agents !== undefined })
  assert.deepEqual(ran().map((r) => r.args[0]), ['logout', 'login', 'agents'])
  assert.equal(JSON.parse(readFileSync(accountFile(), 'utf8')).address, 'https://outra.exemplo.com')
})

test('the mark of "Entrar" outlives an expired key, changing accounts and signing out', async () => {
  assert.equal(await readBySignIn(home), false)
  assert.equal(await markBySignIn(home, () => {}), true)
  remember()
  plan({ logout: {}, login: { err: CODE + SIGNED }, agents: { err: 'answered 401 unauthorized\n', code: 1 } })
  const a = account()
  await a.listAgents()
  const at = last()
  assert.equal(at?.state === 'in' && at.problem?.kind, 'expired')
  assert.equal(await readBySignIn(home), true, 'expired')
  await a.signOut()
  assert.equal(await readBySignIn(home), true, 'out')
  await a.signIn('https://outra.exemplo.com')
  await until('the other account', () => last()?.state === 'in')
  await a.listAgents()
  await a.signOut()
  assert.ok(!existsSync(accountFile()))
  assert.equal(await readBySignIn(home), true, 'changed and out')
})

test('a mark that cannot be written, or does not read, is no mark, and nothing throws', async () => {
  writeFileSync(join(home, 'hands'), 'a file where the folder goes')
  const said: string[] = []
  assert.equal(await markBySignIn(home, (m) => said.push(m)), false)
  assert.equal(said.length, 1)
  assert.equal(await readBySignIn(home), false)
  const other = dirs.make()
  mkdirSync(join(other, 'hands'))
  for (const text of ['{', 'null', '{"turnedOnBySignIn":"sim"}']) {
    writeFileSync(join(other, 'hands', 'by-sign-in.json'), text)
    assert.equal(await readBySignIn(other), false)
  }
})

test('the app leaving ends what is running, and says nothing more', async () => {
  plan({ login: { err: [CODE, ''], hang: true } })
  const a = account()
  await a.signIn(ORG)
  await until('the code', () => { const s = last(); return s?.state === 'entering' && s.code !== undefined })
  const n = states.length
  a.stop()
  await until('the process to end', () => !alive(ran()[0]!.pid))
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(states.length, n)
})

test('the channels: the ones the preload calls, over one account', async () => {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const sent: [string, HandsAccountState][] = []
  plan({ login: { err: CODE + SIGNED }, agents: { out: LIST }, logout: {} })
  accounts.push(registerHandsAccount({ handle: (c: string, h: never) => { handlers.set(c, h) } }, home, (c, s) => sent.push([c, s]), () => {}))
  const preload = readFileSync(new URL('../../app/preload/preload.ts', import.meta.url), 'utf8')
  assert.deepEqual([...preload.matchAll(/invoke\('(hands-account:[a-z-]+)'/g)].map((m) => m[1]).sort(), [...handlers.keys()].sort())
  assert.ok(preload.includes("'tether:hands-account'"))
  const call = (c: string, ...a: unknown[]): unknown => handlers.get(`hands-account:${c}`)!({}, ...a)
  assert.deepEqual(await call('get'), { state: 'out' })
  assert.equal(((await call('sign-in', { x: 1 })) as { ok: boolean }).ok, false)
  assert.deepEqual(await call('sign-in', ORG), { ok: true })
  await until('the agents', () => { const s = sent.at(-1)?.[1]; return s?.state === 'in' && s.agents !== undefined })
  assert.ok(sent.every(([c]) => c === 'tether:hands-account'))
  assert.deepEqual(await call('agents'), { ok: true, address: ORG, agents: AGENTS })
  assert.deepEqual(await call('sign-out'), { ok: true })
  assert.equal(await call('by-sign-in'), false)
})
