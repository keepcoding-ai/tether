// Colouring of fenced code by an injected asynchronous tokenizer (the app gives Monaco's; the engine never imports it).
// The decorations are synchronous, so results land in a cache and a state effect asks for a rebuild when they arrive:
//   - a block is keyed by (language, text): an unchanged block is never tokenized again, an edited one only once per text;
//   - a result that comes back for a text no longer on screen is dropped (the block changed or scrolled away meanwhile);
//   - while an edited block waits, its unchanged lines keep the colours they had (looked up by line text), so typing
//     in a block does not make it flash plain.
import type { MdToken } from './syntax.ts'

/** Tokens of a piece of code, one list per line, offsets relative to the start of that line. */
export type CodeLineTokens = MdToken[][]

/**
 * Asynchronous colourer of fenced code: `lang` is the canonical name (fenceLanguage), `code` the block's text.
 * Returns null at once for a language it does not colour; the promise may also resolve to null.
 */
export type CodeTokens = (lang: string, code: string) => Promise<CodeLineTokens | null> | null

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', node: 'javascript',
  py: 'python', py3: 'python', python3: 'python',
  sh: 'shell', bash: 'shell', zsh: 'shell', ksh: 'shell', shellscript: 'shell',
  ps: 'powershell', ps1: 'powershell', psm1: 'powershell', pwsh: 'powershell',
  bat: 'bat', cmd: 'bat', batch: 'bat',
  yml: 'yaml',
  jsonc: 'json', json5: 'json',
  htm: 'html', xhtml: 'html',
  svg: 'xml', xsd: 'xml', xsl: 'xml',
  md: 'markdown',
  cfg: 'ini', conf: 'ini', properties: 'ini',
}

/** The canonical language of a fence's info word (`py` → python, `ps1` → powershell…); other names lower-cased as given. */
export function fenceLanguage(lang: string): string {
  const key = lang.trim().toLowerCase().replace(/^\./, '')
  return LANGUAGE_ALIASES[key] ?? key
}

/** One coloured run of a line as a span-per-token colourer renders it: the text it covers and its CSS class. */
export interface CodeSpan { text: string; cls: string }

/**
 * Per-line tokens from the spans a colourer rendered for `code`, checked against the code itself: a line whose spans do
 * not spell it exactly (a colourer that rewrote a tab or a control character) gets no tokens. Spans of class `skip`
 * (the theme's default foreground) are left out, the text keeps the editor's own colour there.
 */
export function lineTokensFromSpans(lines: readonly (readonly CodeSpan[])[], code: string, skip = 'mtk1'): CodeLineTokens {
  const source = code.split('\n')
  return source.map((text, i) => {
    const spans = lines[i]
    if (!spans || spans.map(s => s.text).join('') !== text) return []
    const out: MdToken[] = []
    let at = 0
    for (const s of spans) {
      const to = at + s.text.length
      if (s.cls && s.cls !== skip && to > at) out.push({ from: at, to, cls: s.cls })
      at = to
    }
    return out
  })
}

/** Line tokens as ranges of the whole code (offsets relative to its start), clipped to each line. */
export function codeRanges(lines: CodeLineTokens, code: string): MdToken[] {
  const out: MdToken[] = []
  let start = 0
  const source = code.split('\n')
  for (let i = 0; i < source.length; i++) {
    const len = source[i]!.length
    for (const t of lines[i] ?? []) {
      const a = Math.max(0, t.from), b = Math.min(len, t.to)
      if (a < b) out.push({ from: start + a, to: start + b, cls: t.cls })
    }
    start += len + 1
  }
  return out
}

const keyOf = (lang: string, code: string): string => `${lang}\u0000${code}`

/**
 * Results of an asynchronous colourer for the blocks on screen. Call `begin()` before each decoration pass and `get()`
 * for every block it meets; `onReady` fires (once per arriving result) when a rebuild would show something new.
 */
export class AsyncCodeCache {
  private readonly done = new Map<string, MdToken[] | null>()
  private readonly pending = new Set<string>()
  private wanted = new Set<string>()
  /** Last known tokens of a line by (language, line text): what an edited block shows while it waits. */
  private readonly lineMemo = new Map<string, MdToken[]>()
  private epoch = 0
  private disposed = false
  private readonly onReady: () => void
  private readonly limit: number
  private readonly lineLimit: number

  constructor(onReady: () => void, limit = 64, lineLimit = 4096) {
    this.onReady = onReady
    this.limit = limit
    this.lineLimit = lineLimit
  }

  /** A new decoration pass starts: only the blocks it asks for count as on screen. */
  begin(): void {
    this.wanted = new Set()
  }

  /**
   * Ranges (relative to the code) for a block, or null for "nothing from the colourer" (unknown language, or still
   * waiting with no line known): the caller then colours as it would without one.
   */
  get(provider: CodeTokens, lang: string, code: string): MdToken[] | null {
    const key = keyOf(lang, code)
    this.wanted.add(key)
    if (this.done.has(key)) {
      const hit = this.done.get(key)!
      this.done.delete(key)
      this.done.set(key, hit)
      return hit
    }
    if (!this.pending.has(key)) {
      let result: Promise<CodeLineTokens | null> | null
      try {
        result = provider(lang, code)
      } catch {
        result = null
      }
      if (!result) {
        this.store(key, null)
        return null
      }
      this.pending.add(key)
      const epoch = this.epoch
      const settle = (lines: CodeLineTokens | null): void => {
        if (epoch !== this.epoch) return
        this.pending.delete(key)
        if (this.disposed || !this.wanted.has(key)) return
        if (lines) this.remember(lang, code, lines)
        this.store(key, lines ? codeRanges(lines, code) : null)
        this.onReady()
      }
      result.then(settle, () => settle(null))
    }
    return this.interim(lang, code)
  }

  /** Forget every result (the colours they name changed, as on a theme switch); answers still on the way are dropped. */
  clear(): void {
    this.epoch++
    this.done.clear()
    this.pending.clear()
    this.lineMemo.clear()
  }

  dispose(): void {
    this.disposed = true
    this.clear()
  }

  private store(key: string, tokens: MdToken[] | null): void {
    this.done.delete(key)
    if (this.done.size >= this.limit) this.done.delete(this.done.keys().next().value!)
    this.done.set(key, tokens)
  }

  private remember(lang: string, code: string, lines: CodeLineTokens): void {
    code.split('\n').forEach((text, i) => {
      const key = keyOf(lang, text)
      this.lineMemo.delete(key)
      if (this.lineMemo.size >= this.lineLimit) this.lineMemo.delete(this.lineMemo.keys().next().value!)
      this.lineMemo.set(key, lines[i] ?? [])
    })
  }

  private interim(lang: string, code: string): MdToken[] | null {
    let known = false
    const lines = code.split('\n').map(text => {
      const hit = this.lineMemo.get(keyOf(lang, text))
      if (hit) known = true
      return hit ?? []
    })
    return known ? codeRanges(lines, code) : null
  }
}
