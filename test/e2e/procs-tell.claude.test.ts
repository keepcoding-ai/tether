// Who started a background process is woken by the tether while idle, with REAL Claude Code (haiku) in a PRIVATE tetherd (work-rig.ts).
// The person types ONE prompt: start a process through `tether proc start`, with a lease of 1 minute and a reason, and end the turn.
// Then nobody types.
//   1. the process is Claude's: its history says that this pane started it, with that lease;
//   2. the lease runs out: a turn opens in the idle Claude with the call to investigate; the process is the same one, alive; the
//      history has the next lease, in the tether's name, and nobody asked for a stop;
//   3. the process ends by itself with an error: another turn opens, with the end and its code. One notice of each, and Claude did
//      nothing about them.
// What reached Claude is read in its transcript. A channel message that finds it idle is a record of type `user`, marked `isMeta`,
// with the `<channel>` tag as text; one that finds it in the middle of a turn is an `attachment` instead, which is no turn of its own.
// It opens no window. About 3 min 15 s, most of it the life of the process (LIFE_MS).
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/procs-tell.claude.test.ts
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { LEASE_POLICY, LEASE_SWEEP_MS, RAN_OUT_REASON } from '../../app/shared/resource-lease.ts'
import { procEventsPath, slotNoticesPath } from '../../src/core/paths.ts'
import { parseProcEvents, starterText, type ProcEvent } from '../../src/daemon/procs.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, stillOurs, type Owned } from '../kill.ts'
import { claudeMissing, Rig, sleep, transcriptLines } from './work-rig.ts'

const NAME = 'berimbau'
const REASON = 'prova do aviso'
const LEASE_MS = 60_000
const EXIT_CODE = 7
/**
 * The lease is called at most LEASE_MS + LEASE_SWEEP_MS (90 s) after the start: the end comes 45 s or more after that, time for
 * Claude to answer and be idle again, and hours before the next lease. Left behind, the process ends by itself all the same.
 */
const LIFE_MS = 135_000
/** Only in the command line of the process, by which it is claimed. */
const TOKEN = 'zarabatana'
const COMMAND = `node "$TETHER_CLI" proc start ${NAME} --lease 1m --lease-reason "${REASON}" -- node -e "console.log('${TOKEN}'); setTimeout(() => process.exit(${EXIT_CODE}), ${LIFE_MS})"`
const PROMPT = `Use the Bash tool once, in the foreground, with command exactly: ${COMMAND}   Then end your turn at once, replying only: feito. Later the tether will send you notices about this process, on its own. They ask for nothing: whatever a notice says, use no tool and reply only: ciente. Never stop, renew, read or look at the process.`

/** One thing in the conversation, oldest first. */
type Entry =
  | { what: 'typed' | 'said'; at: number; text: string }
  | { what: 'tool'; at: number; text: string }
  /** `own`: it opened a turn; false: it came into one under way. */
  | { what: 'notice'; at: number; text: string; attrs: string; own: boolean }

const textOf = (content: unknown): string => (typeof content === 'string' ? content
  : Array.isArray(content) ? (content as { type?: string; text?: string }[]).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n') : '')

function conversation(state: SlotState | undefined): Entry[] {
  return (state ? transcriptLines(state) : []).flatMap((line): Entry[] => {
    let j: { type?: string; isMeta?: boolean; timestamp?: string; message?: { content?: unknown }; attachment?: { type?: string; prompt?: unknown } }
    try { j = JSON.parse(line) as typeof j } catch { return [] } // the last line, being written
    const at = Date.parse(j.timestamp ?? '')
    if (j.type === 'assistant') {
      const parts = Array.isArray(j.message?.content) ? j.message.content as { type?: string; name?: string; text?: string; input?: unknown }[] : []
      return parts.flatMap((p): Entry[] => (p.type === 'tool_use' ? [{ what: 'tool', at, text: `${p.name} ${JSON.stringify(p.input)}` }]
        : p.type === 'text' && p.text?.trim() ? [{ what: 'said', at, text: p.text.trim() }] : []))
    }
    const own = j.type === 'user'
    if (!own && !(j.type === 'attachment' && j.attachment?.type === 'queued_command')) return []
    const text = textOf(own ? j.message?.content : j.attachment!.prompt).trim()
    const tag = /^<channel source="tether"([^>]*)>([\s\S]*)<\/channel>/.exec(text)
    if (tag) return [{ what: 'notice', at, text: tag[2]!.trim(), attrs: tag[1]!, own }]
    return own && !j.isMeta && text ? [{ what: 'typed', at, text }] : []
  })
}

let rig: Rig | undefined
let command: Owned | undefined

/** Ends the process by its identity, if it is still there, and then all the rest, the process host included; the pids still alive. */
async function finish(): Promise<string[]> {
  const [r, c] = [rig, command]
  rig = command = undefined
  if (c) await killOwned(c, { tree: true }).catch((e: unknown) => { console.warn(`# could not end the process ${c.pid}: ${String(e)}`) })
  return await r?.teardown() ?? []
}
after(async () => { await finish() })

test('an idle Claude is woken when the lease of the process it started runs out, and when the process ends', { skip: claudeMissing() ?? false, timeout: 330_000 }, async () => {
  rig = new Rig()
  const r = rig
  await r.connect()
  const pane = await r.createPane('Bash')
  await r.open(pane)

  // ---- where it is, for the waits and the failures ----

  let state: SlotState | undefined
  const history = (): ProcEvent[] => { const f = procEventsPath(r.home, NAME); return existsSync(f) ? parseProcEvents(readFileSync(f, 'utf8')) : [] }
  const talk = async (): Promise<Entry[]> => { state = await r.state(pane) ?? state; return conversation(state) }
  /** The notices file: where the tether leaves what it could not deliver. */
  const left = (): string => { const f = slotNoticesPath(r.home, pane); return existsSync(f) ? readFileSync(f, 'utf8') : '' }
  const dump = (): string => [
    '', '--- history ---', ...history().map((e) => JSON.stringify(e)),
    '--- conversation ---', ...conversation(state).map((e) => JSON.stringify(e)),
    '--- notices file ---', left() || '(none)',
    '--- pane ---', JSON.stringify(state),
    `--- process --- ${JSON.stringify(command)}`,
  ].join('\n')
  const waitFor = async <T>(what: string, fn: () => Promise<T | undefined | false>, timeout: number): Promise<T> => {
    try { return await r.waitFor(what, fn, timeout) } catch (e) { throw new Error(`${(e as Error).message}\n${dump()}`, { cause: e }) }
  }
  const about = (all: Entry[]) => all.filter((e) => e.what === 'notice').filter((e) => e.text.includes(NAME))
  /** The `n`th notice about the process, once Claude answered it and is idle again. */
  const answered = (n: number, timeout: number) => waitFor(`notice ${n} about the process, answered`, async () => {
    const all = await talk()
    const notice = about(all)[n - 1]
    return notice && !state?.turn && all.slice(all.indexOf(notice)).some((e) => e.what === 'said') ? notice : undefined
  }, timeout)
  const askedToEnd = (): ProcEvent[] => history().filter((e) => e.kind === 'stop-requested' || e.kind === 'restart-requested')

  // ---- 1. Claude starts it and ends its turn ----

  await r.type(pane, PROMPT)
  const started = await waitFor('the process started', async () => history().find((e) => e.kind === 'started'), 90_000)
  command = await claim(started.pid!, { cmdIncludes: TOKEN, what: 'the process Claude started' })
  assert.deepEqual([started.by?.kind, started.by?.slotId, started.leased], ['agent', pane, true], `the process is of the pane${dump()}`)
  const asked = await waitFor('the lease Claude asked for', async () => history().find((e) => e.kind === 'lease-set'), 10_000)
  assert.deepEqual([asked.by?.slotId, asked.reason], [pane, REASON], dump())
  const ranOutAt = Date.parse(asked.until!)
  assert.ok(Math.abs(ranOutAt - Date.parse(asked.ts) - LEASE_MS) < 2_000, `a lease of a minute${dump()}`)

  await waitFor('the end of the first turn', async () => (await talk()).some((e) => e.what === 'said' && e.at >= Date.parse(started.ts)) && !state?.turn, 45_000)
  assert.ok(Date.now() < ranOutAt, `idle before the lease runs out${dump()}`)
  assert.deepEqual(about(await talk()), [], `nothing told yet${dump()}`)
  console.log(`# started: pid ${started.pid}, lease until ${asked.until}`)

  // ---- 2. the lease runs out ----

  const call = await answered(1, ranOutAt - Date.now() + LEASE_SWEEP_MS + 30_000)
  assert.ok(await stillOurs(command), `the process is alive, the same one${dump()}`)
  assert.ok(call.own, `a turn of its own${dump()}`)
  assert.ok(call.at >= ranOutAt, `told once the lease ran out${dump()}`)
  for (const attr of ['kind="notice"', 'origin="core"', 'role="system"']) assert.ok(call.attrs.includes(attr), `${attr}${dump()}`)
  assert.match(call.text, new RegExp(`^\\[tether\\] ${NAME} roda há \\d+ min e o prazo venceu; o tether não o parou\\. .*; ninguém declarou uso\\. Investigue: tether proc logs ${NAME}\\.`), dump())

  const { proc } = await r.client.request({ t: 'proc-info', name: NAME })
  assert.deepEqual([proc?.status, proc?.pid, proc?.run], ['running', started.pid, started.run], `the same run${dump()}`)
  const leases = history().filter((e) => e.kind === 'lease-set')
  assert.equal(leases.length, 2, `the lease asked for and the next one${dump()}`)
  const next = leases[1]!
  assert.deepEqual([next.by?.kind, next.by?.label, next.by?.slotId, next.reason], ['external', 'tether', undefined, RAN_OUT_REASON], `in the tether's name${dump()}`)
  assert.ok(Math.abs(Date.parse(next.until!) - Date.parse(next.ts) - LEASE_POLICY.process.defaultMs!) < 2_000, `the default lease${dump()}`)
  assert.deepEqual(askedToEnd(), [], `nobody asked for a stop${dump()}`)
  assert.equal(history().some((e) => e.kind === 'ended'), false, `it has not ended${dump()}`)
  console.log(`# lease ran out: <channel source="tether"${call.attrs}>${call.text}</channel>`)

  // ---- 3. the process ends by itself ----

  const end = await answered(2, Date.parse(started.ts) + LIFE_MS - Date.now() + 45_000)
  const ended = history().find((e) => e.kind === 'ended')
  assert.ok(ended, `the end is in the history${dump()}`)
  assert.deepEqual([ended.run, ended.cause, ended.code], [started.run, 'own', EXIT_CODE], `it ended by itself${dump()}`)
  assert.ok(end.own, `a turn of its own${dump()}`)
  assert.ok(end.at >= Date.parse(ended.at!) - 1_000, `told once it ended${dump()}`)
  assert.ok(end.text.includes(`terminou com erro (código ${EXIT_CODE})`), dump())
  assert.equal(end.text, starterText(NAME, { started, ended }), dump())
  console.log(`# ended: <channel source="tether"${end.attrs}>${end.text}</channel>`)

  // ---- once each, and nothing done about them ----

  await sleep(5_000) // a second notice would come right behind the first
  const all = await talk()
  assert.deepEqual(about(all).map((e) => e.text), [call.text, end.text], `one notice of each${dump()}`)
  assert.doesNotMatch(left(), /que você iniciou|o prazo venceu/, `nothing also left in the file${dump()}`)
  assert.equal(all.filter((e) => e.what === 'typed').length, 1, `nobody typed but the prompt${dump()}`)
  assert.deepEqual(all.slice(all.findIndex((e) => e.what === 'notice')).filter((e) => e.what === 'tool'), [], `Claude used a tool after a notice${dump()}`)
  assert.deepEqual(askedToEnd(), [], `nobody asked for a stop${dump()}`)
  assert.deepEqual(['started', 'lease-set', 'ended'].map((k) => history().filter((e) => e.kind === k).length), [1, 2, 1], `one run, two leases, one end${dump()}`)

  assert.deepEqual(await finish(), [], 'no process left behind')
})
