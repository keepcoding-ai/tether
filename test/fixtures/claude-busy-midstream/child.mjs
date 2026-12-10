// A stand-in for Claude Code busy in a 50x23 pane, made of real bytes of a real Claude (busy, spinner and token counter):
// repaint.txt is one full paint (what ConPTY sent on a resize), busy.txt what came after it, which only touches the
// spinner row. The child paints once, then repeats the spinner updates forever, as Claude does while it works.
import { readFileSync } from 'node:fs'
const dir = new URL('.', import.meta.url)
const paint = readFileSync(new URL('repaint.txt', dir), 'utf8')
const steps = readFileSync(new URL('busy.txt', dir), 'utf8').split('\x1b[?25l').filter(Boolean).map((s) => '\x1b[?25l' + s)
process.stdout.write('\x1b[2J' + paint)
let i = 0
setInterval(() => process.stdout.write(steps[i++ % steps.length]), 15)
