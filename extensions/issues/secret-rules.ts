// What a text of an issue may carry by accident before it leaves the machine: private keys, service tokens, passwords inside
// an address and passwords written out. Pure and linear: every repetition is bounded or anchored at the start of a word. A
// finding says where and what kind, never the text. Unlike `core/faults-redact.ts`, which masks generously, these rules
// refuse acts and ask the person, so ordinary prose has to pass.

export type SecretKind = 'chave-privada' | 'token' | 'senha-em-endereco' | 'senha-escrita'

/** Sure kinds refuse an act; the others are only asked about, in the migration. */
export const SURE_KIND: Record<SecretKind, boolean> = { 'chave-privada': true, token: true, 'senha-em-endereco': true, 'senha-escrita': false }

/** How the person reads each kind. */
export const KIND_WORDS: Record<SecretKind, string> = {
  'chave-privada': 'parece uma chave privada',
  token: 'parece um token de acesso',
  'senha-em-endereco': 'parece uma senha dentro de um endereço',
  'senha-escrita': 'parece uma senha escrita por extenso',
}

export const HIDDEN = '[segredo guardado só na máquina de origem]'

export interface SecretFinding { kind: SecretKind; start: number; end: number; sure: boolean }

type Span = { start: number; end: number }

// ---- private keys ------------------------------------------------------------------------------

const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z0-9 ]{0,40}-----/g
const PEM_END = /-----END [A-Z0-9 ]{0,80}-----/y
const PEM_GAP = /(?:[ \t\r\n>|]|\\[rn])+/y
const PEM_PART = /(?:Proc-Type|DEK-Info|Comment|Version):[^\r\n\\]*|[A-Za-z0-9+/=]+/y

function sticky(re: RegExp, text: string, at: number): string | undefined {
  re.lastIndex = at
  return re.exec(text)?.[0]
}

/** A header with key material after it. A header only mentioned in prose is not a key. */
function privateKeys(text: string): Span[] {
  const out: Span[] = []
  PEM_BEGIN.lastIndex = 0
  for (let m = PEM_BEGIN.exec(text); m !== null; m = PEM_BEGIN.exec(text)) {
    let at = PEM_BEGIN.lastIndex
    let body = 0
    for (;;) {
      const next = at + (sticky(PEM_GAP, text, at)?.length ?? 0)
      const end = sticky(PEM_END, text, next)
      if (end !== undefined) {
        if (body) body = next + end.length
        at = next + end.length
        break
      }
      const part = sticky(PEM_PART, text, next)
      if (part === undefined) break
      at = next + part.length
      if (part.length >= 16 && !part.includes(':')) body = at
    }
    if (body) out.push({ start: m.index, end: body })
    PEM_BEGIN.lastIndex = at
  }
  return out
}

// ---- tokens ------------------------------------------------------------------------------------

const TOKENS: readonly RegExp[] = [
  // LLM services (`sk-`, `sk-ant-`, `sk-proj-`): a digit or a long body, so a slug such as `sk-learn-...` stays.
  /(?<![A-Za-z0-9_-])sk-(?=[A-Za-z_-]{0,60}[0-9]|[A-Za-z0-9_]{32})[A-Za-z0-9_-]{20,}/g,
  /(?<![A-Za-z0-9_-])[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /(?<![A-Za-z0-9_-])(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|glpat-[\w-]{20,})/g,
  /(?<![A-Za-z0-9_-])(?:xox[abeoprs]-[A-Za-z0-9-]{16,}|xapp-[A-Za-z0-9-]{20,})/g,
  /(?<=hooks\.slack\.com\/services\/)T[A-Z0-9]{6,20}\/B[A-Z0-9]{6,20}\/[A-Za-z0-9]{20,}/g,
  /(?<![A-Za-z0-9_-])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9_-])(?:AIza[\w-]{35}|ya29\.[\w-]{30,})/g,
  /(?<![A-Za-z0-9_-])(?:npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,}|pypi-AgE[\w-]{40,})/g,
  /(?<![A-Za-z0-9_-])SG\.[\w-]{20,30}\.[\w-]{40,50}/g,
  /(?<![0-9])[0-9]{8,10}:AA[\w-]{33}(?![\w-])/g,
  // JWT: three parts, the first two being JSON in base64.
  /(?<![A-Za-z0-9_-])eyJ[\w-]{8,}\.eyJ[\w-]{4,}\.[\w-]{8,}/g,
]

function tokens(text: string): Span[] {
  const out: Span[] = []
  for (const re of TOKENS) for (const m of text.matchAll(re)) out.push({ start: m.index, end: m.index + m[0].length })
  return out
}

// ---- password in an address --------------------------------------------------------------------

const ADDRESS = /(?<=[A-Za-z0-9+.-]:\/\/[^\s/@:"'<>?#]{0,100}:)[^\s/"'<>?#]{1,200}(?=@)/g
/** What stands where a password would be, in an example. */
const STAND_IN = /^(?:[$%{[(<].*|(.)\1*|pass|password|passwd|pwd|senha|secret|token)$/i

function inAddress(text: string): Span[] {
  const out: Span[] = []
  // Only the text with `://` pays for the look-behind.
  if (!text.includes('://')) return out
  for (const m of text.matchAll(ADDRESS)) if (!STAND_IN.test(m[0])) out.push({ start: m.index, end: m.index + m[0].length })
  return out
}

// ---- written out -------------------------------------------------------------------------------

/** `name=`, `name: `, `"name": `, `**Name:** `; the name decides afterwards. */
const ASSIGNED = /(?<![\w.-])([A-Za-z_][\w.-]{0,80})["'`*]{0,3}[ \t]{0,4}(?::=|=>|[:=])\*{0,2}[ \t]{0,4}/g
const NAME = /senha|segredo|passw(?:or)?d|passwd|passphrase|pwd|token|secret|api[_.-]?key|access[_.-]?key|private[_.-]?key|credential/i
const VALUE = /"([^"\r\n]{1,200})"|'([^'\r\n]{1,200})'|`([^`\r\n]{1,200})`|([^\s"'`,;&]{1,200})/y
/** A reference, an example, a path, a link or a date, not a value. */
const NOT_A_VALUE = /^(?:[<$%{[(/\\~]|\.{1,2}[/\\]|https?:\/\/|process\.env|import\.meta|os\.environ|\d{4}-\d\d-\d\d|[A-Za-z_][\w?]*(?:\.[A-Za-z_]\w*)*[([]|[A-Za-z_]\w*\??(?:\.[A-Za-z_]\w*\??)+$)|^(.)\1*$/

function writtenOut(text: string): Span[] {
  const out: Span[] = []
  // Where the last value read ends: a name inside it is part of it, and no character is read as a value twice.
  let read = 0
  for (const m of text.matchAll(ASSIGNED)) {
    const name = m[1]!
    // `PWD` is the working folder.
    if (m.index < read || name === 'PWD' || !NAME.test(name)) continue
    const at = m.index + m[0].length
    VALUE.lastIndex = at
    const v = VALUE.exec(text)
    if (!v) continue
    read = VALUE.lastIndex
    const quoted = v[1] ?? v[2] ?? v[3]
    const value = quoted ?? v[4]!.replace(/(?<![.)\]}:])[.)\]}:]{1,8}$/, '')
    // A secret has no spaces, is not short and mixes in a digit or a sign; a word of prose or a type name does not.
    if (value.length < 6 || /\s/.test(value) || !/[0-9!@#$%^&*+=]/.test(value) || NOT_A_VALUE.test(value)) continue
    const start = at + (quoted === undefined ? 0 : 1)
    out.push({ start, end: start + value.length })
  }
  return out
}

// ---- the two acts ------------------------------------------------------------------------------

/** The secrets of `text`, in order and without overlap; where two rules meet, the surer one names the piece. */
export function secretsIn(text: string): SecretFinding[] {
  const found: SecretFinding[] = []
  const add = (kind: SecretKind, spans: Span[]) => {
    for (const s of spans) found.push({ kind, start: s.start, end: s.end, sure: SURE_KIND[kind] })
  }
  add('chave-privada', privateKeys(text))
  add('token', tokens(text))
  add('senha-em-endereco', inAddress(text))
  add('senha-escrita', writtenOut(text))
  // A stable sort: at the same start, the order above decides.
  found.sort((a, b) => a.start - b.start)
  const out: SecretFinding[] = []
  for (const f of found) {
    const last = out.at(-1)
    if (!last || f.start >= last.end) out.push(f)
    else {
      if (f.sure && !last.sure) Object.assign(last, { kind: f.kind, sure: true })
      last.end = Math.max(last.end, f.end)
    }
  }
  return out
}

/** `text` with each finding replaced; `findings` may be any subset of `secretsIn(text)`, in any order. */
export function hideSecrets(text: string, findings: readonly Span[]): string {
  let out = ''
  let done = 0
  for (const f of [...findings].sort((a, b) => a.start - b.start)) {
    if (f.start >= done) out += text.slice(done, f.start) + HIDDEN
    done = Math.max(done, f.end)
  }
  return out + text.slice(done)
}
