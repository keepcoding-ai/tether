// Fake `claude` that works until it is interrupted (test/e2e/app.channels-thinking-overlay.test.ts): no LLM, no hook. It draws a
// Claude Code-like screen (a rule, `❯ <text>`, a rule, a footer) and takes typed and pasted input as Claude does. Its turns are the
// test's: the file WORKFAKE_DIR/<slot>.work starts one (the report of the UserPromptSubmit hook, and `esc to interrupt` in the
// footer). One Esc stops it: the footer goes and `Interrupted ·` stands over the box, and, as in Claude Code, no hook reports it.
// Each Esc received is a line of WORKFAKE_DIR/<slot>.esc.
const fs = require('node:fs')
const path = require('node:path')

const home = process.env.TETHER_HOME
const slot = process.env.TETHER_SLOT_ID
const session = process.env.WORKFAKE_SESSION
const dir = process.env.WORKFAKE_DIR
const slots = path.join(home, 'slots')
/** How long the screen takes to show the stop after the key. */
const STOP_MS = 700

fs.mkdirSync(slots, { recursive: true })
fs.appendFileSync(path.join(slots, `${slot}.jsonl`), JSON.stringify({
  v: 1, ts: new Date().toISOString(), slotId: slot, agent: 'claude', kind: 'start', source: 'startup',
  sessionId: session, cwd: process.cwd(), resume: { cwd: process.cwd(), args: ['--resume', session] },
}) + '\n')

let line = ''
let pasting = false
let working = false
let last = 'READY'
const draw = () => {
  const rule = '─'.repeat(Math.max(20, (process.stdout.columns || 80) - 1))
  process.stdout.write(`\x1b[2J\x1b[H${last}\r\n\r\n${rule}\r\n❯ ${line}\r\n${rule}\r\n  ${working ? 'esc to interrupt' : '? for shortcuts'}\r\n`)
}
const start = () => {
  working = true
  last = '● Trabalhando'
  const file = path.join(slots, `${slot}.attention`)
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ts: new Date().toISOString(), kind: 'start', sessionId: session }))
  fs.renameSync(`${file}.tmp`, file)
  draw()
}
const escape = () => {
  fs.appendFileSync(path.join(dir, `${slot}.esc`), 'esc\n')
  if (working) setTimeout(() => { working = false; last = '  ⎿  Interrupted · What should Claude do instead?'; draw() }, STOP_MS)
}

if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => {
  for (const part of d.toString().split(/(\x1b\[20[01]~)/)) {
    if (part === '\x1b[200~') { pasting = true; continue }
    if (part === '\x1b[201~') { pasting = false; continue }
    for (const ch of part) {
      if (ch === '\x1b') escape()
      else if (ch === '\x15') line = ''
      else if (ch === '\x7f' || ch === '\b') line = line.slice(0, -1)
      else if (ch === '\r' || ch === '\n') { if (pasting) line += '\n'; else line = '' }
      else if (ch >= ' ') line += ch
    }
  }
  draw()
})
draw()
setInterval(() => {
  const asked = path.join(dir, `${slot}.work`)
  if (!fs.existsSync(asked)) return
  fs.unlinkSync(asked)
  start()
}, 100)
