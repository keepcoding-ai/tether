// What a pane with a terminal shows on a screen away from the PC, where terminals are not drawn: the face that stands for its
// terminal (an agent's conversation), else a quiet word that the terminal is on the PC. It is told from what the pane is, each
// time: never written in the pane's params, so neither the house nor the PC hears of it.
import type { PaneFace } from './ext-api.ts'
import { icon } from './icons.ts'

/** The face of a pane nothing stands for: a plain shell, an agent with no conversation to show. */
export const SHELL_FACE = 'afar.shell'
export const SHELL_TEXT = 'O terminal fica no computador.'

/** The id of the face pane `paneId` shows here: the first registered one that stands for its terminal, else SHELL_FACE. */
export function faceAfar(paneId: string, faces: Iterable<readonly [string, { face: PaneFace }]>): string {
  for (const [id, { face }] of faces) {
    try { if (face.standsForTerminal?.(paneId)) return id } catch (e) { console.error('panes.registerFace standsForTerminal', e) }
  }
  return SHELL_FACE
}

export const shellFace: PaneFace = {
  mount: host => {
    const el = document.createElement('div')
    el.className = 'watermark empty-desk'
    const glyph = document.createElement('span')
    glyph.className = 'empty-desk-icon'
    glyph.append(icon('monitor'))
    const text = document.createElement('p')
    text.className = 'empty-desk-title'
    text.textContent = SHELL_TEXT
    el.append(glyph, text)
    host.append(el)
    return { focus: () => {}, dispose: () => el.remove() }
  },
}
