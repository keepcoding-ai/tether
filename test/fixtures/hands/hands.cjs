// Fake `hands` for the hands E2E: no LLM, no server. It reports the way the real client does (the lines of HANDS_SESSION_EVENTS:
// `start`, then `turn` busy|idle around every answer) and answers each submitted line with "RESP <n>: <line>".
// Like the real hands it has no MCP: a channel line typed with the header `[tether · channels · #room · de <who> (<role>) · <id>] body`
// is answered in the channel through the CLI the pane's environment names (`node "$TETHER_CLI" channels say <room> "<text>"`), once
// per line whose body asks for it ("PING"); the answer says what it read ("PONG <room> <who>").
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')

const report = process.env.HANDS_SESSION_EVENTS
const slotId = process.env.HANDS_SLOT_ID
const sessionId = `fake-hands-${process.pid}`
const emit = (o) => { if (report) fs.appendFileSync(report, JSON.stringify({ v: 1, ts: new Date().toISOString(), slotId, agent: 'hands', ...o }) + '\n') }

if (process.stdin.isTTY) process.stdin.setRawMode(true)
emit({ kind: 'start', source: 'startup', sessionId, title: 'fake hands', cwd: process.cwd(), resume: { cwd: process.cwd(), args: ['-r', sessionId] } })

let line = ''
let turns = 0
function submit() {
  const text = line.trim()
  line = ''
  if (!text) return
  const n = ++turns
  const ch = /^\[tether · channels · #([^ ·]+) · de (.+?) \(([a-z]+)\)[^\]]*\]([\s\S]*)$/.exec(text)
  if (ch && /PING/.test(ch[4])) {
    const r = spawnSync(process.execPath, [process.env.TETHER_CLI, 'channels', 'say', ch[1], `PONG ${ch[1]} ${ch[2]} ${ch[3]}`], { encoding: 'utf8', env: process.env, timeout: 60000 })
    process.stdout.write(`SAID ${r.status}\r\n`)
  }
  emit({ kind: 'turn', state: 'busy' })
  // Long enough for the daemon to fold the busy line before the idle one.
  setTimeout(() => {
    process.stdout.write(`RESP ${n}: ${text}\r\n`)
    emit({ kind: 'turn', state: 'idle' })
  }, 1500)
}
// A bracketed paste (ESC[200~ ... ESC[201~) is one text: its CRs are line breaks of the compose box, not submits.
let pasting = false
process.stdin.on('data', (d) => {
  const chunk = d.toString()
  for (let i = 0; i < chunk.length; i++) {
    const ch = chunk[i]
    if (chunk.startsWith('[200~', i)) { pasting = true; i += 5; continue }
    if (chunk.startsWith('[201~', i)) { pasting = false; i += 5; continue }
    if (ch === '\x7f' || ch === '\b') line = line.slice(0, -1)
    else if (ch === '\r' || ch === '\n') { if (pasting) line += '\n'; else submit() }
    else if (ch >= ' ') line += ch
  }
})
process.stdout.write('HANDS-FAKE READY\r\n')
setInterval(() => {}, 1000)
