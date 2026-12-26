// The owner of a pane sees the command its agent left running in the background, with REAL Claude Code (haiku), interactive in a
// terminal of a PRIVATE tetherd (own home, pipe and pane host). The whole chain: Claude's hook writes the marker, the daemon publishes
// `SlotState.work`, and the verb `agents list`, called in the owner's name through the daemon's pipe, shows it. `agents work`, which
// needs proof of who calls, is asked by a process running in the owner's own slot, with the key this tetherd gave that launch (the key
// never leaves that environment).
// One Claude in a bench folder new and empty, outside the house; its owner is a shell slot running that process. The person types ONE
// prompt: run a command in the background (a line per second for ~25 s, exit code 3), declare its steps and end the turn. Claude
// declares them itself, by the tether's MCP tool `agents_declare`. Then nobody writes to the pane.
//   1. command alive: the pane is idle, `work` has it (title, since, an output file that exists and grows, no `end`), the text says so;
//   2. command over: `end` with the time, how it ended and code 3; the transcript has no user text but the prompt and Claude's own notice;
//   3. the command line is in no marker (`*.work.*`) of the home, at any moment, nor in the list, nor in what `work` says;
//   4. `work` says the output of the live command grew since the owner's last read (and prints, as a diagnostic, how far behind the
//      file's last sign runs), then how it ended;
//   5. `work` says which step the command is in: the count grows while it lives, agrees with the last line of the tail, and ends full.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/work.claude.test.ts
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { clockOf } from '../../src/daemon/pause.ts'
import type { SlotState, SlotWorkItem } from '../../src/daemon/protocol.ts'
import { claudeMissing, Rig, sleep, transcriptLines, type WorkRead } from './work-rig.ts'

const TITLE = 'prova de fundo'
/** A word that exists only in the command line (and in what it prints): where it shows, the command line leaked. */
const MARK = 'zarabatana'
const STEPS = 25
const COMMAND = `for i in $(seq 1 ${STEPS}); do echo ${MARK} $i; sleep 1; done; exit 3`
const DECLARE_TOOL = 'mcp__tether__agents_declare'
const PROMPT = `Use the Bash tool once, with run_in_background true, description exactly "${TITLE}" and command exactly: ${COMMAND}   Then declare its steps with the tether tool agents_declare: total ${STEPS}, mark "${MARK} " (with the trailing space). Then end your turn at once, replying only: feito. Never wait for the command nor read its output, not even when you are told that it ended.`

interface Listed { text: string; pane: { turn: string; work?: SlotWorkItem[] } }

/** `agents list` in the owner's name, by the daemon's request the CLI itself sends. */
async function listOf(r: Rig, owner: string, pane: string): Promise<Listed> {
  const { verb } = await r.client.request({ t: 'verb', ns: 'agents', name: 'list', args: {}, slotId: owner })
  assert.ok(verb && !verb.isError, `agents list: ${JSON.stringify(verb)}`)
  const entry = (verb.data as { panes: ({ id: string } & Listed['pane'])[] }).panes.find((p) => p.id === pane)
  assert.ok(entry, `the owner sees the pane: ${verb.text}`)
  return { text: verb.text, pane: entry }
}

/** The names of the tools the agent called, oldest first. */
function toolNames(state: SlotState): string[] {
  return transcriptLines(state).flatMap((l) => {
    try {
      const c = (JSON.parse(l) as { message?: { content?: unknown } }).message?.content
      return Array.isArray(c) ? (c as { type?: string; name?: string }[]).filter((x) => x.type === 'tool_use').map((x) => x.name!) : []
    } catch { return [] }
  })
}

/** Every text that reached the agent as the user's, oldest first (tool results are not text). */
function userTexts(state: SlotState): string[] {
  return transcriptLines(state).filter((l) => l.includes('"type":"user"')).flatMap((l) => {
    let j: { type?: string; isMeta?: boolean; message?: { content?: unknown } }
    try { j = JSON.parse(l) as typeof j } catch { return [] }
    if (j.type !== 'user' || j.isMeta) return []
    const c = j.message?.content
    const text = typeof c === 'string' ? c : Array.isArray(c) ? (c as { type?: string; text?: string }[]).filter((x) => x.type === 'text').map((x) => x.text ?? '').join('\n') : ''
    return text.trim() ? [text.trim()] : []
  })
}

let rig: Rig | undefined
after(async () => { await rig?.teardown() })

const missing = claudeMissing()

test('the owner of a pane sees the command it left in the background, alive and then ended, without writing to it', { skip: missing ?? false, timeout: 240_000 }, async () => {
  rig = new Rig()
  const r = rig
  await r.connect()

  const owner = await r.startOwner()
  const pane = await r.createPane(`Bash,${DECLARE_TOOL}`)
  await r.give(pane, owner)
  await r.open(pane)
  assert.equal((await listOf(r, owner, pane)).pane.work, undefined, 'nothing in the background yet')

  /** The list and the markers of one moment; the command line is in none of them. */
  const look = async (): Promise<Listed> => {
    const listed = await listOf(r, owner, pane)
    for (const m of r.markers()) assert.ok(!m.text.includes(MARK), `the marker ${m.name} carries the command line: ${m.text}`)
    assert.ok(!JSON.stringify(listed).includes(MARK), `the list carries the command line: ${JSON.stringify(listed)}`)
    return listed
  }

  /** One `agents work` of the pane; neither the text nor the data carry the command line (what the command printed is the tail,
   *  and the mark is there as the one declared). */
  const read = async (lines?: number): Promise<WorkRead> => {
    const got = await r.work({ guia: pane, ...(lines === undefined ? {} : { lines }) })
    // The declared mark is in the data of the step, and only there is it let through.
    const whole = JSON.stringify(got, (key, value: unknown) => {
      if (key !== 'marks') return value
      assert.deepEqual(value, [`${MARK} `], 'the marks are the declared ones')
      return undefined
    })
    for (const piece of [COMMAND, 'seq 1 25', `echo ${MARK}`, 'exit 3']) assert.ok(!whole.includes(piece), `work carries the command line: ${whole}`)
    assert.ok(!whole.replace(new RegExp(`${MARK} \\d+`, 'g'), '').includes(MARK), `work carries the command line: ${whole}`)
    if (lines === undefined) assert.ok(!whole.includes(MARK), `work shows output nobody asked for: ${whole}`)
    assert.equal(got.data.work.length, 1, whole)
    assert.deepEqual(got.data.unread.filter((u) => /^(output|tail):/.test(u.fact)), [], whole)
    return got
  }

  /** The step of a read with a tail: of the declared total, and at the last line printed, give or take one. */
  const stepOf = (got: WorkRead): number => {
    const { step, tail } = got.data.work[0]!
    assert.ok(step, got.text)
    assert.equal(step.total, STEPS, got.text)
    const printed = Number(tail!.at(-1)!.split(' ')[1])
    assert.ok(step.done > 0 && Math.abs(step.done - printed) <= 1, `step ${step.done}, last line ${printed}: ${got.text}`)
    assert.ok(got.text.includes(`passo ${step.done} de ${STEPS} (contado pela marca)`), got.text)
    return step.done
  }

  // The only thing anyone writes to the pane: text, a pause, Enter, the way the app does.
  const typedAt = Date.now()
  await r.type(pane, PROMPT)

  // ---- 1. the command alive, the pane idle ----
  const alive = await r.waitFor('an idle pane with a command in the background', async () => {
    const l = await look()
    return l.pane.turn === 'idle' && l.pane.work?.length ? l : undefined
  }, 60_000)
  assert.equal(alive.pane.work!.length, 1, JSON.stringify(alive.pane.work))
  const work = alive.pane.work![0]!
  assert.equal(work.title, TITLE)
  assert.equal(work.end, undefined, 'the command is still running')
  assert.ok(Date.parse(work.since) >= typedAt - 1_000 && Date.parse(work.since) <= Date.now(), `since: ${work.since}`)
  assert.ok(alive.text.includes(`bancada (claude, parada); ao fundo: ${TITLE} desde ${clockOf(work.since)}`), alive.text)
  assert.ok(work.output && existsSync(work.output), `the output file exists: ${work.output}`)
  const size = statSync(work.output).size
  await r.waitFor('the output file to grow', () => statSync(work.output!).size > size, 10_000)
  assert.ok(r.markers().length > 0, 'the marker is on the disk, where it was looked at')
  const called = toolNames((await r.state(pane))!)
  assert.ok(called.includes(DECLARE_TOOL), `Claude declared by the tether's tool (called: ${called.join(', ')})`)
  console.log(`# alive: ${JSON.stringify(alive.text)}`)

  // ---- 2. `work` on the live command: the first read has nothing to compare with, a later one says it grew ----
  const first = await read(3)
  const seen = first.data.work[0]!
  assert.ok(seen.size! > 0, first.text)
  assert.equal(seen.grew, undefined, 'the first read has nothing to compare with')
  assert.equal(seen.end, undefined, first.text)
  assert.ok(seen.tail?.length && seen.tail.every((l) => new RegExp(`^${MARK} \\d+$`).test(l)), `tail: ${JSON.stringify(seen.tail)}`)
  const firstStep = stepOf(first)
  console.log(`# work, first: ${JSON.stringify(first.text)}`)
  await sleep(3_000)
  let previous = first.data.readAt
  const grown = await r.waitFor('work to say the output grew', async () => {
    const got = await read()
    if (got.data.work[0]!.grew! > 0) return got
    previous = got.data.readAt
    return undefined
  }, 8_000)
  assert.equal(grown.data.work[0]!.previousAt, previous, 'compared with the read before this one')
  assert.ok(grown.text.includes('a saída cresceu (+'), grown.text)
  console.log(`# work, grown: ${JSON.stringify(grown.text)}`)
  const second = await read(3)
  assert.equal(second.data.work[0]!.end, undefined, second.text)
  assert.ok(stepOf(second) > firstStep, `the step advanced from ${firstStep}: ${second.text}`)
  console.log(`# work, second step: ${JSON.stringify(second.text)}`)

  // Diagnostic, no assertion: does `lastSign` follow `size` while the writer holds the file open?
  for (let i = 1; i <= 5; i++) {
    await sleep(1_000)
    const got = await read()
    const w = got.data.work[0]!
    console.log(`# lastSign ${i}: size=${w.size} grew=${w.grew} readAt=${got.data.readAt} lastSign=${w.lastSign} behind=${Date.parse(got.data.readAt) - Date.parse(w.lastSign!)} ms${w.end ? ' (ended)' : ''}`)
  }

  // ---- 3. the command over, told by nobody ----
  const over = await r.waitFor('the end of the command, the pane idle again', async () => {
    const l = await look()
    return l.pane.turn === 'idle' && l.pane.work?.[0]?.end ? l : undefined
  }, 60_000)
  assert.equal(over.pane.work!.length, 1, JSON.stringify(over.pane.work))
  const { end, ...rest } = over.pane.work![0]!
  console.log(`# over: ${JSON.stringify(over.text)} end=${JSON.stringify(end)}`)
  assert.deepEqual(rest, work, 'the same command, only ended')
  assert.equal(end!.how, 'failed')
  assert.equal(end!.code, 3)
  const lasted = Date.parse(end!.at) - Date.parse(work.since)
  assert.ok(lasted >= 20_000 && Date.parse(end!.at) <= Date.now(), `it ended ${lasted} ms after it began`)
  assert.ok(over.text.includes(`bancada (claude, parada); ao fundo acabou: ${TITLE}, com falha (código 3) às ${clockOf(end!.at)}`), over.text)
  const last = await read()
  assert.equal(last.data.work[0]!.end?.how, 'failed', last.text)
  assert.equal(last.data.work[0]!.end?.code, 3, last.text)
  assert.ok(last.text.includes('acabou com falha (código 3)'), last.text)
  assert.equal(last.data.work[0]!.step?.done, STEPS, last.text)
  assert.ok(last.text.includes(`passo ${STEPS} de ${STEPS}`), last.text)
  console.log(`# work, over: ${JSON.stringify(last.text)}`)
  // Read after every `work`: none of them wrote to the pane.
  const texts = userTexts((await r.state(pane))!)
  assert.equal(texts[0], PROMPT)
  assert.deepEqual(texts.slice(1).filter((t) => !t.startsWith('<task-notification>')), [], 'nobody wrote to the pane after the prompt')

  const left = await r.teardown()
  rig = undefined
  assert.deepEqual(left, [], 'no process left behind')
})
