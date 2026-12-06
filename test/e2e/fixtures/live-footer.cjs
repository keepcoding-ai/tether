// A program that writes like Claude Code does: a transcript of paragraphs wrapped at the terminal's width, under it a live
// footer (spinner line, input box, mode line) that is erased and drawn again in place on every tick with cursor-up and
// erase-line (as Ink does), and a full redraw of the footer when the terminal is resized. Every line it ever means to
// leave in the scrollback is numbered; the footer's lines carry FOOTER so a test can count copies left behind.
// Usage: node live-footer.cjs <ticks> <ms per tick> <log file>
'use strict'
const fs = require('node:fs')
const TICKS = Number(process.argv[2] || 200)
const MS = Number(process.argv[3] || 40)
const LOG = process.argv[4]
const SYNC = process.env.LIVE_SYNC === '1'
const log = line => { if (LOG) fs.appendFileSync(LOG, `${Date.now()} ${line}\n`) }

const WORDS = 'the WebGL lifecycle of one xterm terminal keeps its context only while the pane is in view and the DOM renderer draws otherwise'.split(' ')
const cols = () => process.stdout.columns || 80
let shown = 0 // lines of the footer on screen now
let tick = 0

function wrap(text, width) {
  const out = []
  let line = ''
  for (const w of text.split(' ')) {
    if (line && line.length + 1 + w.length > width) { out.push(line); line = w } else line = line ? `${line} ${w}` : w
  }
  if (line) out.push(line)
  return out
}

function footer() {
  const w = cols()
  const rule = '─'.repeat(w)
  return [
    `✻ Kneading… ${(tick * MS / 1000).toFixed(1)}s · FOOTER`,
    '',
    rule,
    `> FOOTER ${'·'.repeat(Math.max(0, w - 12))}`,
    rule,
    '  ⏵⏵ bypass permissions on (shift+tab to cycle) FOOTER',
  ]
}

/** Ink's eraseLines: the cursor sits at the end of the last footer line. */
function erase() {
  let s = ''
  for (let i = 0; i < shown; i++) s += '\x1b[2K' + (i < shown - 1 ? '\x1b[1A' : '')
  return s + '\x1b[G'
}

function draw(extra) {
  const lines = footer()
  const frame = erase() + (extra ?? '') + lines.join('\n')
  process.stdout.write(SYNC ? `\x1b[?2026h${frame}\x1b[?2026l` : frame)
  shown = lines.length
}

function paragraph(n) {
  const words = []
  for (let i = 0; i < 40; i++) words.push(WORDS[(n * 7 + i) % WORDS.length])
  return wrap(`P${String(n).padStart(4, '0')} ${words.join(' ')} END${String(n).padStart(4, '0')}`, cols()).join('\n') + '\n'
}

// libuv reports a console resize on Windows only to a process reading the console in raw mode (as Claude Code does).
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true)
  process.stdin.on('data', d => log(`input ${JSON.stringify(d.toString('latin1'))}`))
  process.stdin.resume()
}
process.stdout.on('resize', () => { log(`resize ${cols()}x${process.stdout.rows}`); draw() })
log(`start ${cols()}x${process.stdout.rows}`)
draw()
const timer = setInterval(() => {
  tick++
  draw(tick % 5 === 0 ? paragraph(tick / 5) : undefined)
  if (tick >= TICKS) {
    clearInterval(timer)
    process.stdout.write(erase() + 'DONE\n')
    shown = 0
    log('done')
    if (process.stdin.isTTY) process.stdin.setRawMode(false)
    process.exit(0)
  }
}, MS)
