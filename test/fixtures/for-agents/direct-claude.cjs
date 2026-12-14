// Fake `claude` for the Direto's end-to-end test (test/e2e/for-agents.direct.test.ts): no LLM, no hook. It reports a start with a
// fixed session (as the SessionStart hook would), draws a Claude Code-like prompt box (a rule, `❯ <text>`, a rule) and takes
// input as Claude does: a bracketed paste goes into the box, Ctrl+E Ctrl+U clears it, Enter submits. A submitted line is
// appended to the transcript (DIRECTFAKE_TRANSCRIPT) as the person's message and shown above the box. A submitted line that
// starts with `pergunta` raises, a moment later, a question card as Claude Code draws AskUserQuestion (title, numbered options, the footer
// `Enter to select · ↑/↓ to navigate · Esc to cancel`); a digit answers it, and the choice goes to the transcript as the
// agent's reply. The card is drawn before the transcript grows (a line of the agent's), so the Direto's detect (run on growth) sees it.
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
/** The question card on the screen, while one is open. */
let card = null
const append = (o) => fs.appendFileSync(transcript, JSON.stringify(o) + '\n')
const draw = () => {
  const cols = process.stdout.columns || 80
  const rule = '─'.repeat(Math.max(20, cols - 1))
  if (card) {
    const opts = card.options.map((o, i) => `${i === 0 ? '❯' : ' '} ${i + 1}. ${o}`).join('\r\n')
    process.stdout.write(`\x1b[2J\x1b[H${history.map((h) => `● ${h}\r\n`).join('')}\r\n${rule}\r\n ${card.title}\r\n\r\n${opts}\r\n\r\nEnter to select · ↑/↓ to navigate · Esc to cancel\r\n`)
    return
  }
  process.stdout.write(`\x1b[2J\x1b[H${history.map((h) => `● ${h}\r\n`).join('')}\r\n${rule}\r\n❯ ${line}\r\n${rule}\r\n  ? for shortcuts\r\n`)
}
const submit = () => {
  const text = line.trim()
  line = ''
  if (text) {
    n++
    history.push(`ok ${n}: ${text.replace(/\s+/g, " ")}`)
    append({ type: 'user', uuid: `typed-${n}`, timestamp: new Date().toISOString(), message: { role: 'user', content: text } })
    // The card comes a moment after the submit (the box was seen to let the line go), then a line of the agent's grows the transcript.
    if (/^pergunta/i.test(text)) setTimeout(() => {
      card = { title: 'Qual cor você prefere?', options: ['Azul', 'Verde'] }
      draw()
      setTimeout(() => append({ type: 'assistant', uuid: `asking-${n}`, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Preciso de uma escolha sua.' }] } }), 200)
    }, 800)
  }
  draw()
}
/** A digit on the card: the option chosen, written by the agent to the transcript. */
const choose = (d) => {
  const label = card.options[Number(d) - 1]
  if (!label) return
  card = null
  n++
  history.push(`escolheu ${label}`)
  draw()
  append({ type: 'assistant', uuid: `chosen-${n}`, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `Você escolheu **${label}**.` }] } })
}

if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => {
  for (const part of d.toString().split(/(\x1b\[20[01]~)/)) {
    if (part === '\x1b[200~') { pasting = true; continue }
    if (part === '\x1b[201~') { pasting = false; continue }
    for (const ch of part) {
      if (card) { if (ch >= '1' && ch <= '9') choose(ch); else if (ch === '\x1b') { card = null } continue }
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
