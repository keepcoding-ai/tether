// The input of `keybindings.record`, apart from what runs it: the manifest is read in tetherd too, which has no app/renderer.
import type { Where } from '../../app/renderer/shortcuts.ts'
import { inputOf } from '../command-input.ts'

/** The places a shortcut holds in, the same as WHERE_ALL of shortcuts.ts. */
export const RECORD_WHERE = ['window', 'terminal', 'note'] as const satisfies readonly Where[]

export const KEYS = 'one key or a chord of two, as in "ctrl+shift+t" or "ctrl+k ctrl+s"'

export const RECORD_INPUT = inputOf(['command', 'keys'], {
  command: { type: 'string', minLength: 1, description: 'The id of the command, such as "pane.rename" (the id of its function without "command.").' },
  keys: { type: 'string', minLength: 1, description: `The shortcut: ${KEYS}.` },
  where: { type: 'array', minItems: 1, items: { type: 'string', enum: [...RECORD_WHERE] }, description: 'Where it holds. Left out: everywhere, but Ctrl and a letter alone stay with the terminal.' },
  replaces: { type: 'string', minLength: 1, description: 'The shortcut of this command that the new one replaces, written the same way. Left out, the new one is added to those it has.' },
  takeOver: { type: 'boolean', description: 'true takes the keys from the command that has them now, which loses that shortcut. Without it, keys in use are refused and the command is named.' },
})
