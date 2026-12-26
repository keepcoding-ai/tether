// The window's functions: every command of the registry (app/renderer/commands.ts), core and extensions, as an agent finds and
// runs it (app/shared/functions.ts). The list is read from the registry, so a command is offered by being registered. Main
// relays: it offers the list to tetherd and hands each call over (app/main/functions/host.ts). Pure: main.ts passes the API in.
import { otherDesk, type FunctionCall, type FunctionInfo, type FunctionResult, type JsonSchema } from '../shared/functions.ts'
import type { Command, CommandRegistry } from './commands.ts'

export const COMMAND_FUNCTION = 'command.'
/** How long a command run with no input, or one that opened a box, may take before the call is answered `waiting`: it settles only when the person answers. */
export const SETTLE_MS = 3_000
/**
 * How long a command given the input it declares may take: it asks nobody, so its end is worth the wait, for the caller needs
 * what it made. Long enough for a slow machine; under tetherd's own deadline for the app (APP_CALL_MS, src/daemon/functions/registry.ts).
 */
export const INPUT_SETTLE_MS = 20_000
/** Registrations closer than this are one offer (an editor that takes the focus registers dozens). */
export const OFFER_DELAY_MS = 100

const WAITING_NOTE = 'It has not finished: it is open on the person\'s screen, or still working. Nothing more is told about it here.'
const SLOW_NOTE = 'It is still going on and may yet finish; its result will not be told here. Do not repeat it at once: a repeat may do it a second time. Look first at whether it was done.'

const ANY_ARG: JsonSchema = {
  type: 'object', additionalProperties: false,
  properties: { arg: { description: 'What the command acts on, for the few that take it; most ignore it.' } },
}
const OUTPUT: JsonSchema = {
  type: 'object', required: ['outcome'],
  properties: {
    outcome: { type: 'string', enum: ['ran', 'waiting'], description: 'waiting: it has not finished, and may yet; `note` says more. Do not repeat it at once.' },
    result: { description: 'What the command answered, when it answers something.' },
    note: { type: 'string' },
  },
}

function describe(c: Command): string {
  const what = `Command of the tether window: "${c.title}"${c.group ? ` (${c.group})` : ''}.`
  if (c.description) return `${c.description} ${what}`
  return c.input ? what : `${what} It acts on what is active on the person's screen, and may open a choice there for the person to make.`
}

/** A command that declares no scope is `desk`; one that declares neither `input` nor `targets` says that its `arg` is undeclared. */
export function commandFunction(c: Command): FunctionInfo {
  return {
    id: `${COMMAND_FUNCTION}${c.id}`, title: c.group ? `${c.group}: ${c.title}` : c.title, description: describe(c),
    input: c.input ?? ANY_ARG, output: OUTPUT, host: 'window', scope: c.scope ?? 'desk', ...(c.targets ? { targets: c.targets } : {}),
    ...(!c.input && !c.targets ? { undeclaredInput: true } : {}),
    ...(c.houseEffect ? { houseEffect: c.houseEffect } : {}), ...(c.secret ? { secret: true } : {}),
  }
}

const DEPTH_MAX = 20
/** Whether a value crosses as JSON and comes out the same: a handler may return an element or a disposable, which is no answer. */
function isJson(v: unknown, depth = 0): boolean {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true
  if (typeof v === 'number') return Number.isFinite(v)
  if (typeof v !== 'object' || depth > DEPTH_MAX) return false
  if (Array.isArray(v)) return v.every(x => isJson(x, depth + 1))
  const proto: unknown = Object.getPrototypeOf(v)
  return (proto === Object.prototype || proto === null) && Object.values(v).every(x => x === undefined || isJson(x, depth + 1))
}

/** All that is told of the failure of a secret command: its own message may repeat what it was given. */
const SECRET_FAILED = 'the command failed; the reason is on the person\'s screen or in the app\'s log'
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export interface InputWait {
  /** The boxes open on the screen now, each the same object while it stays open. */
  boxes?: (() => readonly unknown[]) | undefined
  /** Default INPUT_SETTLE_MS. */
  inputMs?: number | undefined
}

/**
 * Runs the command of a call and answers it. Never rejects. One that takes longer than `settleMs` is answered `waiting`, with
 * `pending`; given an input it declares, only if a box opened meanwhile (`wait.boxes`: the ones open now), or after `wait.inputMs`.
 * Then `settled` is called once when it ends, whatever its end: until then the call says who acts. `deskInHand`: the desk the commands act on now; a call allowed for
 * one desk (`desk`) is refused when it is another, for the person may have changed desks since tetherd last heard.
 */
export async function runCommandFunction(registry: CommandRegistry, { call, proof, id, input, desk }: FunctionCall, settleMs = SETTLE_MS, deskInHand: () => string | undefined = () => undefined, settled: (last: FunctionResult) => void = () => {}, wait: InputWait = {}): Promise<FunctionResult> {
  const c = id.startsWith(COMMAND_FUNCTION) ? registry.get(id.slice(COMMAND_FUNCTION.length)) : undefined
  if (!c) return { call, ok: false, code: 'unknown-function', message: `the tether window has no command for "${id}" now: it may belong to a pane that lost the focus or to an extension that is off` }
  if (desk !== undefined && deskInHand() !== desk) return { call, ...otherDesk(id) }
  const timers: ReturnType<typeof setTimeout>[] = []
  try {
    // An input that a command declares names its target: `when` speaks of the active pane. With an empty one, the run is the
    // person's gesture, on what is active.
    const named = c.input !== undefined && Object.values(input).some(v => v !== undefined)
    if (!named && !registry.isAvailable(c)) {
      return { call, ok: false, code: 'unavailable', message: `"${c.title}" exists and cannot run now${c.whenText ? `: it needs ${c.whenText}` : ', with what is active on the person\'s screen'}` }
    }
    const arg = named ? input : c.input ? undefined : input.arg
    const openBefore = new Set(named ? wait.boxes?.() : [])
    const run = Promise.resolve(c.run('agent', arg, { call: proof ?? call })).then((result): FunctionResult => (
      { call, ok: true, output: { outcome: 'ran', ...(!c.secret && result !== undefined && isJson(result) ? { result } : {}) } }))
    let waited = false
    run.then(() => { if (waited) settled({ call, ok: true, output: null }) }, (e: unknown) => {
      if (!waited) return
      console.error(`${id}, run by an agent, failed after its answer`, ...(c.secret ? [] : [e]))
      settled({ call, ok: false, code: 'failed', message: '' })
    })
    const late = new Promise<FunctionResult>(resolve => {
      const answer = (note: string): void => { waited = true; resolve({ call, pending: true, ok: true, output: { outcome: 'waiting', note } }) }
      if (!named) { timers.push(setTimeout(() => answer(WAITING_NOTE), settleMs)); return }
      const inputMs = wait.inputMs ?? INPUT_SETTLE_MS
      // Looked at again: on a slow machine the box may open late. All set now, for a hidden page slows a chain of timers down.
      const look = (): void => { if (wait.boxes?.().some(b => !openBefore.has(b))) answer(WAITING_NOTE) }
      for (let at = settleMs; at < inputMs; at += settleMs) timers.push(setTimeout(look, at))
      timers.push(setTimeout(() => answer(SLOW_NOTE), inputMs))
    })
    return await Promise.race([run, late])
  } catch (e) {
    return { call, ok: false, code: 'failed', message: c.secret ? SECRET_FAILED : messageOf(e) || 'the command failed' }
  } finally { for (const t of timers) clearTimeout(t) }
}

export interface WindowFunctionsApi {
  offerFunctions(functions: FunctionInfo[]): void
  onFunctionCall(listener: (call: FunctionCall) => void): () => void
  functionResult(result: FunctionResult): void
}

/** Offers the commands now and after each change of the registry, and answers the calls. Returns the function that stops it. */
export function offerCommands(registry: CommandRegistry, api: WindowFunctionsApi, deskInHand: () => string | undefined, opts: { delayMs?: number; settleMs?: number; boxes?: () => readonly unknown[] } = {}): () => void {
  let offered = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  const offer = (): void => {
    timer = undefined
    const functions = registry.all().map(commandFunction)
    const text = JSON.stringify(functions)
    if (text === offered) return
    offered = text
    api.offerFunctions(functions)
  }
  const offCalls = api.onFunctionCall(call => { void runCommandFunction(registry, call, opts.settleMs, deskInHand, r => api.functionResult(r), { boxes: opts.boxes }).then(r => api.functionResult(r)) })
  const offChange = registry.onDidChange(() => { timer ??= setTimeout(offer, opts.delayMs ?? OFFER_DELAY_MS) })
  offer()
  return () => { offCalls(); offChange(); clearTimeout(timer) }
}
