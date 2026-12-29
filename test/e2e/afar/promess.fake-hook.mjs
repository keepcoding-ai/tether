// Test-only: loaded by NODE_OPTIONS into the processes of a throwaway house (promess.house.ts); it acts in its tetherd alone.
// 500 agents with no LLM and no process: `node-pty` becomes an in-memory terminal, the daemon keeps them working by the same
// attention calls its hooks make, and while <home>/promess-hold exists the portal's secondary requests are answered 60 s late.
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
  const t = {
    // Far above anything Windows hands out: no kill by this pid can ever reach a real process.
    pid: 900000000 + 4 * ++seq, cols: opts?.cols ?? 80, rows: opts?.rows ?? 24, process: 'fake',
    onData: on(data), onExit: on(exit),
    write: s => {
      if (s.includes('exit\\r')) return end()
      // Like the engine it stands for: Esc ends the turn, and it stays stopped until a line is sent to it.
      const esc = (globalThis.__promessEsc ??= new Map())
      if (s === '\\x1b') esc.set(t.pid, (esc.get(t.pid) ?? 0) + 1)
      else if (s.includes('\\r')) esc.delete(t.pid)
      setImmediate(() => emit(s.replace(/\\r/g, '\\r\\n')))
    },
    resize: (c, r) => { t.cols = c; t.rows = r }, kill: end, pause() {}, resume() {}, clear() {}, say: emit,
  }
  ;(globalThis.__promessPtys ??= new Set()).add(t)
  setTimeout(() => emit('agente simulado pronto\\r\\n> '), 30)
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
  /** What is not the screen's own work: the gauges, the lists of the side, the counts of what is not open. */
  // The portal is spawned with a filtered environment that drops NODE_OPTIONS: handed to it here, so it loads this file too.
  const cp = createRequire(import.meta.url)('node:child_process'), spawn = cp.spawn
  cp.spawn = (cmd, args, opts) => spawn(cmd, args, Array.isArray(args) && /[\\/]remoted[\\/]main\.ts$/.test(String(args[0])) ? { ...opts, env: { ...opts.env, NODE_OPTIONS: process.env.NODE_OPTIONS } } : opts)
  syncBuiltinESMExports()

  const secondary = r => ['proc-list','proc-memory', 'proc-problems', 'proc-resources', 'context', 'habits', 'sessions-summary', 'sessions-query', 'pause-get'].includes(r.t)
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
    // A seat that says `promess` speaks as its own pane (the channel lines of the activity).
    const proves = d.door.proves?.bind(d.door)
    d.door.proves = (slotId, key) => key === 'promess' || proves?.(slotId, key) === true
    let waiting = new Set(), agents = [], n = 0, target
    const interrupted = slot => globalThis.__promessEsc?.has(slot.pty?.pid) === true
    const sweep = () => {
      try { waiting = new Set(JSON.parse(readFileSync(join(home, 'promess-waiting.json'), 'utf8'))) } catch { /* not written yet */ }
      agents = []
      try { target = readFileSync(join(home, 'promess-target'), 'utf8') } catch { /* not asked yet */ }
      // The one the run gave a conversation: no agent here reports a session, so it is bound as its hook would bind it.
      let talks
      try { talks = JSON.parse(readFileSync(join(home, 'promess-direct'), 'utf8')) } catch { /* not asked yet */ }
      for (const slot of d.slotMap.values()) {
        if (slot.meta.agent !== 'claude' || !slot.pty || slot.pty.exit) continue
        let moved = false
        if (slot.status === 'starting') { slot.status = 'running'; moved = true }
        if (talks?.slotId === slot.meta.slotId && slot.binding?.sessionId !== talks.sessionId) {
          slot.binding = { slotId: talks.slotId, agent: 'claude', sessionId: talks.sessionId, cwd: slot.meta.cwd, since: new Date().toISOString(), confirmed: true, ended: false }
          moved = true
        }
        if (waiting.has(slot.meta.slotId)) moved = slot.attention.hook('waiting', 'permission_prompt') || moved
        // The one to be stopped alone is kept in a turn until its Esc arrives.
        else if (slot.meta.slotId === target) moved = (!interrupted(slot) && slot.attention.turn !== 'busy' && slot.attention.hook('start')) || moved
        else agents.push(slot)
        if (moved) d.broadcastState(slot)
      }
    }
    setInterval(sweep, 1_000).unref()
    // What reached each agent and what the daemon holds of it, for the run to read: <home>/promess-agents.json.
    const escs = slot => globalThis.__promessEsc?.get(slot?.pty?.pid) ?? 0
    setInterval(() => {
      if (!target && !d.batch) return
      const one = d.slotMap.get(target)
      const entries = (d.batch?.entries ?? []).map(e => ({ state: e.state, interrupted: e.interruptedAt !== undefined, note: e.note !== undefined, esc: escs(d.slotMap.get(e.slotId)), turn: d.slotMap.get(e.slotId)?.attention.turn }))
      writeFileSync(join(home, 'promess-agents.json'), JSON.stringify({ target: one && { turn: one.attention.turn, esc: escs(one) }, entries }))
    }, 1_000).unref()
    setInterval(() => {
      const slot = agents[Math.floor(Math.random() * agents.length)]
      // Who a stop holds stays stopped: working again, the daemon's pause guard would interrupt it over and over.
      if (!slot || !slot.pty || slot.pty.exit || interrupted(slot) || d.pauseHolds(slot.meta.slotId)) return
      try {
        const busy = slot.attention.turn === 'busy'
        if (slot.attention.hook(busy ? 'done' : 'start')) d.broadcastState(slot)
        if (++n % 4 === 0) for (const t of [...(globalThis.__promessPtys ?? [])].slice(n % 400, (n % 400) + 5)) t.say(`trabalhando ${n}\r\n`)
      } catch (e) { say(`activity: ${e.message}`) }
    }, TICK).unref()
    say('activity on')
  }
}
