// A program that draws its footer once on the last row, then only updates a counter in place on the first row, far past
// the host's ring (256k characters): a screen rebuilt from the ring alone has the counter and no footer. It draws the
// whole screen again on every resize (as a full-screen program does on SIGWINCH), and logs each redraw.
// Usage: node footer-once.cjs <updates> <log file>
'use strict'
const fs = require('node:fs')
const UPDATES = Number(process.argv[2] || 20000)
const LOG = process.argv[3]
const log = line => { if (LOG) fs.appendFileSync(LOG, `${Date.now()} ${line}\n`) }
let n = 0

const draw = () => process.stdout.write(`\x1b[2J\x1b[${process.stdout.rows || 24};1HSTATUS-FOOTER\x1b[1;1Hcount ${String(n).padStart(8, '0')}`)

if (process.stdin.isTTY) { process.stdin.setRawMode(true); process.stdin.resume() }
process.stdout.on('resize', () => { log(`redraw ${process.stdout.columns}x${process.stdout.rows}`); draw() })
draw()
log(`start ${process.stdout.columns}x${process.stdout.rows}`)
function burst() {
  let s = ''
  for (let i = 0; i < 500 && n < UPDATES; i++) s += `\x1b[1;1Hcount ${String(++n).padStart(8, '0')}`
  process.stdout.write(s)
  if (n < UPDATES) setTimeout(burst, 5)
  else log('done')
}
burst()
setInterval(() => {}, 1 << 30) // stays alive, like a program waiting for input
