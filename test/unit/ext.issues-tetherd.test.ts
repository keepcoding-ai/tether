// The issues extension through a REAL tetherd of its own: a separate daemon process on a test home and a test pipe, with the
// extension turned on only in that home's settings.json. The agents are a fake `claude` (a node script that opens the door's MCP
// stream with the slot's bearer and logs every channel notification it gets, so a notice is seen where it really lands), their
// acts are the real CLI (`tether issues <verb>`, run with the slot's own TETHER_SLOT_ID and TETHER_SLOT_KEY, as an agent's shell
// would), and the person is a client `app` on the real pipe asking by `ext-request`; the intermediate state checks read through
// that open pipe (one CLI `read all` and one CLI `list` keep the agents' own reading proved). No AI engine, no credentials. Then the daemon is stopped and started again on the same
// home, and once more with index.json moved aside (the index is rebuilt from the folders).
// The waits are on conditions; "told once" is checked by counting what reached the pane at each step and, at the end, the whole
// list of notices (a repeat would show up as an extra one).
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { defaultTetherHome } from '../../src/core/paths.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { claim, killOwned, killTestPtyd } from '../kill.ts'
import { pidAlive, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.basics.ts'

const MAIN = resolve(import.meta.dirname, '../../src/daemon/main.ts')
const BIN = resolve(import.meta.dirname, '../../bin/tether.mjs')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// The fake engine: one script for every pane. It says who it is (the slot's id and key, written once per launch), then does what
// Claude Code does with the door's MCP file: initializes with the bearer from its env and keeps the stream open, and logs every
// `notifications/claude/channel` it gets (that is how the daemon delivers a notice to an agent) as a NOTICE line.
const FAKE_ENGINE = String.raw`
const fs = require('node:fs')
const path = require('node:path')
const e = process.env
const dir = e.FAKE_PANES_DIR
const envFile = path.join(dir, e.TETHER_SLOT_ID + '.env.json')
const inFile = path.join(dir, e.TETHER_SLOT_ID + '.in')
fs.writeFileSync(envFile + '.tmp', JSON.stringify({ pid: process.pid, id: e.TETHER_SLOT_ID, key: e.TETHER_SLOT_KEY }))
// Windows refuses to rename over a file the test has open for reading (it polls this one after a restart), so try again for a while.
for (const until = Date.now() + 5000; ; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)) {
  try { fs.renameSync(envFile + '.tmp', envFile); break } catch (err) { if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code) || Date.now() >= until) throw err }
}
fs.appendFileSync(inFile, '<<launch ' + process.pid + '>>\n')
setInterval(() => {}, 60000)
const argv = process.argv.slice(2)
let server
for (let i = 0; i < argv.length; i++) {
  if (argv[i] !== '--mcp-config' || !argv[i + 1]) continue
  try { server = server || JSON.parse(fs.readFileSync(argv[i + 1], 'utf8')).mcpServers.tether } catch {}
}
if (!server) { fs.appendFileSync(inFile, '<<no door mcp file>>\n'); return }
const auth = server.headers.Authorization.replace('\${TETHER_MCP_KEY}', e.TETHER_MCP_KEY || '')
const post = async (msg, session) => {
  const r = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: auth, ...(session ? { 'mcp-session-id': session } : {}) }, body: JSON.stringify(msg) })
  await r.text()
  return r.headers.get('mcp-session-id')
}
;(async () => {
  const session = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: { experimental: { 'claude/channel': {} } }, clientInfo: { name: 'fake', version: '1' } } })
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, session)
  const get = await fetch(server.url, { headers: { accept: 'text/event-stream', authorization: auth, 'mcp-session-id': session } })
  const reader = get.body.getReader()
  let buf = ''
  fs.appendFileSync(inFile, '<<stream open>>\n')
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += new TextDecoder().decode(value)
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1)
      if (!line.startsWith('data: ')) continue
      let m; try { m = JSON.parse(line.slice(6)) } catch { continue }
      if (m.method === 'notifications/claude/channel') fs.appendFileSync(inFile, 'NOTICE ' + JSON.stringify(m.params) + '\n')
    }
  }
})().catch((err) => fs.appendFileSync(inFile, '<<mcp failed ' + err.message + '>>\n'))
`

interface Pane { name: string; slotId: string; envFile: string; inFile: string; key: string; pid: number }
interface Reply { code: number; data: any }
type Json = Record<string, any>

describe('issues extension in a real tetherd', { timeout: 420_000 }, () => {
  let home: string
  let pipe: string
  let env: NodeJS.ProcessEnv
  let app: DaemonClient
  let daemonPid = 0
  const panes: Record<string, Pane> = {}
  // What each agent's pane received, notice by notice, as the test saw it at each step.
  const seen: Record<string, string[][]> = { alfa: [], beta: [] }
  const ids: Json = {}

  before(() => {
    home = tempHome()
    pipe = uniquePipe(home)
    // Only this home turns the extension on: it is not a product default.
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
    env = { ...process.env, TETHER_HOME: home, TETHER_PIPE: pipe }
    for (const k of Object.keys(env)) if (k.startsWith('TETHER_') && k !== 'TETHER_HOME' && k !== 'TETHER_PIPE') delete env[k]
    delete env.NODE_TEST_CONTEXT
    // The fake engine: a `claude` found first on the daemon's PATH runs the pane script instead of the real one, and the
    // engine's own config folder is inside the test home.
    const bin = join(home, 'fakebin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'fake-engine.cjs'), FAKE_ENGINE)
    writeFileSync(join(bin, 'claude.cmd'), `@"${process.execPath}" "${join(bin, 'fake-engine.cjs')}" %*

`)
    mkdirSync(join(home, 'panes'))
    env.FAKE_PANES_DIR = join(home, 'panes')
    const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
    env[pathKey] = `${bin}${delimiter}${env[pathKey] ?? ''}`
    env.CLAUDE_CONFIG_DIR = join(home, 'claude-config')
  })

  after(async () => {
    app?.close()
    if (daemonPid && pidAlive(daemonPid)) await killOwned(await claim(daemonPid, { cmdIncludes: MAIN, what: 'tetherd' }), { tree: true })
    await killTestPtyd(home) // found by this test's home in its command line
    await removeHome(home)
  })

  // ---- helpers ----------------------------------------------------------------------------------

  async function connect(): Promise<void> {
    // A loaded machine takes longer than the client's default 15 s to boot a tetherd; same wait as the other real-daemon tests.
    app = await DaemonClient.connect({ home, pipe, client: 'app', env, startTimeoutMs: 45_000 })
    daemonPid = app.hello.pid
  }

  async function stopDaemon(): Promise<void> {
    await app.request({ t: 'shutdown' })
    app.close()
    // The daemon waits 15 s before killing a pane that never reported its start (the fake engine never does), then kills the
    // trees and releases the browser bridge; on a loaded machine that took 46 s.
    await waitUntil(() => !pidAlive(daemonPid), 90_000, `daemon ${daemonPid} to exit`)
    daemonPid = 0
  }

  const readEnvFile = (p: Pane): { pid: number; id: string; key: string } | undefined => {
    try { return JSON.parse(readFileSync(p.envFile, 'utf8')) } catch { return undefined }
  }

  /** Waits for the pane's process (this launch) to say who it is. */
  async function identify(p: Pane, notPid = 0): Promise<void> {
    await waitUntil(() => { const e = readEnvFile(p); return e !== undefined && e.pid !== notPid && !!e.id && !!e.key }, 60_000, `pane ${p.name} to say its slot id and key`)
    const e = readEnvFile(p)!
    assert.equal(e.id, p.slotId, `pane ${p.name}: TETHER_SLOT_ID`)
    p.key = e.key
    p.pid = e.pid
  }

  async function newPane(name: string): Promise<Pane> {
    const r = await app.request({ t: 'create', kind: 'claude', cwd: home, name, start: true })
    const slotId = r.slot!.slotId
    const p: Pane = { name, slotId, envFile: join(home, 'panes', `${slotId}.env.json`), inFile: join(home, 'panes', `${slotId}.in`), key: '', pid: 0 }
    await identify(p)
    await waitUntil(() => existsSync(p.inFile) && readFileSync(p.inFile, 'utf8').includes('<<stream open>>'), 60_000, `pane ${name}'s MCP stream to open (${existsSync(p.inFile) ? readFileSync(p.inFile, 'utf8').slice(-300) : 'no log'})`)
    panes[name] = p
    return p
  }

  /** `tether issues <verb> --json '<args>' --json` as the pane's agent would run it. */
  function cli(who: string, verb: string, args: Json, ns = 'issues'): Promise<Reply> {
    const p = panes[who]!
    const e = { ...env, TETHER_SLOT_ID: p.slotId, TETHER_SLOT_KEY: p.key }
    return new Promise((res, rej) => {
      execFile(process.execPath, [BIN, ns, verb, '--json', JSON.stringify(args), '--json'], { env: e, encoding: 'utf8', timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 99) : 0
        const text = (code === 0 ? stdout : stderr).trim()
        try { res({ code, data: JSON.parse(text) }) } catch { rej(new Error(`tether ${ns} ${verb} (${who}): exit ${code}, not JSON: ${text.slice(0, 600)} ${err?.message ?? ''}`)) }
      })
    })
  }

  /** A verb that must work. */
  async function agent(who: string, verb: string, args: Json): Promise<Json> {
    const r = await cli(who, verb, args)
    assert.equal(r.code, 0, `${who}: issues ${verb} should work; it answered ${JSON.stringify(r.data).slice(0, 500)}`)
    assert.equal(r.data.error, undefined, `${who}: issues ${verb} answered an error ${JSON.stringify(r.data).slice(0, 500)}`)
    return r.data
  }

  /** The person's request on the real pipe (client `app`). */
  async function person(name: string, args: Json, client: DaemonClient = app): Promise<Json> {
    return (await client.request({ t: 'ext-request', ext: 'issues', name, args })).result as Json
  }

  /** After a restart: the relaunched engine has opened its stream again (the log says so once more). */
  async function waitStream(p: Pane): Promise<void> {
    const launches = (): string => readFileSync(p.inFile, 'utf8').split(`<<launch ${p.pid}>>`)[1] ?? ''
    await waitUntil(() => launches().includes('<<stream open>>'), 60_000, `pane ${p.name} (launch ${p.pid}) to open its MCP stream again`)
  }

  /** The document as the person's request reads it (the open pipe: no process start). */
  const doc = (_who: string, issue: number | string): Promise<Json> => person('read', { issue })
  const docs = (...issues: number[]): Promise<Json[]> => Promise.all(issues.map((n) => doc('alfa', n)))
  /** The same document through the real CLI, as an agent reads it. */
  const docCli = (who: string, issue: number | string): Promise<Json> => agent(who, 'read', { issue, all: true })
  const listOf = (args: Json): Promise<Json> => person('list', args)
  /** The agent passes every check of a deliverable still to be passed, one `pass` each, through the real door. */
  async function passAll(who: string, issue: number, item: string): Promise<void> {
    const left = (await doc(who, issue)).deliverables.find((d: Json) => d.id === item).passlist.filter((c: Json) => !c.passed)
    assert.ok(left.length > 0, `${item} has checks to pass`)
    for (const c of left) assert.equal((await agent(who, 'pass', { issue, check: c.id })).acted, true, `pass ${c.id}`)
  }
  /** After a restart both panes are relaunched at once. */
  async function relaunchPanes(): Promise<void> {
    await Promise.all(['alfa', 'beta'].map(async (n) => {
      const before = panes[n]!.pid
      await app.request({ t: 'start', slotId: panes[n]!.slotId })
      await identify(panes[n]!, before)
      await waitStream(panes[n]!)
    }))
  }
  const planOf = (d: Json, text: string): Json => {
    const it = d.plan.find((p: Json) => p.text === text)
    assert.ok(it, `plan item "${text}" should exist; the plan has ${JSON.stringify(d.plan.map((p: Json) => p.text))}`)
    return it
  }

  /** Every notice that reached the agent so far, through the door's MCP channel. */
  function notices(name: string): string[] {
    const raw = existsSync(panes[name]!.inFile) ? readFileSync(panes[name]!.inFile, 'utf8') : ''
    return raw.split('\n').filter((l) => l.startsWith('NOTICE ')).map((l) => { const m = JSON.parse(l.slice(7)) as { content: string; meta?: unknown }; return `${m.content} ${JSON.stringify(m.meta ?? {})}` })
  }

  /** Waits for the pane's n-th notice, checks it is the only new one, and returns it. */
  async function nextNotice(name: string, expectedCount: number, mentions: RegExp[]): Promise<string> {
    try {
      await waitUntil(() => notices(name).length >= expectedCount, 60_000, `${name} to get notice number ${expectedCount} (it has ${notices(name).length}: ${JSON.stringify(notices(name))})`)
    } catch (e) {
      const log = existsSync(join(home, 'tetherd.log')) ? readFileSync(join(home, 'tetherd.log'), 'utf8').split('\n').filter((l) => /issues|door|entrega/i.test(l)).slice(-15).join('\n') : '(no log)'
      throw new Error(`${(e as Error).message}\n--- tetherd.log (issues/door) ---\n${log}`)
    }
    const all = notices(name)
    assert.equal(all.length, expectedCount, `${name} should have exactly ${expectedCount} notice(s) by now; it has ${all.length}: ${JSON.stringify(all)}`)
    const last = all[all.length - 1]!
    for (const re of mentions) assert.match(last, re, `${name}'s notice ${expectedCount} should match ${re}; it is: ${last}`)
    seen[name]!.push(all)
    return last
  }

  // ---- the flow ---------------------------------------------------------------------------------

  test('the daemon is this test\'s own: its home, its pipe, its pid file', async () => {
    const defaultHome = defaultTetherHome({ ...env, TETHER_HOME: '', TETHER_USER_DIR: '' })
    assert.notEqual(home.toLowerCase(), defaultHome.toLowerCase(), 'the test home must not be the default home')
    assert.ok(home.toLowerCase().startsWith(tmpdir().toLowerCase()), `the test home ${home} should be under the temp folder ${tmpdir()}`)
    assert.match(pipe, /tether-test-|d-[0-9a-f]{8}\.sock/, 'the pipe should be a unique test pipe')
    await connect()
    const c = await claim(daemonPid, { cmdIncludes: MAIN, what: 'tetherd' })
    assert.ok(c.cmd?.toLowerCase().includes(MAIN.toLowerCase()), 'the claimed process is this checkout\'s tetherd')
    await waitUntil(() => existsSync(join(home, 'tetherd.pid')), 10_000, 'pid file in the test home')
    assert.equal(Number(readFileSync(join(home, 'tetherd.pid'), 'utf8').trim()), daemonPid, 'the pid file of the test home names the daemon this test talks to')
    // The extension is on in this home: its verbs are listed through the real door.
    await newPane('alfa')
    await newPane('beta')
    const out = await new Promise<string>((res, rej) => execFile(process.execPath, [BIN, 'issues'], { env: { ...env, TETHER_SLOT_ID: panes.alfa!.slotId, TETHER_SLOT_KEY: panes.alfa!.key }, encoding: 'utf8', timeout: 60_000, windowsHide: true }, (e, so, se) => (e ? rej(new Error(`${e.message} ${se}`)) : res(so))))
    assert.match(out, /issues create/, `the issues verbs should be listed by the door; it printed: ${out.slice(0, 400)}`)
  })

  test('1. A opens an issue with a plan and a deliverable, adds plan lines, moves one to doing; the stage follows', async () => {
    const created = await agent('alfa', 'create', { title: 'Primeira issue', description: 'Corpo da primeira.', plan: 'Marco um\n  Passo a\n  Passo b', deliverables: [{ text: 'Relatório', passlist: ['abra o relatório'] }] })
    assert.equal(created.number, 1, 'the first issue is number 1')
    assert.equal(created.stage, 'planning', 'a new issue with only planned items is in planning')
    ids.i1 = created.issue
    let d = await doc('alfa', 1)
    assert.equal(d.summary.owner, panes.alfa!.slotId, 'the owner is the agent that opened it')
    assert.equal(d.summary.to, 'user', 'it is for the person by default')
    ids.d1 = d.deliverables[0].id
    const { summary, questions, plan, yours, deliverables, rev } = await docCli('alfa', 1)
    assert.deepEqual({ summary, questions, plan, yours, deliverables, rev }, { summary: d.summary, questions: d.questions, plan: d.plan, yours: d.yours, deliverables: d.deliverables, rev: d.rev }, "the agent's read all and the person's read give the same document")
    await agent('alfa', 'plan', { issue: 1, outline: 'Passo c\nPasso d' })
    d = await doc('alfa', 1)
    assert.deepEqual(d.plan.map((p: Json) => p.text), ['Marco um', 'Passo a', 'Passo b', 'Passo c', 'Passo d'], 'the plan lines in order')
    await agent('alfa', 'item', { issue: 1, ids: [planOf(d, 'Passo a').id], state: 'doing' })
    d = await doc('alfa', 1)
    assert.equal(planOf(d, 'Passo a').state, 'doing')
    assert.equal(d.summary.stage, 'doing', 'a live leaf in doing makes the stage doing')
    const list = await agent('alfa', 'list', {})
    assert.equal(list.issues.find((r: Json) => r.number === 1)?.stage, 'doing', 'list shows the same stage')
    assert.equal((await listOf({})).issues.find((r: Json) => r.number === 1)?.stage, 'doing', "the person's list shows the same stage")
    assert.equal(notices('alfa').length + notices('beta').length, 0, 'nobody is told of what they did themselves')
  })

  test('2. A asks; the person resolves by request; A gets exactly one notice', async () => {
    const asked = await agent('alfa', 'ask', { issue: 1, question: 'Qual formato?', options: ['pdf', 'html'] })
    const q = asked.items[0]
    assert.match(q, /^q\d+$/, 'the question has a q id')
    let d = await doc('alfa', 1)
    assert.equal(d.summary.withYou, 1, 'one thing waits for the person')
    const r = await person('resolve', { issue: 1, item: q, answer: 'html' })
    assert.equal(r.acted, true, `the person's resolve acted: ${JSON.stringify(r)}`)
    const n = await nextNotice('alfa', 1, [/#1 /, new RegExp(q), /html/, /issues_read/])
    assert.doesNotMatch(n, /Qual formato\?.*Qual formato\?/s, 'one line, said once')
    d = await doc('alfa', 1)
    assert.equal(d.questions[0].state, 'resolved')
    assert.equal(d.questions[0].answer, 'html')
    assert.equal(d.summary.withYou, 0)
  })

  test('3. A delivers; the person returns it with a note; A reworks, delivers again; the person approves; A closes', async () => {
    const d1 = ids.d1 as string
    await passAll('alfa', 1, d1)
    let r = await agent('alfa', 'deliver', { issue: 1, item: d1 })
    assert.equal(r.acted, true)
    let d = await doc('alfa', 1)
    assert.equal(d.deliverables[0].state, 'delivered')
    assert.equal(d.summary.withYou, 1, 'a delivered deliverable for the person waits for her')
    assert.equal(notices('alfa').length, 1, 'A is not told of its own delivery')

    await person('return', { issue: 1, item: d1, note: 'faltou o gráfico' })
    await nextNotice('alfa', 2, [/#1 /, new RegExp(d1), /faltou o gráfico/])
    d = await doc('alfa', 1)
    assert.equal(d.deliverables[0].state, 'returned')
    const redo = planOf(d, 'Refazer: Relatório')
    assert.equal(redo.state, 'doing', 'the rework item is in doing')
    assert.equal(redo.redo, d1, 'it points at the deliverable it redoes')
    assert.equal(d.summary.stage, 'doing')

    // The return took the marks off: every check is passed again.
    await passAll('alfa', 1, d1)
    r = await agent('alfa', 'deliver', { issue: 1, item: d1 })
    assert.equal(r.acted, true)
    d = await doc('alfa', 1)
    assert.equal(d.deliverables[0].state, 'delivered')
    assert.equal(d.deliverables[0].round, 2, 'the second delivery is round 2')
    assert.equal(planOf(d, 'Refazer: Relatório').state, 'done', 'delivering again finishes the rework item')

    await person('approve', { issue: 1, items: [d1] })
    await nextNotice('alfa', 3, [/#1 /, new RegExp(d1), /issues_read/])
    d = await doc('alfa', 1)
    assert.equal(d.deliverables[0].state, 'approved')

    const closed = await agent('alfa', 'close', { issue: 1, note: 'entregue' })
    assert.equal(closed.stage, 'closed')
    assert.equal(notices('alfa').length, 3, 'A is not told of its own close')
  })

  test('4. an issue for agent B: B is told once and approves; it closes with no act of the person; A cannot approve its own', async () => {
    const created = await agent('alfa', 'create', { title: 'Segunda issue', to: panes.beta!.slotId, deliverables: [{ text: 'Pacote', passlist: ['rode o pacote'] }] })
    assert.equal(created.number, 2)
    ids.i2 = created.issue
    let d = await doc('alfa', 2)
    assert.equal(d.summary.to, panes.beta!.slotId, 'the issue is for B')
    const d2 = d.deliverables[0].id as string
    ids.d2 = d2

    await passAll('alfa', 2, d2)
    await agent('alfa', 'deliver', { issue: 2, item: d2 })
    d = await doc('alfa', 2)
    assert.equal(d.summary.withYou, 0, 'a delivery for an agent does not wait for the person')
    await nextNotice('beta', 1, [/#2 /, new RegExp(d2), /issues_read/])
    assert.equal(notices('alfa').length, 3, 'A is not told of its own delivery')

    const own = await cli('alfa', 'approve', { issue: 2, items: [d2] })
    assert.equal(own.code, 1, `A approving its own without "said" must fail; got ${JSON.stringify(own.data)}`)
    assert.equal(own.data.error, 'not-to', `the error code of A approving its own: ${JSON.stringify(own.data)}`)
    d = await doc('alfa', 2)
    assert.equal(d.deliverables[0].state, 'delivered', 'the refused approval changed nothing')

    await agent('beta', 'approve', { issue: 2, items: [d2] })
    d = await doc('beta', 2)
    assert.equal(d.deliverables[0].state, 'approved', 'B, who the issue is for, approved')
    assert.equal(d.deliverables[0].decidedBy, panes.beta!.slotId)
    await nextNotice('alfa', 4, [/#2 /, new RegExp(d2), /issues_read/])
    assert.equal(notices('beta').length, 1, 'B is not told of its own approval')

    await agent('alfa', 'close', { issue: 2 })
    d = await doc('alfa', 2)
    assert.equal(d.summary.stage, 'closed', 'closed without any act of the person')
    assert.equal(d.summary.closedAt !== undefined, true)
  })

  test('5. a client that is not app/remote asking by request gets not-moderator', async () => {
    for (const kind of ['cli', 'test'] as const) {
      const c = await DaemonClient.connect({ home, pipe, client: kind, spawn: false })
      try {
        await assert.rejects(person('create', { title: 'não pode' }, c), (e: Error & { code?: string }) => {
          assert.equal(e.code, 'not-moderator', `a client ${kind} asking by request should get not-moderator; got ${e.code}: ${e.message}`)
          return true
        })
      } finally { c.close() }
    }
    const list = await listOf({ closed: true })
    assert.equal(list.total, 2, 'the refused requests created nothing')
  })

  let before1: Json
  let beforeList: Json

  test('6. stop and start on the same home: the same state, numbering goes on, no notice repeats', async () => {
    // A third issue left open, with a question waiting.
    const created = await agent('alfa', 'create', { title: 'Terceira issue', plan: 'Só um passo' })
    assert.equal(created.number, 3)
    const asked = await agent('alfa', 'ask', { issue: 3, question: 'Posso seguir?' })
    ids.q3 = asked.items[0]
    const b = await docs(1, 2, 3)
    before1 = { 1: b[0], 2: b[1], 3: b[2] }
    beforeList = await listOf({ closed: true })
    const countsBefore = { alfa: notices('alfa').length, beta: notices('beta').length }
    assert.deepEqual(countsBefore, { alfa: 4, beta: 1 }, 'the notices so far')

    const oldPid = daemonPid
    await stopDaemon()
    assert.ok(existsSync(join(home, 'issues', 'index.json')), 'the index was written at stop')
    await connect()
    assert.notEqual(daemonPid, oldPid, 'a new daemon process')
    await relaunchPanes()
    const a = await docs(1, 2, 3)
    const after1 = { 1: a[0], 2: a[1], 3: a[2] }
    assert.deepEqual(after1, before1, 'read all gives the same documents after the restart')
    assert.deepEqual(await listOf({ closed: true }), beforeList, 'list gives the same rows after the restart')

    const fourth = await agent('alfa', 'create', { title: 'Quarta issue' })
    assert.equal(fourth.number, 4, 'numbering goes on after the restart')

    // What the restart could have repeated would be in the panes by now; the next real notice comes after it in the queue.
    await person('resolve', { issue: 3, item: ids.q3, answer: 'siga' })
    await nextNotice('alfa', 5, [/#3 /, new RegExp(ids.q3), /siga/])
    assert.equal(notices('beta').length, 1, 'B got nothing again')
    assert.equal(seen.alfa![seen.alfa!.length - 1]!.length, 5)
    // Every notice of A said once, none twice.
    const heads = notices('alfa').map((n) => n.split('\n')[0]!)
    assert.equal(new Set(heads).size, heads.length, `no notice repeated; A's notice headers: ${JSON.stringify(heads)}`)
  })

  test('7. index.json and closed.json moved aside: they are rebuilt from the folders and list is the same', async () => {
    const st = await docs(1, 2, 3, 4)
    const state = { 1: st[0], 2: st[1], 3: st[2], 4: st[3] }
    const list = await listOf({ closed: true })
    assert.equal(list.total, 4)
    await stopDaemon()
    const index = join(home, 'issues', 'index.json')
    assert.ok(existsSync(index), 'index.json exists before it is moved')
    renameSync(index, join(home, 'issues', 'index.moved.json'))
    const closedFile = join(home, 'issues', 'closed.json')
    assert.ok(existsSync(closedFile), 'closed.json exists before it is moved: issues 1 and 2 are closed')
    renameSync(closedFile, join(home, 'issues', 'closed.moved.json'))
    await connect()
    await relaunchPanes()
    assert.deepEqual(await listOf({ closed: true }), list, 'list is the same with the index rebuilt')
    const rebuilt = await docs(1, 2, 3, 4)
    for (const n of [1, 2, 3, 4]) assert.deepEqual(rebuilt[n - 1], (state as Json)[n], `issue ${n}: read all is the same with the index rebuilt`)
    const fifth = await agent('alfa', 'create', { title: 'Quinta issue' })
    assert.equal(fifth.number, 5, 'nextNumber was rebuilt from the folders (max + 1)')
    assert.equal(notices('alfa').length, 5, 'no notice came back with the rebuild')
    assert.equal(notices('beta').length, 1)
    await stopDaemon()
    assert.ok(existsSync(index), 'the rebuilt index was written at stop')
    const written = JSON.parse(readFileSync(index, 'utf8')) as { nextNumber: number; issues: unknown[] }
    assert.equal(written.nextNumber, 6)
    assert.equal(written.issues.length, 3, 'index.json keeps the three open issues')
    const closedWritten = JSON.parse(readFileSync(closedFile, 'utf8')) as { issues: Array<{ number: number }> }
    assert.deepEqual(closedWritten.issues.map((e) => e.number).sort(), [1, 2], 'closed.json keeps the two closed ones')
  })

  test('8. an issue in a channel: the owner joins by its own join, the channel keeps its owner; it moves to a desk channel and unties, one line each time', async () => {
    await connect()
    await relaunchPanes()
    /** Waits for a condition that is itself asked of the daemon (a refusal while it is not so yet is a no). */
    const until = async (ok: () => Promise<boolean>, ms: number, what: string): Promise<void> => {
      const end = Date.now() + ms
      for (;;) {
        if (await ok().catch(() => false)) return
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
        await sleep(250)
      }
    }
    /** A verb of the channels, as the pane's agent would run it. */
    const chan = async (who: string, verb: string, args: Json): Promise<Json> => {
      const r = await cli(who, verb, args, 'channels')
      assert.equal(r.code, 0, `${who}: channels ${verb} should work; it answered ${JSON.stringify(r.data).slice(0, 400)}`)
      return r.data
    }
    const bodies = async (canal: string): Promise<string[]> => ((await chan('beta', 'read', { canal })).lines as Json[]).map((l) => l.body as string)
    const members = async (canal: string): Promise<Json> => chan('beta', 'members', { canal })

    // A common channel B owns; A opens an issue in it by its room name.
    const made = await chan('beta', 'create', { name: 'obra' })
    const common = made.channel.id as string
    const created = await agent('alfa', 'create', { title: 'Com canal', channel: 'obra' })
    assert.equal(created.number, 6)
    assert.equal((await doc('alfa', 6)).summary.channel, common, 'the issue keeps only the id of the channel')
    let m = await members('obra')
    assert.ok((m.members as Json[]).some((x) => x.id === panes.alfa!.slotId), 'the owner of the issue joined the channel')
    assert.equal(m.owner.id, panes.beta!.slotId, "the channel's owner did not change")
    await until(async () => (await bodies('obra')).some((b) => /^#6 ligada a este canal por /.test(b)), 30_000, 'the tether line of the link in the common channel')
    assert.deepEqual((await listOf({ channel: 'obra' })).issues.map((r: Json) => r.number), [6], 'list filters by the room')
    assert.match((await agent('alfa', 'read', { issue: 6 })).summary.title, /Com canal/)
    const read = await cli('alfa', 'read', { issue: 6 })
    assert.match(JSON.stringify(read.data), /Com canal/)

    // A desk channel: the desk gets B as its owner, and the issue moves there (the person acts, so the owner A is told).
    await app.request({ t: 'desk-map', map: { desks: [{ id: 'd1', name: 'Mesa Obra', kind: 'queue', panes: [{ id: panes.beta!.slotId, type: 'terminal' }] }], drawer: [] } })
    await app.request({ t: 'object-set', ext: 'for-agents', kind: 'desk', objectId: 'd1', key: 'owner', value: { owner: panes.beta!.slotId, since: new Date().toISOString(), givenBy: 'user' } })
    const deskId = 'desk_d1'
    await until(async () => { try { return (await members(deskId)).members.length > 0 } catch { return false } }, 30_000, 'the desk channel to be born')
    const before = notices('alfa').length
    const moved = await person('channel', { issue: 6, channel: deskId })
    assert.equal(moved.acted, true, JSON.stringify(moved))
    assert.equal(moved.summary.channel, deskId)
    m = await members(deskId)
    assert.ok((m.members as Json[]).some((x) => x.id === panes.alfa!.slotId), 'the owner joined the desk channel by its own join')
    assert.equal(m.owner.id, panes.beta!.slotId, "the desk channel's owner did not change")
    await until(async () => (await bodies(deskId)).some((b) => /^#6 ligada a este canal por /.test(b)), 30_000, 'the tether line in the desk channel')
    await until(async () => (await bodies('obra')).some((b) => b === '#6 saiu deste canal.'), 30_000, 'the line of leaving in the channel left')
    await waitUntil(() => notices('alfa').slice(before).some((n) => /#6 ligada a este canal/.test(n)), 30_000, `the owner is told of the link (notices: ${JSON.stringify(notices('alfa').slice(before))})`)
    assert.equal((await listOf({ channel: 'obra' })).total, 0)

    // Unlink: one line in the channel left, the issue keeps no channel.
    const untied = await person('channel', { issue: 6, channel: '' })
    assert.equal(untied.summary.channel, undefined)
    await until(async () => (await bodies(deskId)).filter((b) => b === '#6 saiu deste canal.').length === 1, 30_000, 'the line of leaving in the desk channel')
    assert.equal((await members('obra')).owner.id, panes.beta!.slotId)
  })
})
