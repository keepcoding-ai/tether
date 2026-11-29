// Fake `hands` for the hands E2E: no LLM, no server. It reports the way the real client does (the lines of HANDS_SESSION_EVENTS:
// `start`, then `turn` busy|idle around every answer) and answers each submitted line with "RESP <n>: <line>".
const fs = require('node:fs')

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
  emit({ kind: 'turn', state: 'busy' })
  // Long enough for the daemon to fold the busy line before the idle one.
  setTimeout(() => {
    process.stdout.write(`RESP ${n}: ${text}\r\n`)
    emit({ kind: 'turn', state: 'idle' })
  }, 1500)
}
process.stdin.on('data', (d) => {
  for (const ch of d.toString()) {
    if (ch === '\x7f' || ch === '\b') line = line.slice(0, -1)
    else if (ch === '\r' || ch === '\n') submit()
    else if (ch >= ' ') line += ch
  }
})
process.stdout.write('HANDS-FAKE READY\r\n')
setInterval(() => {}, 1000)
