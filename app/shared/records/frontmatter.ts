// A small front matter codec, without a dependency. It writes a small, valid YAML (strings in double quotes in JSON style, lists in
// flow style, multi-line text as a `|` block) and reads, besides that, plain and single-quoted scalars, block lists, and `|`
// and `>` blocks. Anything it does not know how to read as a flat key (nested maps, anchors) is left out of the model. The body
// after the closing fence is kept byte for byte. Shared by the extensions that keep records as markdown files.

/** A front matter value: a text or a list of texts. */
export type Scalar = string | string[]

export type Meta = Record<string, Scalar>
export interface Parsed { meta: Meta; body: string; /** The file had a front matter. */ has: boolean }

const KEY_RE = /^([A-Za-z_][\w.-]*):(?:[ \t]+(.*))?$/
const BLOCK_RE = /^([|>])([+-]?)(\d?)([+-]?)\s*(?:#.*)?$/
const FENCE_OPEN_RE = /^﻿?---[ \t]*\r?\n/
const FENCE_CLOSE_RE = /^---[ \t]*$/

// ---------------------------------------------------------------------------------------------------------------------
// reading

/** Reads one quoted or plain scalar; `rest` is what follows it on the line (the caller ignores it). */
function scalar(raw: string): { value: string; rest: string } {
  const s = raw.trim()
  if (s.startsWith('"')) {
    for (let i = 1; i < s.length; i++) {
      if (s[i] === '\\') { i++; continue }
      if (s[i] === '"') {
        const lit = s.slice(0, i + 1)
        try { return { value: JSON.parse(lit) as string, rest: s.slice(i + 1) } } catch { return { value: lit.slice(1, -1), rest: s.slice(i + 1) } }
      }
    }
    return { value: s.slice(1), rest: '' }
  }
  if (s.startsWith("'")) {
    let out = ''
    for (let i = 1; i < s.length; i++) {
      if (s[i] === "'") {
        if (s[i + 1] === "'") { out += "'"; i++; continue }
        return { value: out, rest: s.slice(i + 1) }
      }
      out += s[i]
    }
    return { value: out, rest: '' }
  }
  const plain = s.replace(/\s+#.*$/, '').trim()
  return { value: plain === '~' || plain === 'null' ? '' : plain, rest: '' }
}

function flowList(inner: string): string[] {
  const items: string[] = []
  let s = inner.trim()
  while (s !== '') {
    let item: string
    if (s.startsWith('"') || s.startsWith("'")) {
      const r = scalar(s)
      item = r.value
      s = r.rest.trim()
      if (s.startsWith(',')) s = s.slice(1).trim()
    } else {
      const comma = s.indexOf(',')
      const chunk = comma === -1 ? s : s.slice(0, comma)
      item = scalar(chunk).value
      s = comma === -1 ? '' : s.slice(comma + 1).trim()
    }
    if (item !== '') items.push(item)
  }
  return items
}

function leading(line: string): number {
  let n = 0
  while (line[n] === ' ') n++
  return n
}

/** Splits a text into the front matter lines and the body (byte for byte). */
function split(text: string): { lines: string[]; body: string } | undefined {
  const open = FENCE_OPEN_RE.exec(text)
  if (!open) return undefined
  let pos = open[0].length
  const lines: string[] = []
  for (;;) {
    const nl = text.indexOf('\n', pos)
    const end = nl === -1 ? text.length : nl
    const raw = text.slice(pos, end)
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (FENCE_CLOSE_RE.test(line)) return { lines, body: nl === -1 ? '' : text.slice(nl + 1) }
    lines.push(line)
    if (nl === -1) return undefined
    pos = nl + 1
  }
}

export function parseFrontmatter(text: string): Parsed {
  const sp = split(text)
  if (!sp) return { meta: {}, body: text, has: false }
  const { lines } = sp
  const meta: Meta = {}
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (line.trim() === '' || /^\s*#/.test(line)) continue
    const m = KEY_RE.exec(line)
    if (!m) continue
    const key = m[1]!
    const rest = (m[2] ?? '').trim()
    const block = BLOCK_RE.exec(rest)
    if (block) {
      const [, style, c1, digit, c2] = block
      const chomp = c1 || c2
      let indent = digit ? Number(digit) : 0
      let j = i + 1
      if (!indent) {
        for (let k = i + 1; k < lines.length; k++) {
          if (lines[k]!.trim() !== '') { indent = leading(lines[k]!); break }
        }
      }
      const got: string[] = []
      if (indent > 0) {
        while (j < lines.length && (lines[j]!.trim() === '' || leading(lines[j]!) >= indent)) {
          got.push(lines[j]!.length >= indent ? lines[j]!.slice(indent) : '')
          j++
        }
      }
      let trailing = 0
      while (got.length > 0 && got[got.length - 1] === '') { got.pop(); trailing++ }
      let value: string
      if (style === '|') value = got.join('\n')
      else {
        value = ''
        let prevText = false
        for (const l of got) {
          if (l === '') { value += '\n'; prevText = false } else { if (prevText) value += ' '; value += l; prevText = true }
        }
      }
      if (value !== '') value += chomp === '-' ? '' : '\n'
      if (chomp === '+' && value !== '') value += '\n'.repeat(trailing)
      meta[key] = value
      i = j - 1
      continue
    }
    if (rest === '' || rest.startsWith('#')) {
      const items: string[] = []
      let j = i + 1
      for (; j < lines.length; j++) {
        const l = lines[j]!
        if (l.trim() === '' || /^\s*#/.test(l)) continue
        const lm = /^\s*-(?:[ \t]+(.*))?$/.exec(l)
        if (!lm) break
        const v = scalar(lm[1] ?? '').value
        if (v !== '') items.push(v)
      }
      if (j > i + 1 && lines.slice(i + 1, j).some((l) => /^\s*-/.test(l))) { meta[key] = items; i = j - 1 } else meta[key] = ''
      continue
    }
    if (rest.startsWith('[')) {
      let joined = rest
      let j = i
      while (!/\]\s*(?:#.*)?$/.test(joined) && j + 1 < lines.length) { j++; joined += ' ' + lines[j]!.trim() }
      const close = joined.lastIndexOf(']')
      meta[key] = flowList(joined.slice(1, close === -1 ? undefined : close))
      i = j
      continue
    }
    meta[key] = scalar(rest).value
  }
  return { meta, body: sp.body, has: true }
}

// ---------------------------------------------------------------------------------------------------------------------
// writing

// Control characters (but tab and newline) and the Unicode line separators cannot sit raw in a block: they go quoted.
const oddChars = (s: string): boolean => { for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if ((c < 32 && c !== 9 && c !== 10) || c === 127 || c === 0x2028 || c === 0x2029 || c === 0xfeff) return true } return false }

function canBlock(s: string): boolean {
  if (!s.includes('\n') || oddChars(s)) return false
  if (s.startsWith('\n') || s.startsWith(' ') || s.startsWith('\t') || s.endsWith('\n\n')) return false
  return true
}

// JSON leaves the line separators raw, and a key's line is not read past them.
const quote = (s: string): string => JSON.stringify(s).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`)

function writeValue(key: string, v: Scalar): string {
  if (Array.isArray(v)) return `${key}: [${v.map(quote).join(', ')}]`
  if (canBlock(v)) {
    const keepEnd = v.endsWith('\n')
    const body = (keepEnd ? v.slice(0, -1) : v).split('\n').map((l) => (l === '' ? '' : `  ${l}`)).join('\n')
    return `${key}: |${keepEnd ? '' : '-'}\n${body}`
  }
  return `${key}: ${quote(v)}`
}

const empty = (v: Scalar | undefined): boolean => v === undefined || v === '' || (Array.isArray(v) && v.length === 0)

/** `keep` names the keys written even when empty. */
export function stringifyFrontmatter(meta: Meta, body: string, keep: readonly string[] = []): string {
  const out: string[] = ['---']
  for (const [k, v] of Object.entries(meta)) if (!empty(v) || keep.includes(k)) out.push(writeValue(k, v))
  out.push('---')
  return out.join('\n') + '\n' + body
}

