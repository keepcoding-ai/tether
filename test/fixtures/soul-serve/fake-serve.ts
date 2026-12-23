// A stand-in for `soul serve`: the same banner, hosts.json, channel and HTTP routes, and its rule that matters most here: ONE
// watcher per session, the last connection that attached or opened. The fake hands talks to it over /fake/hands. What it was
// asked goes to <agent>/fake/calls.jsonl. Files in <agent>/fake/ change its behaviour: `no-start` (dies at the start), `keep-turn` (an answered permission does not end the turn).
// The stored messages of a session are the lines of <agent>/fake/history-<id>.jsonl, oldest first, two per page.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { acceptOf, frame, FrameParser, OP_TEXT } from '../../../extensions/browser/ws-frames.ts'

const agent = process.cwd()
const config = join(agent, '.soul-local')
const notes = join(agent, 'fake')
mkdirSync(config, { recursive: true })
mkdirSync(notes, { recursive: true })
const note = (o: Record<string, unknown>): void => appendFileSync(join(notes, 'calls.jsonl'), JSON.stringify(o) + '\n')
note({ what: 'serve', pid: process.pid, args: process.argv.slice(2), slot: process.env.TETHER_SLOT_ID ?? null })
if (existsSync(join(notes, 'no-start'))) {
  process.stderr.write('serve cannot start: no provider account, soul_abcdefghijklmnopqrstuvwx\n')
  process.exit(1)
}

type Send = (o: unknown) => void
interface Session { seq: number; backlog: { seq: number; event: unknown }[]; watcher: Send | undefined; running: boolean }
const key = `soul_${randomUUID().replaceAll('-', '')}`
const bootEpoch = randomUUID()
const sessions = new Map<string, Session>()
const sockets = new Set<Duplex>()

function publish(id: string, event: unknown): void {
  const s = sessions.get(id)!
  s.backlog.push({ seq: ++s.seq, event })
  s.watcher?.({ jsonrpc: '2.0', method: 'session/event', params: { sessionId: id, seq: s.seq, event } })
}

class Refusal extends Error {
  readonly code: number
  constructor(code: number, message: string) { super(message); this.code = code }
}

function verb(send: Send, method: string, p: Record<string, any>): unknown {
  if (method === 'hello') return { bootEpoch, heartbeatMs: 15000 }
  const s = sessions.get(p.sessionId)
  if (!s) throw new Refusal(4040, 'session not found')
  switch (method) {
    case 'session/attach': {
      if (p.resumeFrom !== undefined && existsSync(join(notes, 'resync'))) throw new Refusal(4100, 'resync')
      const from = p.resumeFrom ?? s.seq
      s.watcher = send
      setImmediate(() => { for (const b of s.backlog) if (b.seq > from) send({ jsonrpc: '2.0', method: 'session/event', params: { sessionId: p.sessionId, ...b } }) })
      return { sessionId: p.sessionId, seq: from, snapshot: { turns: [], status: { runState: s.running ? 'running' : 'idle' } } }
    }
    case 'session/prompt': {
      writeFileSync(join(notes, `disk-${p.sessionId}`), '')
      if (p.text === 'hang') return undefined
      s.running = true
      publish(p.sessionId, { type: 'turn_attempt' })
      if (p.text === 'write') publish(p.sessionId, { type: 'status_changed', snapshot: { runState: 'running', pendingPermission: { callId: 'c1', toolName: 'Write', input: {} } } })
      else if (p.text !== 'long') { publish(p.sessionId, { type: 'message', message: { text: p.text } }); publish(p.sessionId, { type: 'turn_end', outcome: 'completed' }); s.running = false }
      return { accepted: 'started', interactionId: 't1', queueDepth: 0 }
    }
    case 'session/respondPermission':
      // q3: a question, refused by the same method.
      if (p.callId !== 'c1' && p.callId !== 'q3') throw new Refusal(4090, 'no such permission')
      if (existsSync(join(notes, 'keep-turn'))) return {}
      publish(p.sessionId, { type: 'turn_end', outcome: p.decision.behavior })
      s.running = false
      return {}
    case 'session/answerQuestion': case 'session/setModel': case 'session/setEffort': case 'session/setPermissionMode': return {}
    default: throw new Refusal(-32601, `unknown method: ${method}`)
  }
}

const PAGE = 2
/** The stored side (`/agentic/sessions`). */
function stored(method: string, p: Record<string, any>): unknown {
  if (method === 'session/list') return { items: [...sessions.keys()].filter((id) => existsSync(join(notes, `disk-${id}`))).map((id) => ({ id, title: null, firstPrompt: `first of ${id}`, updatedAt: '2026-12-22T10:00:00.000Z', running: false, lastChoice: { model: 'coding', effort: 'high', mode: 'plan' } })), nextCursor: null }
  if (method !== 'session/messages') throw new Refusal(-32601, `unknown method: ${method}`)
  if (!existsSync(join(notes, `disk-${p.id}`))) throw new Refusal(4040, 'session not found')
  const file = join(notes, `history-${p.id}.jsonl`)
  const all = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  const end = p.cursor === undefined ? all.length : Number(p.cursor)
  const from = Math.max(0, end - PAGE)
  return { items: all.slice(from, end), nextCursor: from > 0 ? String(from) : null }
}

async function bodyOf(req: IncomingMessage): Promise<any> {
  let text = ''
  for await (const b of req) text += b
  return JSON.parse(text)
}

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url!, 'http://localhost')
  const json = (status: number, body: unknown): void => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.headers.authorization !== `Bearer ${key}`) return json(401, {})
  const stop = /^\/api\/v1\/sessions\/([^/]+)\/interrupt$/.exec(url.pathname)
  if (stop && req.method === 'POST') {
    const s = sessions.get(stop[1]!)
    note({ what: 'interrupt', sessionId: stop[1] })
    if (!s) return json(404, {})
    if (!s.running) return json(409, { error: 'nothing running' })
    s.running = false
    publish(stop[1]!, { type: 'turn_end', outcome: 'interrupted' })
    return json(200, { outcome: 'requested' })
  }
  if (url.pathname === '/fake/hands') { // the hands opens or reopens a session, and takes the feed
    const resume = url.searchParams.get('resume')
    if (resume && !existsSync(join(notes, `disk-${resume}`))) return json(404, {}) // as the real one: no turn, not on disk
    const id = resume || randomUUID()
    const s = sessions.get(id) ?? { seq: 0, backlog: [], watcher: undefined, running: false }
    sessions.set(id, s)
    s.watcher = undefined
    return json(200, { id })
  }
  if (url.pathname === '/api/v1/agentic/sessions' && req.method === 'POST') {
    const f = await bodyOf(req)
    note({ what: 'stored', method: f.method, params: f.params })
    try { return json(200, { jsonrpc: '2.0', id: f.id, result: stored(f.method, f.params) }) } catch (e) { return json(200, { jsonrpc: '2.0', id: f.id, error: { code: (e as Refusal).code, message: (e as Error).message } }) }
  }
  if (url.pathname === '/fake/publish' && req.method === 'POST') { // several events, one after the other
    for (const event of await bodyOf(req)) publish(url.searchParams.get('id')!, event)
    return json(200, {})
  }
  if (url.pathname === '/fake/publish') { publish(url.searchParams.get('id')!, { type: url.searchParams.get('type') }); return json(200, {}) }
  if (url.pathname === '/fake/drop-sockets') { for (const s of sockets) s.destroy(); return json(200, {}) }
  json(404, {})
})
server.on('upgrade', (req, socket) => {
  if (req.headers.authorization !== `Bearer ${key}` || req.url !== '/api/v1/agentic/channel') return void socket.destroy()
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptOf(req.headers['sec-websocket-key'])}\r\n\r\n`)
  sockets.add(socket)
  const send: Send = (o) => { if (!socket.destroyed) socket.write(frame(OP_TEXT, Buffer.from(JSON.stringify(o)))) }
  const gone = (): void => { sockets.delete(socket); for (const s of sessions.values()) if (s.watcher === send) s.watcher = undefined; socket.destroy() }
  const parser = new FrameParser({
    text: (t) => {
      const f = JSON.parse(t)
      note({ what: 'rpc', method: f.method, params: f.params })
      try {
        const result = verb(send, f.method, f.params)
        if (result !== undefined) send({ jsonrpc: '2.0', id: f.id, result })
      } catch (e) { send({ jsonrpc: '2.0', id: f.id, error: { code: (e as Refusal).code, message: (e as Error).message } }) }
    },
    ping: () => {}, close: gone, error: gone,
  })
  socket.on('data', (b: Buffer) => parser.push(b))
  socket.on('error', gone)
  socket.on('close', gone)
})
server.listen(0, '127.0.0.1', () => {
  const port = (server.address() as { port: number }).port
  const file = join(config, 'hosts.json')
  const hosts = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { hosts: {} }
  hosts.hosts[`local:${port}`] = { key, port }
  writeFileSync(file, JSON.stringify(hosts))
  process.stdout.write(`soul serve v0\n\n  address  http://127.0.0.1:${port}\n  agent    ${agent}\n  mode     single\n  key      ${file} ("local:${port}")\n\nConnect with: soul -H http://127.0.0.1:${port}\nCtrl+C stops the server.\n`)
})
