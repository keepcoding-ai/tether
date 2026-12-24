// The person's account at an organization, as the hands keeps it: what tether understands of `hands agents`, `hands login` and
// `hands logout`, with no process and no disk (who runs them: app/main/hands-account-main.ts).
//
// The credential belongs to the hands alone (<TETHER_HOME>/hands/data): nothing here reads, takes or returns it. tether keeps
// one thing, the organization's address, in <TETHER_HOME>/hands/account.json.
//
// `hands agents --json` answers in JSON on stdout, the reason of a failure in words on stderr. `hands login` has no JSON: it
// writes for people, on stderr. tether ships one exact version of the hands, so its words are read here (`readLogin`,
// `loginEnd`, `failureOf`), and a text that is not recognized is an error of its own ('not-understood'), never a guess.
import { redactText } from '../core/faults-redact.ts'

export interface HandsAgent { id: string; name: string }

export type HandsProblemKind =
  /** No key for this address in this tether: the person has to sign in. */
  | 'no-account'
  /** There was a key and the organization no longer takes it: sign in again. */
  | 'expired'
  /** No network, or the address did not answer (in time, or as an organization's server). */
  | 'unreachable'
  /** The tether has no hands to run. */
  | 'hands-missing'
  /** The hands answered something this version does not read. */
  | 'not-understood'
  | 'invalid-address'
  /** A sign-in is already going on. */
  | 'busy'
  /** The code was refused in the browser. */
  | 'denied'
  /** Nobody confirmed the code in time. */
  | 'code-expired'
  /** Someone else confirmed the code than the person this address already has a key for. */
  | 'other-person'
  /** Signed out here, but the organization did not confirm the key is over. */
  | 'not-revoked'

/** `message` is ready for the screen; it never carries text of the hands or of the server. */
export interface HandsProblem { kind: HandsProblemKind; message: string }

const MESSAGES: Record<HandsProblemKind, string> = {
  'no-account': 'Entre na sua conta para ver os seus agentes.',
  expired: 'A sua entrada venceu. Entre de novo para ver os seus agentes.',
  unreachable: 'Não consegui falar com a sua organização. Confira o endereço e a internet, e tente de novo.',
  'hands-missing': 'Falta uma peça do tether para falar com a sua organização. Reinstale o tether.',
  'not-understood': 'A organização respondeu algo que o tether não entendeu. Tente de novo; se continuar, atualize o tether.',
  'invalid-address': 'Esse endereço não serve. Use o endereço da sua organização, começando com https://.',
  busy: 'Já há uma entrada em andamento.',
  denied: 'A entrada foi recusada no navegador.',
  'code-expired': 'O código venceu antes da confirmação. Tente entrar de novo.',
  'other-person': 'Quem confirmou no navegador não é a pessoa desta conta. Para trocar de pessoa, saia da conta e entre de novo.',
  'not-revoked': 'Você saiu da conta neste computador, mas a organização não confirmou o fim do acesso. Avise quem cuida dela.',
}

export function handsProblem(kind: HandsProblemKind): HandsProblem {
  return { kind, message: MESSAGES[kind] }
}

/**
 * Where the account stands. `out`: signed out (`address`: the last one used, to fill the field). `entering`: a sign-in is going
 * on; `code` and `url` come once the hands has them, and `browserOpened` says the hands opened the browser there itself.
 * `in`: signed in at `address`; `agents` is absent until the first list, and an empty list is an account with no agents.
 * `problem`: why the last operation did not work.
 */
export type HandsAccountState =
  | { state: 'out'; address?: string; problem?: HandsProblem }
  | { state: 'entering'; address: string; code?: string; url?: string; browserOpened?: boolean }
  | { state: 'in'; address: string; agents?: HandsAgent[]; problem?: HandsProblem }

export type HandsAgentsResult = { ok: true; address: string; agents: HandsAgent[] } | { ok: false; problem: HandsProblem }
/** Signing in answers as soon as the hands is running; the code and the end come through the state. */
export type HandsSignInResult = { ok: true } | { ok: false; problem: HandsProblem }
/** `problem` with `ok: true`: signed out here, with something left on the organization's side ('not-revoked'). */
export type HandsSignOutResult = { ok: true; problem?: HandsProblem } | { ok: false; problem: HandsProblem }

// ---- the address ----

const LOOPBACK = new Set(['localhost', '127.0.0.1'])

/**
 * The organization's address as an origin (scheme, host, port), or undefined when it is not one tether may use: https, or http
 * on this machine only. Typed with no scheme it is https (http on this machine). An address with a user or password in it is refused.
 */
export function handsOrigin(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined
  const typed = input.trim()
  if (!typed || typed.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(typed)) return undefined
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed)
  const local = /^(?:localhost|127\.0\.0\.1)(?:[:/?#]|$)/i.test(typed)
  let url: URL
  try { url = new URL(hasScheme ? typed : `${local ? 'http' : 'https'}://${typed}`) } catch { return undefined }
  if (url.username || url.password || !url.hostname) return undefined
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) return undefined
  return url.origin
}

// ---- the remembered address ----

export function accountFileText(address: string): string {
  return `${JSON.stringify({ v: 1, address }, null, 2)}\n`
}

/** The address in the file; undefined for no file, a broken one, or an address tether would not use. */
export function parseAccountFile(text: string | undefined): string | undefined {
  if (text === undefined) return undefined
  try { return handsOrigin((JSON.parse(text) as { address?: unknown } | null)?.address) } catch { return undefined }
}

// ---- the commands ----

export type HandsAccountCommand = 'agents' | 'login' | 'logout'

/** The arguments; the address is always one of its own, right after -H. */
export function accountArgs(command: HandsAccountCommand, address: string): string[] {
  return command === 'agents' ? ['agents', '-H', address, '--json'] : [command, '-H', address]
}

// ---- the text of the hands ----

const ANSI = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b\r\n]*(?:\x07|\x1b\\)?|\x1b[ -/]*[0-~]/g
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

/** Text of a terminal as plain lines: no colours, no control or direction characters, trimmed. */
export function plainLines(raw: string): string[] {
  return raw.replace(ANSI, '').replace(/\r\n?/g, '\n').replace(UNSEEN, '').split('\n').map((l) => l.trim())
}

const DETAIL_MAX = 300

/** What may go to tether's own log of a text of the hands: one short line, with keys, e-mails, codes and queries masked. */
export function safeDetail(raw: string): string {
  const line = plainLines(raw).filter(Boolean).join(' | ')
    .replace(/\b(?:sup|soul)_[A-Za-z0-9_-]+/g, '[…]')
    .replace(/[^\s@<>"']+@[^\s@<>"']+/g, '[…]')
    .replace(/\?[^\s"'|]*/g, '?[…]')
    .replace(/\b[A-Z0-9]{3,}(?:-[A-Z0-9]{3,})+\b/g, '[…]')
  return redactText(line).slice(0, DETAIL_MAX)
}

export interface LoginCode {
  code: string
  url: string
  /** The hands opened the browser there (it does so only for an address it accepts for this organization). */
  browserOpened: boolean
  validForMs: number
}

/** `asking`: the hands has not said the code yet. `unreadable`: it says it waits for the approval, and the code or address was not found. */
export type LoginReading = { step: 'asking' } | { step: 'code'; login: LoginCode } | { step: 'unreadable' }

const USER_CODE = /^[A-Z0-9-]{4,32}$/
const DEFAULT_VALID_MS = 10 * 60_000

/** What `hands login` has said so far. The last line counts only when it is complete: the text comes in pieces. */
export function readLogin(stderr: string): LoginReading {
  const lines = plainLines(stderr.slice(0, stderr.lastIndexOf('\n') + 1)).filter(Boolean)
  // The last thing it writes before it waits: with it, everything about the code is out.
  const waiting = lines.findIndex((l) => /^waiting for approval\b/i.test(l))
  if (waiting < 0) return { step: 'asking' }
  const said = lines.slice(0, waiting)
  const label = said.findIndex((l) => /^your code$/i.test(l))
  const code = label < 0 ? undefined : said[label + 1]
  const typed = said.map((l) => /^open (https?:\/\/\S+?)(?: and enter it)?$/i.exec(l)?.[1]).find((u) => u !== undefined)
  if (!code || !USER_CODE.test(code) || !typed || !URL.canParse(typed)) return { step: 'unreadable' }
  const valid = /valid for (\d+) (second|minute)s?\b/i.exec(lines[waiting]!)
  const validForMs = valid ? Number(valid[1]) * (valid[2]!.toLowerCase() === 'minute' ? 60_000 : 1000) : DEFAULT_VALID_MS
  return { step: 'code', login: { code, url: new URL(typed).href, browserOpened: said.some((l) => /tried to open your browser/i.test(l)), validForMs } }
}

/** How a `hands login` that ended by itself went: undefined = signed in. */
export function loginEnd(exitCode: number | null, stderr: string): HandsProblem | undefined {
  if (exitCode === 0) return plainLines(stderr).some((l) => /^(?:signed in\b|now using house\b)/i.test(l)) ? undefined : handsProblem('not-understood')
  const said = wordsOf(stderr)
  if (/\bthe login was denied\b/i.test(said)) return handsProblem('denied')
  if (/\bthe sign-in at\b.*\bexpired\b|\blogin code expired\b/i.test(said)) return handsProblem('code-expired')
  if (/\bit was approved by\b|\bkeys of more than one person\b/i.test(said)) return handsProblem('other-person')
  const problem = failureOf(stderr)
  // A sign-in needs no key: these two are about a list, and here they would only confuse.
  return problem.kind === 'no-account' || problem.kind === 'expired' ? handsProblem('not-understood') : problem
}

/** How a `hands logout` went. `kept`: the hands no longer uses the key, but it is not known to be over on the server. */
export function logoutEnd(exitCode: number | null, stderr: string): 'out' | 'kept' | HandsProblem {
  if (exitCode === 0) return 'out'
  const said = wordsOf(stderr)
  if (/\bSTILL VALID on the server\b/i.test(said)) return 'kept'
  if (/\bno access key held\b/i.test(said)) return 'out'
  return failureOf(stderr)
}

/** The sentences only: addresses and folders carry words of their own (a host named `network`, a folder named `401`). */
function wordsOf(raw: string): string {
  return plainLines(raw).filter(Boolean).join('\n').replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>').replace(/(?:\b[A-Za-z]:)?(?:[\\/][^\\/\s,;:]+)+/g, '<path>')
}

/** Why the server takes no key, by the code it answers (its key resolution) or the hands' own words. */
const REFUSED = /\b(?:unauthorized|unauthenticated|key_\w+|identity_revoked|channel_(?:revoked|required|person_invalid)|dpop_(?:required|key_mismatch|replay)|invalid_dpop_proof|invalid_login_sub)\b|\banswered 40[13]\b|\baccess key (?:was revoked|expired)\b|\bis bound to this device's key\b/i
const NO_KEY = /\bno access key\b|\bis waiting to be revoked\b/i
const NO_ANSWER = /\bfetch failed\b|\bunable to connect\b|\bcouldn't reach the host\b|\bno Supervisor found\b|\bdid not answer\b|\btimed? ?out\b|\btimeout\b|\bE(?:CONN\w+|NOTFOUND|AI_AGAIN|TIMEDOUT|HOSTUNREACH|NETUNREACH|PIPE)\b|\bsocket\b|\bcertificate\b|\b\w+_unavailable\b|\bidentity_unverifiable\b|\banswered 5\d\d\b|\bHTTP 5\d\d\b/i

/** The reason of a failed command, by its words. */
export function failureOf(stderr: string): HandsProblem {
  const said = wordsOf(stderr)
  if (NO_KEY.test(said)) return handsProblem('no-account')
  // Before the refusals: `dpop_replay_unavailable` is the server busy, not a key that is over.
  if (NO_ANSWER.test(said)) return handsProblem('unreachable')
  if (REFUSED.test(said)) return handsProblem('expired')
  return handsProblem('not-understood')
}

// ---- the list ----

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.replace(UNSEEN, '').trim() || undefined : undefined)

/** The agents of `hands agents --json`; undefined when it is not that list. An entry with no id is not an agent and is left out. */
export function parseHandsAgents(stdout: string): HandsAgent[] | undefined {
  let rows: unknown
  try { rows = JSON.parse(stdout) } catch { return undefined }
  if (!Array.isArray(rows)) return undefined
  const agents: HandsAgent[] = []
  for (const row of rows as unknown[]) {
    if (!row || typeof row !== 'object') continue
    const id = text((row as { id?: unknown }).id)
    if (id && !agents.some((a) => a.id === id)) agents.push({ id, name: text((row as { persona_name?: unknown }).persona_name) ?? id })
  }
  // Rows, and not one of them an agent: the format is another.
  return rows.length && !agents.length ? undefined : agents
}
