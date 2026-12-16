// The "contador" example of the tether-dev skill (references/extensao-de-fora.md, "Um exemplo inteiro"), read from the .md itself,
// so a test exercises exactly what the page teaches.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const DOC = resolve(import.meta.dirname, '..', 'extensions', 'skills', 'library', 'tether-dev', 'references', 'extensao-de-fora.md')
export const EXAMPLE_FILES = ['manifest.json', 'renderer.js', 'style.css'] as const
export type ExampleFiles = Record<(typeof EXAMPLE_FILES)[number], string>

/** The files of the example: each is a line with only `contador/<name>` in backticks, a blank line, then a fenced block. */
export function docExample(path: string = DOC): ExampleFiles {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/)
  const out: Partial<ExampleFiles> = {}
  for (const name of EXAMPLE_FILES) {
    const at = lines.findIndex(l => l.trim() === `\`contador/${name}\``)
    if (at < 0) throw new Error(`${path}: the line \`contador/${name}\` is missing`)
    if (lines[at + 1]?.trim() !== '' || !/^```/.test(lines[at + 2] ?? '')) throw new Error(`${path}: \`contador/${name}\` must be followed by a blank line and a fenced block`)
    const end = lines.findIndex((l, i) => i > at + 2 && l.trim() === '```')
    if (end < 0) throw new Error(`${path}: the block of \`contador/${name}\` is not closed`)
    out[name] = `${lines.slice(at + 3, end).join('\n')}\n`
  }
  return out as ExampleFiles
}

/** Writes the example's files into `dir` (created when absent). */
export function writeDocExample(dir: string, files: ExampleFiles = docExample()): void {
  mkdirSync(dir, { recursive: true })
  for (const name of EXAMPLE_FILES) writeFileSync(join(dir, name), files[name])
}
