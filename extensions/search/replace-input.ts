// What `search.replace-all` and `search.replace` take from an agent (renderer/replace-act.ts does them).
import type { JsonSchema } from '../../app/shared/functions.ts'
import { inputOf, PATH_INPUT } from '../command-input.ts'

const FIELDS: Readonly<Record<string, JsonSchema>> = {
  search: { type: 'string', minLength: 1, description: 'The text to find, or a regular expression with `regex`.' },
  replace: { type: 'string', description: 'What takes its place; empty erases it. With `regex`, $1 is the first group.' },
  regex: { type: 'boolean' }, caseSensitive: { type: 'boolean' }, wholeWord: { type: 'boolean' },
  include: { type: 'string', description: 'Only these files, as in the search pad: globs or folders with commas ("*.ts, ./src").' },
  exclude: { type: 'string', description: 'Not these files, in the same way.' },
}

export const REPLACE_ALL_INPUT = inputOf(['search', 'replace'], {
  ...FIELDS,
  confirmed: { type: 'boolean', description: 'true replaces with no question: the text found is lost in every file, and only a file open in an editor can undo it. Without it the person sees how many and is asked on the screen.' },
})

export const REPLACE_INPUT = inputOf(['folder', 'search', 'replace', 'confirm'], {
  folder: { type: 'string', minLength: 1, description: `The folder to replace in, with the ones inside it; it need not be a project. ${PATH_INPUT}` },
  ...FIELDS,
  confirm: { enum: [true], description: 'true, said on purpose: no question is asked on the screen, and the text found is lost in every file.' },
})
