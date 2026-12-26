// `keybindings.record` as an agent runs it (window functions): the keys come written in the input, and no key is captured.
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import { prefixIssue } from '../../app/renderer/keybindings-rules.ts'
import { bareKeyIssue, concrete, defaultWhere, formatKeys, holdsPlainEscape, parseKeys, resolvedDefaults, sameKeys, WHERE_ALL, type Chord, type Keybinding, type Where } from '../../app/renderer/shortcuts.ts'
import { inputOf, optionalText, textOf, textsOf, type AgentInput } from '../command-input.ts'
import { assigned } from './assign.ts'

const KEYS = 'one key or a chord of two, as in "ctrl+shift+t" or "ctrl+k ctrl+s"'

export const RECORD_INPUT = inputOf(['command', 'keys'], {
  command: { type: 'string', minLength: 1, description: 'The id of the command, such as "pane.rename" (the id of its function without "command.").' },
  keys: { type: 'string', minLength: 1, description: `The shortcut: ${KEYS}.` },
  where: { type: 'array', minItems: 1, items: { type: 'string', enum: [...WHERE_ALL] }, description: 'Where it holds. Left out: everywhere, but Ctrl and a letter alone stay with the terminal.' },
  replaces: { type: 'string', minLength: 1, description: 'The shortcut of this command that the new one replaces, written the same way. Left out, the new one is added to those it has.' },
  takeOver: { type: 'boolean', description: 'true takes the keys from the command that has them now, which loses that shortcut. Without it, keys in use are refused and the command is named.' },
})

export interface RecordDeps {
  keybindings: Pick<TetherUi['keybindings'], 'commands' | 'table' | 'file'>
  /** Puts the table in force and writes the file, as the screen does. */
  change(bindings: Keybinding[]): Promise<{ ok: true } | { ok: false; message: string }>
}

function keysOf(input: AgentInput, field: string): Chord[] {
  const keys = parseKeys(textOf(input, field))
  if (!keys) throw new Error(`"${field}" is ${KEYS}`)
  return keys.map(c => concrete(c))
}

export const recordAct = ({ keybindings: kb, change }: RecordDeps) => async (input: AgentInput): Promise<unknown> => {
  const given = textOf(input, 'command')
  const ids = new Set(kb.commands().map(c => c.id))
  const command = ids.has(given) ? given : given.replace(/^command\./, '')
  if (!ids.has(command)) throw new Error(`there is no command "${given}"`)
  const keys = keysOf(input, 'keys')
  if (holdsPlainEscape(keys)) throw new Error('Esc alone is never a shortcut: it is of the agent in the terminal')
  if (bareKeyIssue(keys[0]!)) throw new Error('the first key needs Ctrl or Alt: alone it would write in the terminal')
  // Writing now would replace a file that was not read, and lose what is in it.
  const broken = kb.file().error
  if (broken) throw new Error(`keybindings.json has an error and was not read; it must be fixed first: ${broken.message}`)

  const table = kb.table()
  const where = input.where === undefined ? defaultWhere(keys[0]!) : [...new Set(textsOf(input, 'where') as Where[])]
  const replaces = optionalText(input, 'replaces') === undefined ? undefined : keysOf(input, 'replaces')
  const mine = table.bindingsOf(command)
  const found = replaces ? mine.filter(b => sameKeys(b.keys, replaces)) : []
  if (replaces && found.length !== 1) throw new Error(`"${command}" has ${found.length === 0 ? 'no' : 'more than one'} shortcut "${formatKeys(replaces)}"; it has: ${mine.map(b => formatKeys(b.keys)).join(', ') || 'none'}`)
  if (mine.some(b => b !== found[0] && sameKeys(b.keys, keys))) throw new Error(`"${command}" has "${formatKeys(keys)}" already: give it in "replaces" to change where it holds`)
  const takenFrom = [...new Set(table.usersOf(keys, where, command).map(b => b.command))]
  if (takenFrom.length > 0 && input.takeOver !== true) throw new Error(`"${formatKeys(keys)}" is of ${takenFrom.join(', ')}; "takeOver" takes it from there`)
  const prefix = prefixIssue(table.bindings, keys, where, command)

  const r = await change(assigned(table, resolvedDefaults(), { command, keys, where, original: found[0] ?? null }))
  if (!r.ok) throw new Error(`the shortcut holds in this window, but keybindings.json was not written: ${r.message}`)
  return {
    command, keys: formatKeys(keys), where,
    ...(replaces ? { replaced: formatKeys(replaces) } : {}), ...(takenFrom.length > 0 ? { takenFrom } : {}),
    ...(prefix ? { warning: prefix.kind === 'is-prefix' ? `these keys also start the chords of ${prefix.commands.join(', ')}, which win` : `the first key was the shortcut of ${prefix.commands.join(', ')}, which it no longer runs` } : {}),
  }
}
