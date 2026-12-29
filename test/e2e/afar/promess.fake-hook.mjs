// Test-only: loaded by NODE_OPTIONS into the processes of a throwaway house (promess.house.ts); it acts in its tetherd alone.
// 500 agents with no LLM and no process: `node-pty` becomes an in-memory terminal that draws the engine's screen (in a turn,
// stopped, at the prompt), the daemon keeps them working by the same attention calls its hooks make, and while
// <home>/promess-hold exists the portal's secondary requests are answered 60 s late.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire, register, syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'

const PTY = `
let seq = 0
export function spawn(_file, _args, opts) {
  const data = new Set(), exit = new Set()
  let gone = false
  const emit = s => { if (!gone) for (const f of [...data]) f(s) }
  const end = () => { if (gone) return; gone = true; setImmediate(() => { for (const f of [...exit]) f({ exitCode: 0 }) }) }
  const on = set => f => { set.add(f); return { dispose: () => set.delete(f) } }
  // The rows Claude Code draws, as the tether reads them (extensions/conductor-claude/screen.ts).
  const screen = (mode, seconds) => {
    const rule = '─'.repeat(t.cols)
    const above = mode === 'busy' ? '✻ Calculating… (' + seconds + 's · ↓ 10 tokens)' : mode === 'interrupted' ? '  ⎿  Interrupted · What should Claude do instead?' : '● pronto'
    return '\\x1b[2J\\x1b[H' + [above, '', rule, '❯\\u00a0', rule, mode === 'busy' ? '  esc to interrupt' : '  ? for shortcuts'].join('\\r\\n')
  }
  const t = {
    // Far above anything Windows hands out: no kill by this pid can ever reach a real process.
    pid: 900000000 + 4 * ++seq, cols: opts?.cols ?? 80, rows: opts?.rows ?? 24, process: 'fake',
    onData: on(data), onExit: on(exit), mode: 'idle',
    show(mode, seconds = 3) { t.mode = mode; emit(screen(mode, seconds)) },
    write: s => {
      if (s.includes('exit\\r')) return end()
      const got = (globalThis.__promessEsc ??= new Map()), stopped = (globalThis.__promessStopped ??= new Set())
      if (s === '\\x1b') {
        got.set(t.pid, (got.get(t.pid) ?? 0) + 1)
        // One that ignores Esc goes on drawing its turn.
        if (globalThis.__promessIgnore?.has(t.pid)) return
        stopped.add(t.pid)
        setImmediate(() => t.show('interrupted'))
      } else if (s.includes('\\r')) stopped.delete(t.pid)
    },
    resize: (c, r) => { t.cols = c; t.rows = r; if (t.mode !== 'idle') t.show(t.mode) }, kill: end, pause() {}, resume() {}, clear() {},
  }
  ;(globalThis.__promessPtys ??= new Map()).set(t.pid, t)
  setTimeout(() => t.show(t.mode), 30)
  return t
}
export default { spawn }
`

// In the portal of the test house: its pid, for the run to take it down mid-act, and a clock the run can move forward
// (<home>/promess-clock, ms) so a lock for lack of use comes without waiting for it.
if (/[\\/]src[\\/]remoted[\\/]main\.ts$/.test(process.argv[1] ?? '') && process.env.TETHER_HOME) {
  const dir = process.env.TETHER_HOME, real = Date.now.bind(Date)
  let ahead = 0
  Date.now = () => real() + ahead
  setInterval(() => { try { ahead = Number(readFileSync(join(dir, 'promess-clock'), 'utf8')) || 0 } catch { /* not moved */ } }, 300).unref()
  writeFileSync(join(dir, 'promess-portal.pid'), String(process.pid))
}

const daemon = /[\\/]src[\\/]daemon[\\/]main\.ts$/.test(process.argv[1] ?? '')
if (daemon) {
  register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(s, c, next) { return s === 'node-pty' ? { url: 'promess:pty', shortCircuit: true } : next(s, c) }
export async function load(url, context, next) {
  if (url === 'promess:pty') return { format: 'module', shortCircuit: true, source: ${JSON.stringify(PTY)} }
  const r = await next(url, context)
  if (url.endsWith('/src/daemon/server.ts')) return { ...r, source: String(r.source) + '\\n;globalThis.__promessDaemon?.(DaemonImpl)\\n' }
  return r
}`))

  const home = process.env.TETHER_HOME
  const TICK = Number(process.env.PROMESS_TICK_MS) || 250
  const HOLD_MS = 60_000
  const say = m => appendFileSync(join(home, 'promess-hook.log'), `${new Date().toISOString()} ${m}\n`)
  // The portal is spawned with a filtered environment that drops NODE_OPTIONS: handed to it here, so it loads this file too.
  const cp = createRequire(import.meta.url)('node:child_process'), spawn = cp.spawn
  cp.spawn = (cmd, args, opts) => spawn(cmd, args, Array.isArray(args) && /[\\/]remoted[\\/]main\.ts$/.test(String(args[0])) ? { ...opts, env: { ...opts.env, NODE_OPTIONS: process.env.NODE_OPTIONS } } : opts)
  syncBuiltinESMExports()

  /** What is not the screen's own work: the gauges, the lists of the side, the counts of what is not open. */
  const secondary = r => ['proc-list', 'proc-memory', 'proc-problems', 'proc-resources', 'context', 'habits', 'sessions-summary', 'sessions-query', 'pause-get'].includes(r.t)
    || (r.t === 'ext-request' && /^(regency\/tree\.read|channels\/(marks|asks|members|pins)|efforts\/(list|labels|code_many)|boards\/list|context\/|regency\/shot)/.test(`${r.ext}/${r.name}`))

  globalThis.__promessDaemon = C => {
    const { listen, handle } = C.prototype
    // No agent here says it started, so the queue of starts would never move.
    C.prototype.startingCount = () => 0
    // Nor is there a command to plan: the adapter's own work (files per launch) would only slow the seed.
    C.prototype.planFor = async slot => ({ command: 'claude', args: [], cwd: slot.meta.cwd, env: {} })
    C.prototype.handle = async function (client, req, sight) {
      if (client.kind === 'remote' && secondary(req) && existsSync(join(home, 'promess-hold'))) {
        say(`held ${req.t === 'ext-request' ? `${req.ext}/${req.name}` : req.t}`)
        await new Promise(r => setTimeout(r, HOLD_MS).unref())
      }
      if (client.kind === 'remote' && req.t === 'ext-request' && `${req.ext}/${req.name}` === 'for-agents/direct.interrupt') say(`interrupt ${req.args?.slot}`)
      // An act that takes long, so the portal can be taken down while it is on its way.
      if (client.kind === 'remote' && req.t === 'ext-request' && `${req.ext}/${req.name}` === 'channels/say' && existsSync(join(home, 'promess-slow-act'))) await new Promise(r => setTimeout(r, 6_000))
      return handle.call(this, client, req, sight)
    }
    C.prototype.listen = async function (...a) {
      const out = await listen.apply(this, a)
      start(this)
      return out
    }
  }

  function start(d) {
    // A seat that says `promess` speaks as its own pane (the channel lines of the activity, and the reports of a stop).
    const proves = d.door.proves?.bind(d.door)
    d.door.proves = (slotId, key) => key === 'promess' || proves?.(slotId, key) === true
    let waiting = new Set(), agents = [], n = 0, roles = { target: undefined, ignore: [] }
    const term = slot => globalThis.__promessPtys?.get(slot?.pty?.pid)
    const stopped = slot => globalThis.__promessStopped?.has(slot?.pty?.pid) === true
    /** The screen follows the turn the daemon holds; a stopped one keeps what it drew at the Esc. */
    const draw = slot => {
      const t = term(slot), mode = slot.attention.turn === 'busy' ? 'busy' : 'idle'
      if (t && !stopped(slot) && t.mode !== mode) t.show(mode)
    }
    const sweep = () => {
      try { waiting = new Set(JSON.parse(readFileSync(join(home, 'promess-waiting.json'), 'utf8'))) } catch { /* not written yet */ }
      agents = []
      // Who is stopped alone and who ignores Esc, as the run asks: <home>/promess-roles.json.
      try { roles = JSON.parse(readFileSync(join(home, 'promess-roles.json'), 'utf8')) } catch { /* not asked yet */ }
      // The one the run gave a conversation: no agent here reports a session, so it is bound as its hook would bind it.
      let talks
      try { talks = JSON.parse(readFileSync(join(home, 'promess-direct'), 'utf8')) } catch { /* not asked yet */ }
      for (const slot of d.slotMap.values()) {
        if (slot.meta.agent !== 'claude' || !slot.pty || slot.pty.exit) continue
        const id = slot.meta.slotId, ignores = roles.ignore.includes(id)
        if (ignores) (globalThis.__promessIgnore ??= new Set()).add(slot.pty.pid)
        let moved = false
        if (slot.status === 'starting') { slot.status = 'running'; moved = true }
        if (talks?.slotId === id && slot.binding?.sessionId !== talks.sessionId) {
          slot.binding = { slotId: talks.slotId, agent: 'claude', sessionId: talks.sessionId, cwd: slot.meta.cwd, since: new Date().toISOString(), confirmed: true, ended: false }
          moved = true
        }
        if (waiting.has(id)) moved = slot.attention.hook('waiting', 'permission_prompt') || moved
        // The one to be stopped alone and those that ignore are kept in a turn until a stop takes them.
        else if (ignores || id === roles.target) {
          if (!stopped(slot) && !d.pauseHolds(id) && slot.attention.turn !== 'busy') moved = slot.attention.hook('start') || moved
          if (slot.attention.turn === 'busy') draw(slot)
        } else agents.push(slot)
        if (moved) d.broadcastState(slot)
      }
    }
    setInterval(sweep, 1_000).unref()
    // What reached each agent, whether it really stopped and what the daemon holds of it: <home>/promess-agents.json.
    const of = slot => slot && { turn: slot.attention.turn, esc: globalThis.__promessEsc?.get(slot.pty?.pid) ?? 0, stopped: stopped(slot), screen: term(slot)?.mode }
    setInterval(() => {
      if (!roles.target && !d.batch) return
      const entries = (d.batch?.entries ?? []).map(e => ({ id: e.slotId, state: e.state, interrupted: e.interruptedAt !== undefined, ...of(d.slotMap.get(e.slotId)) }))
      const one = Object.fromEntries([roles.target, ...roles.ignore].filter(Boolean).map(id => [id, of(d.slotMap.get(id))]))
      // Every agent in a turn that the stop has no entry for: a stop of everybody owes the person each of them too.
      const inStop = new Set((d.batch?.entries ?? []).map(e => e.slotId))
      const others = !d.batch ? [] : [...d.slotMap.values()].filter(s => s.meta.agent === 'claude' && s.pty && !s.pty.exit && !inStop.has(s.meta.slotId) && s.attention.turn === 'busy')
        .map(s => ({ id: s.meta.slotId, ...of(s), since: s.attention.busySince, waiting: waiting.has(s.meta.slotId), afterOrder: Date.parse(s.attention.busySince) > Date.parse(d.batch.createdAt) }))
      writeFileSync(join(home, 'promess-agents.json'), JSON.stringify({ at: Date.now(), one, entries, others }))
    }, 1_000).unref()
    setInterval(() => {
      const slot = agents[Math.floor(Math.random() * agents.length)]
      // Who a stop holds stays stopped: working again, the daemon's pause guard would interrupt it over and over.
      if (!slot || !slot.pty || slot.pty.exit || stopped(slot) || d.pauseHolds(slot.meta.slotId)) return
      try {
        const busy = slot.attention.turn === 'busy'
        if (slot.attention.hook(busy ? 'done' : 'start')) d.broadcastState(slot)
        draw(slot)
        // Output that keeps coming: a few turns repaint their clock.
        if (++n % 4 === 0) for (const s of agents.slice(n % 400, (n % 400) + 5)) if (s.attention.turn === 'busy' && !stopped(s)) term(s)?.show('busy', n % 60)
      } catch (e) { say(`activity: ${e.message}`) }
    }, TICK).unref()
    say('activity on')
  }
}
