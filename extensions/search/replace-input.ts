// What `search.replace-all` takes from an agent (renderer/replace-act.ts does it).
import { inputOf } from '../command-input.ts'

export const REPLACE_ALL_INPUT = inputOf(['search', 'replace'], {
  search: { type: 'string', minLength: 1, description: 'The text to find, or a regular expression with `regex`.' },
  replace: { type: 'string', description: 'What takes its place; empty erases it. With `regex`, $1 is the first group.' },
  regex: { type: 'boolean' }, caseSensitive: { type: 'boolean' }, wholeWord: { type: 'boolean' },
  include: { type: 'string', description: 'Only these files, as in the search pad: globs or folders with commas ("*.ts, ./src").' },
  exclude: { type: 'string', description: 'Not these files, in the same way.' },
  confirmed: { type: 'boolean', description: 'true replaces with no question: the text found is lost in every file, and only a file open in an editor can undo it. Without it the person sees how many and is asked on the screen.' },
})
