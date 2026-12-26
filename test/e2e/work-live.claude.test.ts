// Two reads of `agents work` on what REAL Claude Code (haiku) left running, in one session of a PRIVATE tetherd (work-rig.ts). The person
// types ONE prompt: a silent command in the background, a subagent in the background, and the end of the turn.
//   1. the subagent: `work` shows its title, type, last tool, the hour of it and that the call is running, with the main turn already
//      over; the hour moves with the next call; once it ended it is out of the list, and Claude's own notice says that it ended;
//   2. nothing the subagent was asked, ran, read or answered is in the text or in the data of any read;
//   3. the command prints one line and does nothing for minutes. The clock of the silences, at its real pace, reaches it: three looks,
//      each with the processes that hold its output (`io.holders`), never `unknown`, and too few to call it stopped;
//   4. after them the command is alive, the same process, and the owner was told nothing about its silence.
// The owner is a shell slot, which nothing can be delivered to: what it would be told waits in its inbox file, and is read there.
// The pane is given to the owner after the prompt: typing in a pane that has an owner takes it back to the person, and the clock works
// only for an owner that has the hand.
// Windows only (`io.holders`). It opens no window. About 4 min 30 s, most of it the three beats of the clock (60 s each).
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/work-live.claude.test.ts
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SilenceState } from '../../extensions/for-agents/daemon/work-silence.ts'
import { QUIET_MS } from '../../extensions/for-agents/daemon/work-silence-rules.ts'
import { inboxPath } from '../../src/daemon/door/delivery.ts'
import { clockOf } from '../../src/daemon/pause.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, stillOurs, type Owned } from '../kill.ts'
import { claudeMissing, Rig, sleep, transcriptFile, transcriptLines, type WorkRead } from './work-rig.ts'

const TITLE = 'espera calada'
/** Printed by the command, with its pid; also in its command line, by which the process is claimed. */
const PRINTED = 'berimbau'
/** Past the three looks, with room for a slow machine. The test ends it before; left behind, it ends by itself. */
const COMMAND_MS = 270_000
const COMMAND = `node -e "console.log('${PRINTED}', process.pid); setTimeout(() => {}, ${COMMAND_MS})"`

const AGENT_TITLE = 'pausas em fila'
const AGENT_TYPE = 'general-purpose'
/** Only in what the subagent is asked. */
const ASKED = 'zarabatana'
/** In what the subagent runs, reads back and answers. */
const RAN = 'alcaparra'
// A loop, because Claude Code may refuse a command that is one long `sleep`.
const AGENT_PROMPT = `The word is ${ASKED}. Call Bash 5 times, one at a time, never in the background, each time with exactly: for i in $(seq 1 12); do sleep 1; done; echo ${RAN}   Then reply only: ${RAN}`

const PROMPT = `Use the Bash tool once, with run_in_background true, description exactly "${TITLE}" and command exactly: ${COMMAND}   Then use the Agent tool once, to run in the background, with model haiku, subagent_type ${AGENT_TYPE}, description exactly "${AGENT_TITLE}" and as prompt exactly what is between the brackets: [${AGENT_PROMPT}]   Then end your turn at once, replying only: feito. Never wait for them, read their output nor stop them. When told that one ended, reply only: feito.`

const LOOKS = 3
/** Between two reads while minutes go by. */
const PACE_MS = 1_500

let rig: Rig | undefined
let command: Owned | undefined

/** Ends the command by its identity, which nothing else here does, and then all the rest; the pids still alive. */
async function finish(): Promise<string[]> {
  const [r, c] = [rig, command]
  rig = command = undefined
  if (c) await killOwned(c, { tree: true }).catch((e: unknown) => { console.warn(`# could not end the command ${c.pid}: ${String(e)}`) })
  return await r?.teardown() ?? []
}
after(async () => { await finish() })

const skip = process.platform !== 'win32' ? 'Windows only: `io.holders` answers `unsupported` elsewhere' : claudeMissing() ?? false

test('the owner of a pane reads its background subagent and why its silent command is quiet, and nothing is ended nor told', { skip, timeout: 390_000 }, async () => {
  rig = new Rig()
  const r = rig
  await r.connect()
  const owner = await r.startOwner()
  const pane = await r.createPane('Bash,Agent')
  await r.open(pane)

  // ---- where it is, for the failures ----

  let state: SlotState | undefined
  let last: WorkRead | undefined
  /** The looks of the clock at the processes, by their hour. */
  const looks = new Map<string, SilenceState>()

  /** What waits for the owner, oldest first. */
  const told = (): string[] => {
    let text: string
    try { text = readFileSync(inboxPath(r.home, owner), 'utf8') } catch { return [] } // nothing waits, or it is being replaced
    return text.split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { msg: { body: string } }).msg.body)
  }
  const subagentsDir = (): string | undefined => {
    const file = state && transcriptFile(state)
    return file && join(dirname(file), state!.binding!.sessionId, 'subagents')
  }
  const dump = (): string => {
    const dir = subagentsDir()
    return [
      '', '--- last agents work ---', last ? `${last.text}\n${JSON.stringify(last.data)}` : '(none)',
      '--- pane ---', JSON.stringify(state),
      '--- looks ---', JSON.stringify([...looks.values()]),
      '--- waiting for the owner ---', JSON.stringify(told()),
      '--- files of the subagents ---', dir && existsSync(dir) ? readdirSync(dir).join(', ') : `(no ${dir})`,
      `--- command --- ${JSON.stringify(command)}`,
    ].join('\n')
  }
  const waitFor = async <T>(what: string, fn: () => Promise<T | undefined | false>, timeout: number): Promise<T> => {
    try { return await r.waitFor(what, fn, timeout) } catch (e) { throw new Error(`${(e as Error).message}\n${dump()}`, { cause: e }) }
  }

  /** One `agents work` of the pane, with what has to be true of every one of them. */
  const read = async (): Promise<WorkRead> => {
    state = await r.state(pane)
    const got = last = await r.work({ guia: pane })
    const whole = JSON.stringify(got)
    for (const word of [ASKED, RAN, PRINTED, 'setTimeout', 'seq 1 12']) assert.ok(!whole.includes(word), `work shows ${JSON.stringify(word)}${dump()}`)
    const silence = got.data.work.find((w) => w.title === TITLE)?.silence
    if (silence) {
      assert.notEqual(silence.verdict, 'unknown', `the clock could not see why the command is quiet${dump()}`)
      if (silence.lookedAt) looks.set(silence.lookedAt, silence)
    }
    return got
  }

  // ---- the prompt, and the pane given ----

  await r.type(pane, PROMPT)
  await r.give(pane, owner)

  const started = await waitFor('the command in the background', async () => (await read()).data.work.find((w) => w.title === TITLE && w.output), 90_000)
  assert.equal(started.end, undefined, `the command is running${dump()}`)
  const pid = await waitFor('the pid the command printed', async () => {
    const m = existsSync(started.output!) && new RegExp(`^${PRINTED} (\\d+)`).exec(readFileSync(started.output!, 'utf8'))
    return m ? Number(m[1]) : undefined
  }, 15_000)
  command = await claim(pid, { cmdIncludes: PRINTED, what: 'the silent command' })

  // ---- 1. the subagent, running with the main turn over ----

  /** A read in which the last tool of the subagent, called after the instant `floor`, has no result yet. */
  const inCall = (floor: number) => async () => {
    const got = await read()
    const agent = got.data.agents.find((a) => a.title === AGENT_TITLE)
    // `delegating`: the main turn is over and the subagent goes on, so it is one of the background.
    return agent?.running && agent.toolAt && Date.parse(agent.toolAt) > floor && state?.delegating ? { got, agent } : undefined
  }
  const { got: first, agent } = await waitFor('the subagent in a call, the main turn over', inCall(0), 60_000)
  assert.equal(first.data.agents.length, 1, `one subagent${dump()}`)
  assert.equal(agent.type, AGENT_TYPE, dump())
  assert.equal(agent.tool, 'Bash', dump())
  const toolAt = Date.parse(agent.toolAt!)
  assert.ok(toolAt >= Date.parse(agent.since) - 1_000 && toolAt <= Date.parse(first.data.readAt), `the hour of the tool: ${agent.toolAt}${dump()}`)
  assert.ok(agent.lastSign, `the last sign of the subagent${dump()}`)
  assert.deepEqual(first.data.unread.filter((u) => u.fact.startsWith('agent:')), [], dump())
  assert.ok(first.text.includes(`subagente ${AGENT_TITLE} [${agent.id}], desde ${clockOf(agent.since)}: usa Bash desde ${clockOf(agent.toolAt!)}`), `the line of the subagent${dump()}`)
  console.log(`# subagent: ${JSON.stringify(first.text)}`)

  const { agent: later } = await waitFor('the next call of the subagent', inCall(toolAt), 45_000)
  assert.deepEqual([later.id, later.tool, later.since], [agent.id, 'Bash', agent.since], `the same subagent, in another call${dump()}`)

  const gone = await waitFor('the end of the subagent', async () => {
    await sleep(PACE_MS)
    const got = await read()
    return got.data.agents.length === 0 ? got : undefined
  }, 120_000)
  assert.ok(!gone.text.includes(agent.id), `the text no longer has the subagent${dump()}`)
  assert.equal(gone.data.work.find((w) => w.id === started.id)?.end, undefined, `the command outlives the subagent${dump()}`)
  await waitFor("Claude's own notice that the subagent ended", async () => transcriptLines(state!).some((l) => l.includes('<task-notification>') && l.includes(agent.id)), 30_000)
  console.log(`# subagent over: ${JSON.stringify(gone.text)}`)

  // ---- 2. the words were there to leak ----

  const conversation = readFileSync(join(subagentsDir()!, `agent-${agent.id}.jsonl`), 'utf8').split('\n')
  assert.ok(conversation.some((l) => l.includes(ASKED)), `the subagent was asked with the word${dump()}`)
  assert.ok(conversation.some((l) => l.includes('"tool_result"') && l.includes(RAN)), `the subagent read the word back${dump()}`)

  // ---- 3. the silence of the command ----

  const quiet = await waitFor(`${LOOKS} looks of the clock at the command`, async () => {
    await sleep(PACE_MS)
    const got = await read()
    assert.equal(got.data.work.find((w) => w.id === started.id)?.end, undefined, `the command is still running${dump()}`)
    return looks.size >= LOOKS ? got : undefined
  }, 170_000)
  for (const look of looks.values()) {
    assert.ok(look.processes! >= 1, `the processes of the command were found${dump()}`)
    assert.ok(Date.parse(look.lookedAt!) - Date.parse(look.quietSince!) > QUIET_MS, `looked at only once quiet${dump()}`)
    // `stopped` takes six comparisons and `waiting-input` a request in the output: neither is true here.
    assert.ok(look.verdict === 'gathering' || look.verdict === 'quiet-working', `verdict ${look.verdict}${dump()}`)
  }
  assert.match(quiet.text, new RegExp(`${TITLE} \\[${started.id}\\].*; quieto[;,]`), dump())
  console.log(`# silence: ${JSON.stringify(quiet.text)}\n# looks: ${JSON.stringify([...looks.values()])}`)

  // ---- 4. alive, and nothing told ----

  assert.ok(await stillOurs(command), `the command is alive, the same process${dump()}`)
  // The news of the pane itself waits there: the place looked at is where the owner's notices are.
  const waiting = await waitFor('what waits for the owner', async () => { const t = told(); return t.length > 0 && t }, 10_000)
  const about = waiting.filter((body) => body.startsWith('comando ') || body.includes(`--id ${started.id}`))
  assert.deepEqual(about, [], `the owner was told of the silence${dump()}`)

  assert.deepEqual(await finish(), [], 'no process left behind')
})
