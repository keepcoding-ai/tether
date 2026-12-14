// Fake `claude` for the Direto's end-to-end test (test/e2e/for-agents.direct.test.ts): no LLM, no hook. It reports a start with a
// fixed session (as the SessionStart hook would), draws a Claude Code-like prompt box (a rule, `❯ <text>`, a rule) and takes
// input as Claude does: a bracketed paste goes into the box, Ctrl+E Ctrl+U clears it, Enter submits. A submitted line is
// appended to the transcript (DIRECTFAKE_TRANSCRIPT) as the person's message and shown above the box.
const fs = require('node:fs')
const path = require('node:path')

const home = process.env.TETHER_HOME
const slot = process.env.TETHER_SLOT_ID
const transcript = process.env.DIRECTFAKE_TRANSCRIPT
const session = process.env.DIRECTFAKE_SESSION

fs.mkdirSync(path.join(home, 'slots'), { recursive: true })
fs.appendFileSync(path.join(home, 'slots', `${slot}.jsonl`), JSON.stringify({
  v: 1, ts: new Date().toISOString(), slotId: slot, agent: 'claude', kind: 'start', source: 'startup',
  sessionId: session, cwd: process.cwd(), resume: { cwd: process.cwd(), args: ['--resume', session] },
}) + '\n')

const history = []
let line = ''
let pasting = false
let n = 0
const draw = () => {
  const cols = process.stdout.columns || 80
  const rule = '─'.repeat(Math.max(20, cols - 1))
  process.stdout.write(`\x1b[2J\x1b[H${history.map((h) => `● ${h}\r\n`).join('')}\r\n${rule}\r\n❯ ${line}\r\n${rule}\r\n  ? for shortcuts\r\n`)
}
const submit = () => {
  const text = line.trim()
  line = ''
  if (text) {
    n++
    history.push(`ok ${n}`)
    fs.appendFileSync(transcript, JSON.stringify({ type: 'user', uuid: `typed-${n}`, timestamp: new Date().toISOString(), message: { role: 'user', content: text } }) + '\n')
  }
  draw()
}

if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => {
  for (const part of d.toString().split(/(\x1b\[20[01]~)/)) {
    if (part === '\x1b[200~') { pasting = true; continue }
    if (part === '\x1b[201~') { pasting = false; continue }
    for (const ch of part) {
      if (ch === '\x15') line = ''
      else if (ch === '\x05' || ch === '\x1b') continue
      else if (ch === '\x7f' || ch === '\b') line = line.slice(0, -1)
      else if (ch === '\r' || ch === '\n') { if (pasting) line += '\n'; else { submit(); continue } }
      else if (ch >= ' ') line += ch
    }
  }
  draw()
})
draw()
setInterval(() => {}, 60000)
