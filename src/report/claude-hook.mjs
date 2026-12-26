// Claude Code hook entry point. Claude runs it (via Git Bash on Windows) as:
//   node "<abs path>/src/report/claude-hook.mjs" SessionStart|SessionEnd|Stop|Notification|UserPromptSubmit
// (and PostToolUse, PermissionRequest, SubagentStart|SubagentStop|SubagentKill, Ask|AskDone, WorkStart)
// with the hook payload on stdin and the slot's env (TETHER_SLOT_ID, TETHER_HOME).
//
// Rules (PRD RNF3): never write to stdout (SessionStart stdout is injected into Claude's
// context), except the delivery to the agent on PostToolUse/UserPromptSubmit (polite pause, notices) and the decision of
// PermissionRequest / Ask, as ONE JSON per run; never exit non-zero, swallow every error, finish fast (only Ask waits, for
// the person's answer). Only node:fs/path/os.
// Plain JS on purpose: Node's TypeScript loader added ~40% to the hook's run time.
// It does not import the core: it appends one JSON line itself.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

/** @typedef {import('../core/event.ts').TetherEvent} TetherEvent */
/** @typedef {Record<string, unknown>} Payload */

/** Same rule as the core: TETHER_HOME, else %LOCALAPPDATA%\tether, else ~/.local/state/tether.
 * @returns {string} */
function tetherHome() {
  const env = process.env.TETHER_HOME
  if (env) return env
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    return join(local, 'tether')
  }
  return join(homedir(), '.local', 'state', 'tether')
}

/** @param {string} home @param {string} msg */
function log(home, msg) {
  try {
    mkdirSync(home, { recursive: true })
    appendFileSync(join(home, 'tether.log'), `${new Date().toISOString()} claude-hook: ${msg}\n`)
  } catch {
    // nothing left to do
  }
}

/** @param {unknown} v @returns {string | undefined} */
function str(v) {
  return typeof v === 'string' && v !== '' ? v : undefined
}

/** The agent the events name: TETHER_AGENT, set by the plan of every Claude-like CLI (claude, openclaude); `claude` without it.
 * @param {NodeJS.ProcessEnv} [env] @returns {string} */
export function agentOf(env = process.env) {
  const a = env.TETHER_AGENT
  return a && /^[a-z][a-z0-9-]*$/.test(a) ? a : 'claude'
}

/** Maps a Claude hook payload to a v1 event; undefined when it is not one we record.
 * @param {string} hookName @param {Payload} payload @param {string} slotId @param {string} ts @param {string} [agent]
 * @returns {TetherEvent | undefined} */
export function toEvent(hookName, payload, slotId, ts, agent = 'claude') {
  const sessionId = str(payload.session_id)
  if (!sessionId) return undefined
  const cwd = str(payload.cwd)
  if (hookName === 'SessionStart') {
    /** @type {TetherEvent} */
    const ev = {
      v: 1,
      ts,
      slotId,
      agent,
      kind: 'start',
      source: str(payload.source) ?? 'unknown',
      sessionId,
    }
    const title = str(payload.session_title)
    if (title) ev.title = title
    if (cwd) {
      ev.cwd = cwd
      ev.resume = { cwd, args: ['--resume', sessionId] }
    }
    ev.raw = payload
    return ev
  }
  if (hookName === 'SessionEnd') {
    /** @type {TetherEvent} */
    const ev = {
      v: 1,
      ts,
      slotId,
      agent,
      kind: 'end',
      source: str(payload.reason) ?? 'unknown',
      sessionId,
    }
    if (cwd) ev.cwd = cwd
    ev.raw = payload
    return ev
  }
  return undefined
}

/**
 * Maps Stop / Notification / UserPromptSubmit to an attention report (<home>/slots/<slot>.attention, read by tetherd):
 * UserPromptSubmit = a turn begins ('start', a turn signal only, never a badge); Stop = the turn is over ('done'); Notification = Claude waits for the user ('waiting': a permission prompt,
 * the idle prompt, a question). `auth_success` is only informative. Undefined for any other hook, and for
 * payloads with `agent_id` (a subagent's hook, not the main turn).
 * @param {string} hookName @param {Payload} payload @param {string} ts
 * @returns {{ ts: string, kind: 'start' | 'done' | 'waiting', sessionId?: string, reason?: string } | undefined} */
export function toAttention(hookName, payload, ts) {
  if (str(payload.agent_id)) return undefined
  /** @type {'start' | 'done' | 'waiting' | undefined} */
  let kind
  if (hookName === 'UserPromptSubmit') kind = 'start'
  else if (hookName === 'Stop') kind = 'done'
  else if (hookName === 'Notification') kind = str(payload.notification_type) === 'auth_success' ? undefined : 'waiting'
  if (!kind) return undefined
  const sessionId = str(payload.session_id)
  // A Notification's type tells a pending request (permission_prompt, elicitation_dialog) from a plain idle wait.
  const reason = hookName === 'Notification' ? str(payload.notification_type) : undefined
  return { ts, kind, ...(sessionId ? { sessionId } : {}), ...(reason ? { reason } : {}) }
}


/** How many background-agent markers (<slot>.bg.*) this slot has in `dir`; a failed listing counts as 0.
 * @param {string} dir @param {string} slotId @returns {number} */
function countBackground(dir, slotId) {
  try { return readdirSync(dir).filter((n) => n.startsWith(`${slotId}.bg.`)).length } catch { return 0 }
}

/**
 * Polite pause: when <home>/slots/<slot>.pause-request.json exists, PostToolUse / UserPromptSubmit return its text for
 * the agent and log `delivered` once per batch; Stop logs the agent's last message as `stop`.
 * @param {string} home @param {string} slotId @param {string} hookName @param {Payload} payload @param {string} ts
 * @returns {string | undefined} the text to hand to the agent */
export function pauseStep(home, slotId, hookName, payload, ts) {
  if (str(payload.agent_id)) return
  const dir = join(home, 'slots')
  /** @type {{ batchId?: unknown, text?: unknown } | undefined} */
  let req
  try { req = JSON.parse(readFileSync(join(dir, `${slotId}.pause-request.json`), 'utf8')) } catch { return }
  const batchId = str(req?.batchId)
  if (!batchId) return
  const report = join(dir, `${slotId}.pause.jsonl`)
  if (hookName === 'Stop') {
    const background = countBackground(dir, slotId)
    appendFileSync(report, JSON.stringify({ ts, batchId, kind: 'stop', text: str(payload.last_assistant_message) ?? '', ...(background > 0 ? { background } : {}) }) + '\n')
    return
  }
  if (hookName !== 'PostToolUse' && hookName !== 'UserPromptSubmit') return
  const text = str(req?.text)
  if (!text) return
  let seen = ''
  try { seen = readFileSync(report, 'utf8') } catch { /* no report yet */ }
  if (seen.includes(`"batchId":${JSON.stringify(batchId)},"kind":"delivered"`)) return
  appendFileSync(report, JSON.stringify({ ts, batchId, kind: 'delivered' }) + '\n')
  return text
}

/**
 * Notices tetherd left for this agent (<home>/slots/<slot>.notices.jsonl, one `{ts, text}` per line): on PostToolUse /
 * UserPromptSubmit of the main agent (never a subagent's), the file is taken whole (renamed to a name of this run, so
 * a line tetherd appends meanwhile starts a new file), read and deleted; the texts come back one per line.
 * @param {string} home @param {string} slotId @param {string} hookName @param {Payload} payload
 * @returns {string | undefined} */
export function noticesStep(home, slotId, hookName, payload) {
  if (str(payload.agent_id)) return
  if (hookName !== 'PostToolUse' && hookName !== 'UserPromptSubmit') return
  const path = join(home, 'slots', `${slotId}.notices.jsonl`)
  const taken = `${path}.${process.pid}.taking`
  try { renameSync(path, taken) } catch { return } // none pending, or tetherd is writing: the next step takes it
  let raw = ''
  try { raw = readFileSync(taken, 'utf8') } finally { try { unlinkSync(taken) } catch { /* gone */ } }
  /** @type {string[]} */
  const texts = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try { const t = str(JSON.parse(line)?.text); if (t) texts.push(t) } catch { /* a torn line */ }
  }
  return texts.length ? texts.join('\n') : undefined
}

/**
 * Background work: SubagentStart leaves a marker <home>/slots/<slot>.bg.<agentId>, SubagentStop removes it, SessionStart
 * removes them all (a new or resumed session owns none). tetherd counts the markers: while any is there, a Stop does not
 * mean "stopped", the agent is waiting for its subagents. Foreground subagents pass through too; they end before the turn does.
 * A subagent stopped by the TaskStop tool dies without its SubagentStop: the PostToolUse of that tool comes here as
 * `SubagentKill` and removes the marker named by `tool_input.task_id` (a shell task's id matches no marker).
 * Returns true when the hook was one of these.
 * @param {string} home @param {string} slotId @param {string} hookName @param {Payload} payload @returns {boolean} */
export function backgroundStep(home, slotId, hookName, payload) {
  if (hookName !== 'SubagentStart' && hookName !== 'SubagentStop' && hookName !== 'SubagentKill' && hookName !== 'SessionStart') return false
  const dir = join(home, 'slots')
  if (hookName === 'SessionStart') {
    try { for (const n of readdirSync(dir)) if (n.startsWith(`${slotId}.bg.`)) { try { unlinkSync(join(dir, n)) } catch { /* gone */ } } } catch { /* no dir */ }
    return false // SessionStart still reports the session
  }
  const input = hookName === 'SubagentKill' && payload.tool_input && typeof payload.tool_input === 'object' ? /** @type {Record<string, unknown>} */ (payload.tool_input) : undefined
  const id = (str(hookName === 'SubagentKill' ? input?.task_id : payload.agent_id) ?? '').replace(/[^A-Za-z0-9_-]/g, '')
  if (!id) return true
  const path = join(dir, `${slotId}.bg.${id}`)
  if (hookName === 'SubagentStart') { mkdirSync(dir, { recursive: true }); writeFileSync(path, '') }
  else { try { unlinkSync(path) } catch { /* never started here */ } }
  return true
}

// ---- background commands -----------------------------------------------------------------------------------------------
// One marker per shell task sent to the background, `<slot>.work.<taskId>.json`:
// { v, id, kind: 'command', title, since, output?, sessionId?, end?: { at, how, code? } }. tetherd reads them.
// The command line is never stored nor logged: it may carry a secret.

const WORK_ENDED_KEPT = 5
const WORK_TITLE_MAX = 120
const WORK_DEFAULT_TITLE = 'comando de fundo'
/** The statuses of a task notification and how each one ends a marker. */
const WORK_HOW = new Map([['completed', 'completed'], ['failed', 'failed'], ['killed', 'killed'], ['stopped', 'killed']])

/** @typedef {{ id: string, since: string, end?: { at: string, how: string, code?: number } } & Payload} Work */

/** @param {unknown} v @returns {Payload} */
const obj = (v) => (v && typeof v === 'object' ? /** @type {Payload} */ (v) : {})

/** @param {unknown} v @returns {string} a task id safe for a file name; '' when nothing is left */
const taskId = (v) => (str(v) ?? '').replace(/[^A-Za-z0-9_-]/g, '')

/** The description on one line, capped. Claude may describe a task by its own command line: that one is not used.
 * @param {unknown} description @param {unknown} command @returns {string} */
function workTitle(description, command) {
  const flat = (/** @type {unknown} */ v) => (str(v) ?? '').replace(/\s+/g, ' ').trim()
  const title = flat(description)
  const stem = title.replace(/(\u2026|\.\.\.)$/, '')
  if (!title || (stem && flat(command).startsWith(stem))) return WORK_DEFAULT_TITLE
  return [...title].slice(0, WORK_TITLE_MAX).join('')
}

/** @param {string} dir @param {string} slotId @param {string} id */
const workPath = (dir, slotId, id) => join(dir, `${slotId}.work.${id}.json`)

/** @param {string} path @returns {Work | undefined} */
function readWork(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined }
}

/** Replaced whole (temp + rename); the temp name does not end in .json, so it is never read as a marker.
 * @param {string} path @param {object} work */
function writeWork(path, work) {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(work))
  renameSync(tmp, path)
}

/** @param {string} dir @param {string} slotId @returns {string[]} the paths of the slot's markers */
function workFiles(dir, slotId) {
  try {
    return readdirSync(dir).filter((n) => n.startsWith(`${slotId}.work.`) && n.endsWith('.json')).map((n) => join(dir, n))
  } catch {
    return []
  }
}

/** Ends a marker that is open, or whose end is not known; false when there is none to end.
 * @param {string} path @param {string} at @param {string} how @param {number} [code] @returns {boolean} */
function endWork(path, at, how, code) {
  const work = readWork(path)
  if (!work || (work.end && work.end.how !== 'unknown')) return false
  writeWork(path, { ...work, end: code === undefined ? { at, how } : { at, how, code } })
  return true
}

/** Drops the ended markers beyond the newest WORK_ENDED_KEPT. @param {string} dir @param {string} slotId */
function pruneWork(dir, slotId) {
  const ended = workFiles(dir, slotId).flatMap((path) => {
    const at = readWork(path)?.end?.at
    return at ? [{ path, at }] : []
  })
  ended.sort((a, b) => b.at.localeCompare(a.at))
  for (const { path } of ended.slice(WORK_ENDED_KEPT)) drop(path)
}

/**
 * Keeps the markers of background commands: `WorkStart` (a Bash/PowerShell result with `backgroundTaskId`) opens one; the
 * main agent's Stop reconciles them with `background_tasks` (absent in older versions: nothing changes); a task
 * notification in the prompt and TaskStop (`SubagentKill`) end them; a new or resumed session owns none.
 * @param {string} home @param {string} slotId @param {string} hookName @param {Payload} payload @param {string} ts
 */
export function workStep(home, slotId, hookName, payload, ts) {
  const dir = join(home, 'slots')
  const sessionId = str(payload.session_id)
  /** @param {string} id @param {string} title @param {string} [output] */
  const open = (id, title, output) => {
    mkdirSync(dir, { recursive: true })
    const path = workPath(dir, slotId, id)
    const before = readWork(path)
    if (before?.end) return
    writeWork(path, { v: 1, id, kind: 'command', title, since: before?.since ?? ts, ...(output ? { output } : {}), ...(sessionId ? { sessionId } : {}) })
  }
  let ended = false
  if (hookName === 'SessionStart') {
    if (payload.source === 'startup' || payload.source === 'resume') for (const path of workFiles(dir, slotId)) drop(path)
  } else if (hookName === 'WorkStart') {
    const response = obj(payload.tool_response)
    const input = obj(payload.tool_input)
    const id = taskId(response.backgroundTaskId)
    if (id) open(id, workTitle(input.description, input.command), str(response.backgroundOutputPath))
  } else if (hookName === 'Stop' && !str(payload.agent_id) && Array.isArray(payload.background_tasks)) {
    const tasks = payload.background_tasks.map(obj)
    const listed = new Set(tasks.map((t) => taskId(t.id)))
    for (const t of tasks) {
      const id = taskId(t.id)
      if (t.type === 'shell' && id && !existsSync(workPath(dir, slotId, id))) open(id, workTitle(t.description, t.command))
    }
    for (const path of workFiles(dir, slotId)) {
      const work = readWork(path)
      if (work && !work.end && !listed.has(work.id)) ended = endWork(path, ts, 'unknown') || ended
    }
  } else if (hookName === 'UserPromptSubmit') {
    for (const [, block = ''] of (str(payload.prompt) ?? '').matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
      const id = taskId(/<task-id>([^<]*)<\/task-id>/.exec(block)?.[1])
      const how = WORK_HOW.get(/<status>([^<]*)<\/status>/.exec(block)?.[1]?.trim() ?? '')
      if (!id || !how) continue
      // The summary repeats the description, so the last mention of a code is Claude's own.
      const code = [...(/<summary>([\s\S]*?)<\/summary>/.exec(block)?.[1] ?? '').matchAll(/exit code (-?\d+)/g)].at(-1)?.[1]
      ended = endWork(workPath(dir, slotId, id), ts, how, code === undefined ? undefined : Number(code)) || ended
    }
  } else if (hookName === 'SubagentKill') {
    const id = taskId(obj(payload.tool_input).task_id)
    if (id) ended = endWork(workPath(dir, slotId, id), ts, 'killed')
  }
  if (ended) pruneWork(dir, slotId)
}

/**
 * The last answer of the main agent: on Stop, `<home>/slots/<slot>.answer.json` = `{ ts, sessionId?, text, from }`, replaced whole
 * each turn (temp + rename). A subagent's Stop (`agent_id`) and a Stop without text write nothing. Never throws: a failed write is swallowed.
 * @param {string} home @param {string} slotId @param {string} hookName @param {Payload} payload @param {string} ts
 * @returns {boolean} true when the file was written */
export function answerStep(home, slotId, hookName, payload, ts) {
  if (hookName !== 'Stop' || str(payload.agent_id)) return false
  const text = str(payload.last_assistant_message)
  if (!text) return false
  try {
    const sessionId = str(payload.session_id)
    const dir = join(home, 'slots')
    mkdirSync(dir, { recursive: true })
    const path = join(dir, `${slotId}.answer.json`)
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(sessionId ? { ts, sessionId, text, from: 'claude-stop' } : { ts, text, from: 'claude-stop' }))
    renameSync(tmp, path)
    return true
  } catch {
    return false
  }
}

/** Why tether refuses in the person's place (the first sentence is generic: the payload does not say what Claude judged dangerous). */
export const DENY_MESSAGE =
  'Recusado pelo tether no lugar da pessoa: este pedido de permissão ficaria esperando alguém responder. ' +
  'Não reescreva o mesmo comando de outro jeito. Repense o passo na direção da segurança: por que isto precisava ser feito? ' +
  'Na dúvida, deixe como está e relate.'

/** The tools that ask the person something: never refused in her place. */
const ASKS_THE_PERSON = new Set(['AskUserQuestion', 'ExitPlanMode'])

/** The reason of a refusal in tether.log: a fixed text, never a word of the payload. */
const DENY_REASON = "bypass mode, refused in the person's place"
const LOG_NAME_MAX = 120

/** A name of the payload as one capped word of a log line. @param {unknown} v @returns {string | undefined} */
const logName = (v) => str(v)?.slice(0, LOG_NAME_MAX).replace(/[^\w.:@/-]+/g, '_')

/** The size of what was asked: the command's length, else the input's as JSON ('?' when it cannot be measured).
 * @param {unknown} input @returns {number | '?'} */
function inputChars(input) {
  const command = obj(input).command
  if (typeof command === 'string') return command.length
  try { return JSON.stringify(input)?.length ?? 0 } catch { return '?' } // nested too deep
}

/**
 * PermissionRequest: in bypass mode only (`permission_mode === 'bypassPermissions'`), answers deny on the person's behalf (no
 * `interrupt`, so the model keeps going with the message). In any other mode (default, acceptEdits, plan, absent) it writes
 * nothing and the normal card reaches the person.
 * Returns the stdout JSON, and a one-line trace for tether.log: tool, agent, size and reason.
 * Nothing of `tool_input` goes there (command, path, content): it may carry a secret.
 * @param {Payload} payload @returns {{ out: string, trace: string } | undefined}
 */
export function permissionStep(payload) {
  if (payload.permission_mode !== 'bypassPermissions' || ASKS_THE_PERSON.has(str(payload.tool_name) ?? '')) return undefined
  const agentId = logName(payload.agent_id)
  const trace = `denied permission prompt: tool=${logName(payload.tool_name) ?? '?'} agent=${logName(payload.agent_type) ?? 'main'}${agentId ? `/${agentId}` : ''} chars=${inputChars(payload.tool_input)} reason=${DENY_REASON}`
  const out = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: DENY_MESSAGE } } })
  return { out, trace }
}

// ---- the questions of AskUserQuestion and the plan of ExitPlanMode, answered by the hook -----------------------------
// The terminal's dialog stays open while the hook waits, and the first answer wins. `<slot>.ask.<id>.json` carries the
// questions (or the plan) to tetherd; `<slot>.ask.<id>.answer.json` brings the answer back. A removed ask file ends the
// wait. A plan takes one answer, a request for changes; approving it is the terminal's dialog's alone.

const ASK_POLL_MS = 150
const ASK_MAX_MS = 12 * 60 * 60 * 1000
const PLAN_MAX_BYTES = 64 * 1024

/** The plan of an ExitPlanMode payload, capped; undefined when it is another tool or carries none (the input may be `{}`).
 * @param {Payload} payload @returns {string | undefined} */
function planOf(payload) {
  if (payload.tool_name !== 'ExitPlanMode') return undefined
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? /** @type {Payload} */ (payload.tool_input) : undefined
  const plan = str(input?.plan)
  if (!plan) return undefined
  // A cut in the middle of a char leaves a replacement mark, which goes too.
  return Buffer.byteLength(plan) <= PLAN_MAX_BYTES ? plan : Buffer.from(plan).subarray(0, PLAN_MAX_BYTES).toString().replace(/\uFFFD+$/, '')
}

/** The `questions` of an AskUserQuestion payload; undefined when it is another tool or they are not a valid non-empty list.
 * @param {Payload} payload @returns {unknown[] | undefined} */
function questionsOf(payload) {
  if (payload.tool_name !== 'AskUserQuestion') return undefined
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? /** @type {Payload} */ (payload.tool_input) : undefined
  const list = input?.questions
  if (!Array.isArray(list) || list.length === 0) return undefined
  return list.every((q) => q && typeof q === 'object' && str(q.question) && Array.isArray(q.options)) ? list : undefined
}

/** Removes the slot's ask files: all of them, or only those `which` picks. Answer files are the writer's to remove.
 * @param {string} home @param {string} slotId @param {(file: Payload) => boolean} [which] */
function endAsks(home, slotId, which) {
  const dir = join(home, 'slots')
  const prefix = `${slotId}.ask.`
  /** @type {string[]} */
  let names = []
  try { names = readdirSync(dir) } catch { return }
  for (const name of names) {
    if (!name.startsWith(prefix) || !/^[a-z0-9]+\.json$/.test(name.slice(prefix.length))) continue
    try {
      if (which && !which(JSON.parse(readFileSync(join(dir, name), 'utf8')))) continue
      unlinkSync(join(dir, name))
    } catch { /* gone */ }
  }
}

/** @param {string} path */
const drop = (path) => { try { unlinkSync(path) } catch { /* gone */ } }

/** @param {Payload} file @returns {boolean} */
const isPlanFile = (file) => typeof file.plan === 'string'

/** The decision that takes the answer file's words to the dialog; undefined when they are not an answer to what was asked.
 * @param {unknown[] | undefined} questions @param {string} raw @returns {Payload | undefined} */
function decisionOf(questions, raw) {
  const answer = JSON.parse(raw)
  if (!questions) {
    const changes = str(answer.changes)
    return changes ? { behavior: 'deny', message: `The user wants changes to the plan before approving it: ${changes}` } : undefined
  }
  const answers = answer.answers
  if (!answers || typeof answers !== 'object' || !Object.values(answers).every((a) => typeof a === 'string')) return undefined
  return { behavior: 'allow', updatedInput: { questions, answers } }
}

/**
 * `Ask` (PermissionRequest of AskUserQuestion or ExitPlanMode, the `claude` agent only): leaves the questions or the plan and
 * waits for the answer; with one, prints the decision that closes the dialog. Ends silently when the ask file is removed or
 * after ASK_MAX_MS. A new plan ends the waits of the older ones: a dialog left by Esc, or answered with words typed in the
 * terminal, fires no hook.
 * @param {string} stdin @returns {Promise<void>} */
async function askStep(stdin) {
  const slotId = process.env.TETHER_SLOT_ID
  if (!slotId || agentOf() !== 'claude') return
  const payload = /** @type {Payload} */ (JSON.parse(stdin))
  const questions = questionsOf(payload)
  const plan = questions ? undefined : planOf(payload)
  if (!questions && plan === undefined) return
  const home = tetherHome()
  const dir = join(home, 'slots')
  mkdirSync(dir, { recursive: true })
  if (plan !== undefined) endAsks(home, slotId, isPlanFile)
  const id = Math.random().toString(36).slice(2, 12) || 'a'
  const path = join(dir, `${slotId}.ask.${id}.json`)
  const answerPath = join(dir, `${slotId}.ask.${id}.answer.json`)
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify({ id, ts: new Date().toISOString(), pid: process.pid, sessionId: str(payload.session_id), ...(questions ? { questions } : { plan }) }))
  renameSync(tmp, path)
  const end = Date.now() + ASK_MAX_MS
  try {
    while (Date.now() < end) {
      if (!existsSync(path)) return
      let raw
      try { raw = readFileSync(answerPath, 'utf8') } catch { /* not yet */ }
      if (raw !== undefined) {
        const decision = decisionOf(questions, raw)
        if (!decision) return
        const out = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } })
        await new Promise((done) => process.stdout.write(out, () => done(undefined)))
        // The answer goes first: whoever waits for the ask file to go reads an answer still there as one not taken.
        drop(answerPath)
        return
      }
      await new Promise((r) => setTimeout(r, ASK_POLL_MS))
    }
  } finally {
    drop(path)
  }
}

/** @param {string} stdin */
function record(stdin) {
  const home = tetherHome()
  try {
    const slotId = process.env.TETHER_SLOT_ID
    if (!slotId) return // not launched by tether: nothing to do
    /** @type {Payload} */
    let payload
    try {
      /** @type {unknown} */
      const parsed = JSON.parse(stdin)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
      payload = /** @type {Payload} */ (parsed)
    } catch (e) {
      // A payload with a command is not quoted: neither the text nor the parser's message, which repeats a piece of it.
      const quoted = stdin.includes('"command"') ? '' : ` (${/** @type {Error} */ (e).message}): ${stdin.slice(0, 200)}`
      log(home, `slot ${slotId}: bad stdin${quoted}`)
      return
    }
    const hookName = process.argv[2] ?? str(payload.hook_event_name) ?? ''
    const ts = new Date().toISOString()
    if (hookName === 'AskDone') {
      // The plan's input here is not the one asked about: any plan wait of the slot is over.
      if (payload.tool_name === 'ExitPlanMode') endAsks(home, slotId, isPlanFile)
      const questions = questionsOf(payload)
      const same = questions && JSON.stringify(questions)
      if (same) endAsks(home, slotId, (file) => JSON.stringify(file.questions) === same)
      return
    }
    // A new turn, a finished one or another session: no question of before is open (an Esc in the dialog fires no hook).
    if (hookName === 'UserPromptSubmit' || hookName === 'SessionStart' || hookName === 'SessionEnd' || (hookName === 'Stop' && !str(payload.agent_id))) endAsks(home, slotId)
    // A plan's dialog holds the main turn, so a tool it finished means that dialog is closed (Esc and words typed in the
    // terminal fire no hook of their own), and the plan is written again before it is asked again.
    if (hookName === 'PostToolUse' && !str(payload.agent_id)) endAsks(home, slotId, isPlanFile)
    if (hookName === 'PermissionRequest') {
      const denial = permissionStep(payload)
      if (denial) {
        process.stdout.write(denial.out)
        log(home, `slot ${slotId}: ${denial.trace}`)
      }
      return
    }
    // Everything for the agent goes out as ONE JSON on stdout: notices first, the pause request last (it asks to stop).
    /** @type {string[]} */
    const parts = []
    try { const n = noticesStep(home, slotId, hookName, payload); if (n) parts.push(n) } catch (e) { log(home, `notices: ${/** @type {Error} */ (e).message}`) }
    try { const p = pauseStep(home, slotId, hookName, payload, ts); if (p) parts.push(p) } catch (e) { log(home, `pause: ${/** @type {Error} */ (e).message}`) }
    if (parts.length) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: hookName, additionalContext: parts.join('\n\n') } }))
    if (hookName === 'PostToolUse') return
    // Before the reports below: whoever reacts to them finds the markers up to date.
    try { workStep(home, slotId, hookName, payload, ts) } catch (e) { log(home, `work: ${/** @type {Error} */ (e).message}`) }
    if (hookName === 'WorkStart') return
    try { if (backgroundStep(home, slotId, hookName, payload)) return } catch (e) { log(home, `background: ${/** @type {Error} */ (e).message}`) }
    answerStep(home, slotId, hookName, payload, ts) // before the attention report: whoever reacts to 'done' finds the answer
    const attention = toAttention(hookName, payload, ts)
    if (attention) {
      const dir = join(home, 'slots')
      mkdirSync(dir, { recursive: true })
      const path = join(dir, `${slotId}.attention`)
      const tmp = `${path}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(attention))
      renameSync(tmp, path)
      return
    }
    const ev = toEvent(hookName, payload, slotId, ts, agentOf())
    if (!ev) {
      log(home, `slot ${slotId}: ignored hook ${JSON.stringify(hookName)}`)
      return
    }
    const dir = join(home, 'slots')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, `${slotId}.jsonl`), JSON.stringify(ev) + '\n')
  } catch (e) {
    log(home, `error: ${/** @type {Error | undefined} */ (e)?.stack ?? String(e)}`)
  }
}

function main() {
  process.exitCode = 0
  process.on('uncaughtException', () => process.exit(0))
  process.on('unhandledRejection', () => process.exit(0))
  let data = ''
  let done = false
  const finish = () => {
    if (done) return
    done = true
    clearTimeout(timer)
    if (process.argv[2] === 'Ask') { void askStep(data).catch(() => {}).then(() => process.exit(0)); return }
    record(data)
    process.exit(0)
  }
  // Safety net: a stdin that never ends (TTY, odd host) must not hang Claude.
  const timer = setTimeout(finish, 3000)
  try {
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (/** @type {string} */ c) => { data += c })
    process.stdin.on('end', finish)
    process.stdin.on('error', finish)
    process.stdin.on('close', finish)
  } catch {
    finish()
  }
}

// Only run when executed directly, so tests can import toEvent().
const entry = process.argv[1]
if (entry && /claude-hook\.mjs$/i.test(entry)) main()
