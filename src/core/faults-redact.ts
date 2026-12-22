// Redaction of free text (error messages and stacks) before it is written to the fault registry. Pure. The rule leans to
// masking: a lost word costs little, a written secret cannot be taken back. `redact-args.ts` covers launch arguments; this
// file shares its idea of a secret name and adds the shapes that only show up in running text.
import { looksSecretName, looksSecretValue, MASK } from './redact-args.ts'

/** Exact secret values shorter than this are not searched for (too many false hits). */
export const MIN_SECRET_LENGTH = 8

export interface RedactOptions {
  /** Exact values to remove wherever they appear. */
  secrets?: readonly string[]
  /** The current user's home folder: removed whole even when its name has spaces. */
  home?: string
}

const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*KEY[A-Z0-9 ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g
const TOKEN_SHAPES = /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{8,}|[sr]k_(?:live|test)_[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_\w{10,}|glpat-[\w-]{10,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|xox[a-z]-[\w-]{8,}|A[KS]IA[0-9A-Z]{12,}|AIza[\w-]{20,}|eyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]+)*)/g
/** `scheme://user:password@` and `scheme://token@`: the whole userinfo goes. */
const URL_USERINFO = /(?<=[A-Za-z0-9+.-]:\/\/)[^/\s"'?#]+@/g
/** A header that carries a credential: everything after it goes, to the end of the line or of its quotes. */
const CREDENTIAL_HEADER = /((?<![\w-])(?:proxy-authorization|authorization|set-cookie|cookie|x-api-key)["']?[ \t]*[:=][ \t]*["']?)[^\r\n"']+/gi
const AUTH_SCHEME = /(?<![\w-])(Bearer|Basic)[ \t]+(?!\[)[A-Za-z0-9+/=_.~-]{6,}/gi
/** `name=value`, `name: value`, `"name": "value"`; the name decides. The look-behind keeps the scan linear. */
const NAMED_VALUE = /(?<![\w.-])([A-Za-z_][\w.-]*)(["']?[ \t]*(?:=>|[:=])[ \t]*)("(?:\\.|[^"\\\r\n])*"?|'(?:\\.|[^'\\\r\n])*'?|[^\s"',;&{}()[\]<>]+)/g
const SECRET_FLAG = /(?<![\w-])(--?[A-Za-z][\w-]*)([ \t]+)("[^"\r\n]*"|'[^'\r\n]*'|[^\s"'-][^\s"']*)/g
const LONG_WORD = /[A-Za-z0-9+=_-]{32,}/g
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|json)$/i

/** `C:\Users\name`, `/c/Users/name`, `/mnt/c/users/name`, JSON-escaped and URL-encoded drives: the folder becomes `~`. */
const DRIVE_USER_FOLDER = /(?:(?<![A-Za-z])[A-Za-z](?::|%3A)|\/mnt\/[a-z](?![\w-])|(?<![\w.-])\/[a-z](?=\/))[\\/]+[Uu][Ss][Ee][Rr][Ss][\\/]+(?:[^\\/\r\n"'<>|:*?]{1,40}?(?=[\\/])|[^\\/\s"'<>|:*?,;()[\]]+)/g
/** `/Users/name` and `/home/name` without a drive. Exact case, so a `/api/users/1` route stays. */
const USER_FOLDER = /(?:[\\/]+Users|(?<![\w.-])[\\/]+home)[\\/]+(?:[^\\/\r\n"'<>|:*?]{1,40}?(?=[\\/])|[^\\/\s"'<>|:*?,;()[\]]+)/g
/** The same folder flattened into a name (`C--Users-name-project`). */
const FLAT_USER_FOLDER = /(?<![A-Za-z])[A-Za-z]--Users-[^-\\/\s"']+/g

function maskNamed(match: string, name: string, sep: string, value: string): string {
  if (!looksSecretName(name)) return match
  // `TokenError: message` names an error class, `auth.ts:12:3` a source position: neither is an assignment.
  if (sep.includes(':') && /(?:Error|Exception)$/.test(name)) return match
  if (SOURCE_FILE.test(name) && /^\d/.test(value)) return match
  if (/^(?:Bearer|Basic)$/i.test(value) || value.startsWith(MASK.slice(0, -1))) return match
  return `${name}${sep}${MASK}`
}

function homePattern(home: string): RegExp | undefined {
  const parts = home.split(/[\\/]+/).filter(p => p !== '')
  if (parts.length < 2) return undefined
  const body = parts.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+')
  return new RegExp(`${/^[\\/]/.test(home) ? '[\\\\/]+' : ''}${body}(?![\\w-])`, 'gi')
}

export function redactText(text: string, opts: RedactOptions = {}): string {
  let out = text
  const secrets = (opts.secrets ?? []).filter(s => s.length >= MIN_SECRET_LENGTH).sort((a, b) => b.length - a.length)
  for (const s of secrets) out = out.split(s).join(MASK)
  out = out
    .replace(PRIVATE_KEY, MASK)
    .replace(URL_USERINFO, `${MASK}@`)
    .replace(CREDENTIAL_HEADER, `$1${MASK}`)
    .replace(AUTH_SCHEME, `$1 ${MASK}`)
    .replace(TOKEN_SHAPES, MASK)
    .replace(NAMED_VALUE, maskNamed)
    .replace(SECRET_FLAG, (m, flag: string, sep: string) => (looksSecretName(flag) ? `${flag}${sep}${MASK}` : m))
    .replace(LONG_WORD, word => (looksSecretValue(word) ? MASK : word))
  const own = opts.home ? homePattern(opts.home) : undefined
  if (own) out = out.replace(own, '~')
  return out.replace(DRIVE_USER_FOLDER, '~').replace(USER_FOLDER, '~').replace(FLAT_USER_FOLDER, '~')
}
