#!/usr/bin/env node
// The stdio reserve of `tether-computer` (agents.ts), for an agent whose CLI takes no HTTP MCP server for its launch:
// `node mcp-stdio.mjs <url> <key file>`. It relays each JSON-RPC line of stdin to the daemon's route (the same server the
// HTTP agents reach, inside tetherd) and writes each answer to stdout, one line each. The key is read from its file (never
// from the command line or the env) and goes only in the Authorization header. The server never speaks unasked, so there
// is no GET stream. Ends when stdin closes and the answers in flight are written.
import { readFileSync } from 'node:fs'

const [url, keyFile] = process.argv.slice(2)
if (!url || !keyFile) { process.stderr.write('[tether-computer relay] usage: mcp-stdio.mjs <url> <key file>\n'); process.exit(1) }
const key = readFileSync(keyFile, 'utf8').trim()
let session

const out = line => { process.stdout.write(`${line}\n`) }
const errorOf = (id, message) => JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: `tether-computer: ${message}` } })

async function relay(line) {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  const id = msg && typeof msg === 'object' ? msg.id : undefined
  const isRequest = typeof msg?.method === 'string' && id !== undefined
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${key}`,
        ...(session ? { 'mcp-session-id': session } : {}),
      },
      body: line,
    })
    const sid = res.headers.get('mcp-session-id')
    if (sid) session = sid
    if (res.status === 202) return
    if (!res.ok) { if (isRequest) out(errorOf(id, `HTTP ${res.status}`)); return }
    const text = await res.text()
    if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      for (const l of text.split(/\r?\n/)) if (l.startsWith('data:')) out(l.slice(5).trim())
    } else if (text.trim()) out(text.trim())
  } catch (e) {
    if (isRequest) out(errorOf(id, `the tether daemon did not answer (${e instanceof Error ? e.message : String(e)})`))
  }
}

let rest = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  rest += chunk
  let i
  while ((i = rest.indexOf('\n')) !== -1) {
    const line = rest.slice(0, i).replace(/\r$/, '')
    rest = rest.slice(i + 1)
    if (line.trim() !== '') void relay(line)
  }
})
