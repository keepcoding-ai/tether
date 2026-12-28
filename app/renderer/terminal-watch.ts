// A terminal drawn on a screen that only watches it (afar.ts): the computer's own terminal answers what a program asks of its
// terminal (which one it is, where the cursor stands, a mode, a colour). This one is fed the same output, the history included,
// and would answer again by just opening, the answer reaching the program as typed keys. So here the questions stop, drawing nothing.
import type { Terminal } from '@xterm/xterm'

const CSI_QUESTIONS = [
  { final: 'c' }, { prefix: '>', final: 'c' }, { prefix: '=', final: 'c' }, // device attributes
  { final: 'n' }, { prefix: '?', final: 'n' }, // device status, the cursor's place
  { intermediates: '$', final: 'p' }, { prefix: '?', intermediates: '$', final: 'p' }, // whether a mode is on
  { final: 't' }, // the window's size
]
/** The colours: `?` asks, anything else sets (and is drawn). */
const OSC_COLOURS = [4, 10, 11, 12]

/** The terminal answers no question of a program from now on; what the person types goes as ever. */
export function answerNothing(term: Pick<Terminal, 'parser'>): void {
  for (const id of CSI_QUESTIONS) term.parser.registerCsiHandler(id, () => true)
  term.parser.registerDcsHandler({ intermediates: '$', final: 'q' }, () => true)
  for (const id of OSC_COLOURS) term.parser.registerOscHandler(id, data => data.includes('?'))
}
