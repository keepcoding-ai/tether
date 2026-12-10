// The Codex pane that never existed (for-agents.codex*.test.ts: "o processo de <slot> não chegou a existir (o console
// não conectou)", and nothing in tether-ptyd.log). Codex takes the tether's skills as ONE `-c developer_instructions=…`
// argument, and the whole library (~45 KB) put its command line past the 32767 characters CreateProcessW accepts: ConPTY
// refuses it after the conout worker connected, node-pty only fires its error, and the host saw a pane with no pid.
//   1. the Codex plan with the real skill library fits the Windows command line (and carries only the skills for codex);
//   2. a host that receives a plan past the limit says so in the refusal and logs the request and the refusal.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { codexSkills, notifyOverride } from '../../src/agents/codex.ts'
import { encode, LineParser } from '../../src/daemon/ndjson.ts'
import { loadSkills } from '../../src/exec/ops-agents.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { libraryDir } from '../../extensions/skills/daemon.ts'
import { identifyHost } from './host-auth.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

/** CreateProcessW's lpCommandLine ceiling, in characters, terminating NUL included. */
const WINDOWS_CMDLINE_MAX = 32_767
/** node-pty's own quoting (what reaches ConPTY): the length that matters is this one, not the sum of the args. */
const { argsToCommandLine } = createRequire(import.meta.url)('node-pty/lib/windowsPtyAgent.js') as { argsToCommandLine(file: string, args: string[] | string): string }

describe('codex: the command line fits Windows', () => {
  test('the Codex plan with the whole skill library stays under 32767 characters, with only the skills for codex', async () => {
    const skills = loadSkills(libraryDir())
    assert.ok(skills.length >= 5, `the library has its skills (${skills.length})`)
    const base = {
      command: 'C:\\Users\\someone\\.local\\node\\node.exe',
      args: ['C:\\Users\\someone\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js', '-c', notifyOverride(), '--model', 'gpt-5.6-luna', '-a', 'on-request', '-s', 'read-only'],
      cwd: 'C:\\work',
      env: {},
    }
    const dir = tempHome()
    try {
      const plan = await codexSkills.inject(base, { skills, home: dir, version: 'v', exec: createExecutor({ mode: 'inline' }) })
      const line = argsToCommandLine(plan.command, plan.args)
      console.log(`codex command line: ${line.length} characters (limit ${WINDOWS_CMDLINE_MAX}); largest arg ${Math.max(...plan.args.map((a) => a.length))}`)
      // The MCP overrides and the ronda come after the skills: they need room too.
      assert.ok(line.length < WINDOWS_CMDLINE_MAX / 2, `codex command line has ${line.length} characters; Windows refuses above ${WINDOWS_CMDLINE_MAX}`)
      const text = plan.args.join(' ')
      for (const s of skills) {
        const meant = !s.agents || s.agents.includes('codex')
        assert.equal(text.includes(`- ${s.name}: `), meant, `skill ${s.name} ${meant ? 'offered' : 'kept out'} for codex`)
      }
    } finally {
      await removeHome(dir)
    }
  })
})

describe('ptyd host: a plan past the Windows command line limit', { skip: process.platform !== 'win32' }, () => {
  const home = tempHome()
  const pipe = uniquePipe(home)
  const logs: string[] = []
  let host: ProcHost

  before(async () => {
    host = new ProcHost({ home, pipe, persist: false, log: (m) => logs.push(m) })
    await host.listen()
  })
  after(async () => {
    await host?.close()
    await removeHome(home)
  })

  test('the refusal names the limit, and the host logs the request and the refusal', async () => {
    const socket = connect(pipe)
    await new Promise<void>((resolve, reject) => { socket.once('connect', () => resolve()); socket.once('error', reject) })
    socket.setEncoding('utf8')
    const msgs: Record<string, unknown>[] = []
    const parser = new LineParser()
    socket.on('data', (chunk: string) => { for (const l of parser.push(chunk)) if (l.value) msgs.push(l.value as Record<string, unknown>) })
    let nextId = 1
    const request = async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const id = nextId++
      socket.write(encode({ ...body, id }))
      await waitUntil(() => msgs.some((m) => m.id === id), 15_000, `reply to ${String(body.t)}`)
      return msgs.find((m) => m.id === id)!
    }
    try {
      await identifyHost((b) => request(b) as never, pipe, home)
      const long = 'x'.repeat(40_000)
      const r = await request({ t: 'spawn', name: 'long-1', run: 1, plan: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)', long], cwd: home, env: process.env }, cols: 100, rows: 30, home })
      console.log(`reply: ${JSON.stringify(r).slice(0, 400)}`)
      console.log(`host log:\n${logs.join('\n')}`)
      assert.equal(r.t, 'error')
      assert.equal(r.code, 'spawn-failed')
      assert.match(String(r.message), /32767/, 'the refusal names the Windows command line limit')
      assert.ok(logs.some((l) => /spawn long-1 run 1 requested/.test(l)), 'the request is logged')
      assert.ok(logs.some((l) => /spawn long-1 run 1 refused \(spawn-failed\).*32767/.test(l)), 'the refusal is logged with its cause')
    } finally {
      socket.destroy()
    }
  })
})
