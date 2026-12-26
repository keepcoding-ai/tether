// What a background process printed, read from the clean log its host keeps of each run (procd/run-store.ts): the same lines
// `tether proc logs` gives, a bounded number of them in a bounded size, and a cursor to go on from. Nothing is followed: each
// call reads at most READ_MAX bytes and closes the file.
//
// A line may hold a secret. What looks like one is masked here (core/faults-redact.ts, line by line, and the body of a private
// key, which takes many lines), and so are the values of the recipe's variables that are a secret by their name or shape. Those are
// read from the card on the disk, for the state tetherd tells of a process has them hidden already.
import { open, readdir, readFile, type FileHandle } from 'node:fs/promises'
import { redactText } from '../../core/faults-redact.ts'
import { procCardPath, procLogPath, procLogsDir } from '../../core/paths.ts'
import { looksSecretName, looksSecretValue, MASK } from '../../core/redact-args.ts'
import { FunctionError } from './registry.ts'

export const LINES_DEFAULT = 200
export const LINES_MAX = 500
/** The most characters of one line, and of one answer. */
export const LINE_CHARS = 2_000
export const OUTPUT_CHARS = 32_000
/** The most bytes of the log looked at for one answer. */
export const READ_MAX = 256 * 1024
/** A line longer than what is looked at. */
const TOO_LONG = '[a line too long to show]'

const ISO_LENGTH = 24 // 2026-12-26T05:10:00.000Z

export interface OutputAsk { name: string; lines?: number; run?: number; cursor?: string }
export interface OutputAnswer { run: number; runs: number[]; output: string; lines: number; cursor: string; more: boolean; earlier: boolean; reset?: true }

/** Where the last given line begins and ends in the log, and the time written on it: the log is cut when it grows, and then it is no longer there. */
interface Cursor { run: number; start: number; end: number; at: number }
const cursorText = (c: Cursor): string => [c.run, c.start, c.end, c.at].join('.')
function cursorOf(text: string): Cursor {
  const m = /^(\d{1,9})\.(\d{1,12})\.(\d{1,12})\.(\d{1,15})$/.exec(text)
  if (!m) throw new FunctionError('invalid-cursor', 'Nothing was read: the cursor is not one proc.output gave. Leave it out to read the last lines.')
  const [run, start, end, at] = m.slice(1).map(Number) as [number, number, number, number]
  return { run, start, end, at }
}

/** The runs that have a log, oldest first. */
async function runsOf(home: string, name: string): Promise<number[]> {
  const files = await readdir(procLogsDir(home, name)).catch(() => [] as string[])
  return files.flatMap((f) => { const m = /^run-(\d+)\.log$/.exec(f); return m ? [Number(m[1])] : [] }).sort((a, b) => a - b)
}

async function bytes(file: FileHandle, from: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(Math.max(0, length))
  let got = 0
  while (got < buf.length) {
    const { bytesRead } = await file.read(buf, got, buf.length - got, from + got)
    if (bytesRead === 0) break
    got += bytesRead
  }
  return buf.subarray(0, got)
}

/** Whether the line the cursor stands after is still where it was. */
async function stands(file: FileHandle, size: number, c: Cursor): Promise<boolean> {
  if (c.end === 0) return true
  if (c.end > size || c.start > c.end || (await bytes(file, c.end - 1, 1))[0] !== 10) return false
  return c.at === 0 || Date.parse((await bytes(file, c.start, ISO_LENGTH)).toString('latin1')) === c.at
}

interface Line { start: number; end: number; text: string }
/** The whole lines of a piece of the log that begins at `from`. */
function linesIn(buf: Buffer, from: number): Line[] {
  const out: Line[] = []
  for (let at = 0, nl = buf.indexOf(10); nl >= 0; at = nl + 1, nl = buf.indexOf(10, at)) out.push({ start: from + at, end: from + nl + 1, text: buf.toString('utf8', at, nl) })
  return out
}

/** Where the line that is open at `from` ends, or undefined when it has not ended yet. */
async function endOfLine(file: FileHandle, from: number): Promise<number | undefined> {
  for (let at = from; ;) {
    const buf = await bytes(file, at, READ_MAX)
    const nl = buf.indexOf(10)
    if (nl >= 0) return at + nl + 1
    if (buf.length < READ_MAX) return undefined
    at += buf.length
  }
}

const timeOf = (line: string): number => { const t = Date.parse(line.slice(0, ISO_LENGTH)); return Number.isNaN(t) ? 0 : t }
/** The line without the time written before it. */
const saidIn = (line: string): string => (timeOf(line) === 0 ? line : line.slice(ISO_LENGTH + 1))
function clock(ms: number): string {
  const d = new Date(ms)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
}

/** Follows the lines in order and says which are the body of a key: from its first line, or from any long one of base64, to the first that is neither. */
function keyWatch(): (said: string) => boolean {
  let inside = false
  return (said) => {
    const s = said.trim()
    if (/-----BEGIN [A-Z0-9 ]*KEY/.test(s)) { inside = !/-----END /.test(s); return true }
    if (/^[A-Za-z0-9+/=]{60,}$/.test(s)) return inside = true
    if (inside && /^(?:[A-Za-z0-9+/=]*|(?:Proc-Type|DEK-Info): .*)$/.test(s)) return true
    const last = inside && /-----END /.test(s)
    inside = false
    return last
  }
}

/** The secrets the recipe hands the process, to mask where it prints them. Nothing is read without them. */
export async function recipeSecrets(home: string, name: string): Promise<string[]> {
  let env: unknown
  try { env = (JSON.parse(await readFile(procCardPath(home, name), 'utf8')) as { env?: unknown }).env } catch {
    // The reason stays here: that of a file that does not parse quotes it.
    throw new FunctionError('failed', `Nothing was read: the card of ${name} cannot be read now, and it says what must be masked. Try again.`)
  }
  return Object.entries((env ?? {}) as Record<string, unknown>).flatMap(([k, v]) => (typeof v === 'string' && (looksSecretName(k) || looksSecretValue(v)) ? [v] : []))
}

/** `secrets`: the exact values that never leave, whatever their shape. */
export async function readProcOutput(home: string, ask: OutputAsk, secrets: readonly string[]): Promise<OutputAnswer> {
  const { name } = ask
  const max = Math.min(Math.max(1, ask.lines ?? LINES_DEFAULT), LINES_MAX)
  const given = ask.cursor === undefined ? undefined : cursorOf(ask.cursor)
  if (given && ask.run !== undefined && ask.run !== given.run) throw new FunctionError('invalid-input', 'Nothing was read: the cursor is of another run. Give one of the two.')
  const runs = await runsOf(home, name)
  if (runs.length === 0) throw new FunctionError('no-output', `${name} has no output kept: it never ran under the tether, or it was adopted and not restarted by it yet.`)
  if (ask.run !== undefined && !runs.includes(ask.run)) throw new FunctionError('no-output', `${name} has no output kept of run ${ask.run}; there is of ${runs.join(', ')}.`)
  const from = given && runs.includes(given.run) ? given : undefined
  const run = from?.run ?? ask.run ?? runs.at(-1)!

  const file = await open(procLogPath(home, name, run), 'r')
  try {
    const { size } = await file.stat()
    const cursor = from && await stands(file, size, from) ? from : undefined
    const begin = cursor ? cursor.end : Math.max(0, size - READ_MAX)
    const buf = await bytes(file, begin, Math.min(READ_MAX, size - begin))
    let lines = linesIn(buf, begin)
    // The first line of the last bytes began before them.
    if (!cursor && begin > 0) lines = lines.slice(1)
    if (lines.length === 0 && buf.length === READ_MAX) {
      const end = await endOfLine(file, begin)
      if (end !== undefined) lines = [{ start: end, end, text: TOO_LONG }]
    }

    const isKey = keyWatch()
    if (cursor && cursor.end > 0) isKey(saidIn((await bytes(file, cursor.start, Math.min(cursor.end - cursor.start, READ_MAX))).toString('utf8').trimEnd()))
    const keys = lines.map((l) => isKey(saidIn(l.text)))
    const shown = (i: number): string => {
      const { text } = lines[i]!
      const at = timeOf(text)
      const said = keys[i] ? MASK : redactText(saidIn(text), { secrets, home })
      return `${at === 0 ? '' : `${clock(at)} `}${said.length <= LINE_CHARS ? said : `${said.slice(0, LINE_CHARS)}…`}`
    }
    const out: string[] = []
    let chars = 0
    const fits = (line: string): boolean => (chars += line.length + 1) <= OUTPUT_CHARS
    let last: Line | undefined
    if (cursor) {
      for (let i = 0; i < lines.length && out.length < max; i++) {
        const line = shown(i)
        if (!fits(line)) break
        out.push(line)
        last = lines[i]
      }
    } else {
      for (let i = lines.length - 1; i >= 0 && out.length < max; i--) {
        const line = shown(i)
        if (!fits(line)) break
        out.unshift(line)
      }
      last = lines.at(-1)
    }
    const next: Cursor = last ? { run, start: last.start, end: last.end, at: timeOf(last.text) } : cursor ?? { run, start: 0, end: 0, at: 0 }
    return {
      run, runs, output: out.join('\n'), lines: out.length, cursor: cursorText(next),
      more: cursor !== undefined && last !== undefined && last.end < size && (out.length < lines.length || begin + buf.length < size),
      earlier: cursor === undefined && (begin > 0 || out.length < lines.length),
      ...(given && !cursor ? { reset: true as const } : {}),
    }
  } finally { await file.close() }
}
