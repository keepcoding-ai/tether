// The fake hands of the proof of "Seus agentes" answers each command so that the real readers understand it, and a conversation
// writes the arguments it got and stays alive.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { failureOf, loginEnd, logoutEnd, parseHandsAgents, readLogin } from '../../src/agents/hands-account.ts'
import { AGENTS, CODE, expired, list, ORG, signIn, signOut, unreachable, type Step } from './fixtures/fake-hands-plan.ts'
import { tempDirs } from './tmp.helpers.ts'

const FAKE = fileURLToPath(new URL('./fixtures/fake-hands.mjs', import.meta.url))
const dirs = tempDirs('tether-fake-hands-')
after(() => dirs.cleanup())

function run(home: string, args: string[], plan: Record<string, Step> = {}): { child: ChildProcess; out: () => string; err: () => string; end: Promise<number | null> } {
  const file = join(home, 'plan.json')
  writeFileSync(file, JSON.stringify(plan))
  let out = ''; let err = ''
  const child = spawn(process.execPath, [FAKE, ...args], { cwd: home, env: { ...process.env, FAKE_HANDS_PLAN: file, HANDS_SESSION_EVENTS: join(home, 'events.jsonl'), HANDS_SLOT_ID: 's1' }, windowsHide: true })
  child.stdout!.on('data', d => { out += String(d) })
  child.stderr!.on('data', d => { err += String(d) })
  return { child, out: () => out, err: () => err, end: once(child, 'close').then(([code]) => code as number | null) }
}
async function until(ok: () => boolean): Promise<void> {
  const end = Date.now() + 15_000
  while (!ok()) { if (Date.now() > end) assert.fail('waited too long'); await new Promise(r => setTimeout(r, 20)) }
}

test('sign-in: the code comes out, and it ends only when told', async () => {
  const home = dirs.make()
  const go = join(home, 'go')
  const r = run(home, ['login', '-H', ORG], { login: signIn(go) })
  await until(() => readLogin(r.err()).step === 'code')
  const read = readLogin(r.err())
  assert.ok(read.step === 'code' && read.login.code === CODE && read.login.browserOpened)
  await new Promise(done => setTimeout(done, 200))
  assert.equal(r.child.exitCode, null, 'still waiting')
  writeFileSync(go, '')
  assert.equal(loginEnd(await r.end, r.err()), undefined)
})

test('the list, the two failures and signing out read as what they are', async () => {
  const agents = async (step: Step) => { const r = run(dirs.make(), ['agents', '-H', ORG, '--json'], { agents: step }); return { code: await r.end, r } }
  assert.deepEqual(parseHandsAgents((await agents(list())).r.out()), AGENTS)
  assert.deepEqual(parseHandsAgents((await agents(list([]))).r.out()), [])
  for (const [step, kind] of [[unreachable, 'unreachable'], [expired, 'expired']] as const) {
    const { code, r } = await agents(step)
    assert.deepEqual([code, failureOf(r.err()).kind], [1, kind])
  }
  const out = run(dirs.make(), ['logout', '-H', ORG], { logout: signOut })
  assert.equal(logoutEnd(await out.end, out.err()), 'out')
})

test('`launch claude` stands for a Claude Code: transcript, the SessionStart hooks of --settings, its arguments, and it stays', async () => {
  const home = dirs.make()
  const got = join(home, 'hook.json')
  const hook = join(home, 'hook.mjs')
  writeFileSync(hook, `import { readFileSync, writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(got)}, readFileSync(0))\n`)
  const settings = join(home, 'settings.json')
  writeFileSync(settings, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `node "${hook.replaceAll('\\', '/')}"` }] }] } }))
  const args = ['-H', ORG, '-a', 'ag-sara', 'launch', 'claude', '--', '--settings', settings, '--session-id', 'abc-1', '--allowedTools=mcp__tether']
  const before = process.env.HANDS_CONFIG_DIR
  process.env.HANDS_CONFIG_DIR = join(home, 'data')
  const r = run(home, args)
  if (before === undefined) delete process.env.HANDS_CONFIG_DIR; else process.env.HANDS_CONFIG_DIR = before
  await until(() => r.out().includes('arg: --allowedTools=mcp__tether'))
  assert.match(r.out(), /HANDS-FAKE CLAUDE/)
  const said = JSON.parse(readFileSync(got, 'utf8')) as { session_id: string; source: string; transcript_path: string }
  assert.deepEqual([said.session_id, said.source], ['abc-1', 'startup'])
  assert.ok(readFileSync(said.transcript_path, 'utf8').length > 0)
  assert.deepEqual((JSON.parse(readFileSync(join(home, 'plan.json.log'), 'utf8')) as { args: string[] }).args, args)
  assert.equal(r.child.exitCode, null)
  r.child.kill()
  await r.end
})

test('a conversation writes its arguments, reports its start and stays', async () => {
  const home = dirs.make()
  const r = run(home, ['-H', ORG, '-a', 'ag-sara'])
  await until(() => r.out().includes('arg: ag-sara'))
  assert.deepEqual(r.out().split('\r\n').filter(l => l.startsWith('arg: ')), ['arg: -H', `arg: ${ORG}`, 'arg: -a', 'arg: ag-sara'])
  assert.equal((JSON.parse(readFileSync(join(home, 'events.jsonl'), 'utf8')) as { kind: string }).kind, 'start')
  await new Promise(done => setTimeout(done, 300))
  assert.equal(r.child.exitCode, null)
  r.child.kill()
  await r.end
})
