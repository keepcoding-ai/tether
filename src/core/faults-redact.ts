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
const TOKEN_SHAPES = /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{8,}|[sr]k_(?:live|test)_[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_\w{10,}|glpat-[\w-]{10,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|xox[a-z]-[\w-]{8,}|A[KS]IA[0-9A-Z]{12,}|AIza[\w-]{20,}|ya29\.[\w-]{10,}|eyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]+)*)/g
/** `scheme://user:password@` and `scheme://token@`: the whole userinfo goes. */
const URL_USERINFO = /(?<=[A-Za-z0-9+.-]:\/\/)[^/\s"'?#]+@/g
/** A header that carries a credential: everything after it goes, to the end of the line or of its quotes. */
const CREDENTIAL_HEADER = /((?<![\w-])(?:proxy-authorization|authorization|set-cookie|cookie|x-api-key)["']?[ \t]*[:=][ \t]*["']?)[^\r\n"']+/gi
const AUTH_SCHEME = /(?<![\w-])(Bearer|Basic)[ \t]+(?!\[)[A-Za-z0-9+/=_.~-]{6,}/gi
/**
 * `name=value`, `name: value`, `"name": "value"`, `\"name\":\"value\"`; the name decides. Name and value are matched apart:
 * after a harmless name (`Error:`, `https:`) the scan goes on at the value's start, so `env: API_KEY=x` is still seen.
 * The look-behind keeps the scan linear.
 */
const NAMED = /(?<![\w.-])([A-Za-z_][\w.-]*)((?:\\*["'])?[ \t]*(?:=>|[:=])[ \t]*)/g
const VALUE = /(\\+)(["'])(?:(?!(?<!\\)\1\2)[^\r\n])*(?:(?<!\\)\1\2)?|"(?:\\.|[^"\\\r\n])*"?|'(?:\\.|[^'\\\r\n])*'?|[^\s"',;&{}()[\]<>]+/y
/** A bare password may hold commas and brackets: it goes on to a space, a quote, `;` or `&`. */
const BARE_PASSWORD = /[^\s"',;&{}()[\]<>][^\s"';&]*/y
const PASSWORD_NAME = /passw|passphrase|pwd|pgpass|(?:^|[_.-])pass$/i
const SECRET_FLAG = /(?<![\w-])(--?[A-Za-z][\w-]*)([ \t]+)("[^"\r\n]*"|'[^'\r\n]*'|[^\s"'-][^\s"']*)/g
/** Terminal colours and other escape sequences, raw or written out (`\u001b[32m`): they split a name from its value. */
const ANSI = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b\r\n]*(?:\x07|\x1b\\)?|\x1b[ -/]*[0-~]|\\+(?:u001[bB]|x1[bB]|033)\[[0-9;]*m/g
/** Characters the report and the screen drop (see `shownText`): left in, one splits a secret from the rules and is gone
 * when the person or the agent reads it. Tab and line breaks stay. */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu
const CONTROLS = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g
/** `-u name:password`, `--user=name:password` (curl). A `uid:gid` pair of numbers stays. */
const USER_PASSWORD = /(?<![\w-])((?:-u|--user)(?:[ \t]+|=)(["']?)(?!\d+:\d)[^\s:"'/\\]{2,}:)(?!\/\/)(?:(?<=["'][^\s"']*)[^"'\r\n]+|[^\s"']+)/g
/** `-uname:password` glued, read only on a line that calls curl (`-update:x` elsewhere is not a login). */
const CURL_LINE = /^.*(?<![\w.-])curl(?:\.exe)?(?![\w.-]).*$/gm
const GLUED_USER_PASSWORD = /([ \t]-u(["']?)(?!\d+:\d)[^\s:"'/\\=]+:)(?!\/\/)(?:(?<=["'][^\s"']*)[^"'\r\n]+|[^\s"']+)/g
/** `-p<value>` glued is a password only on a line that calls a mysql tool (`gcc -pthread`, `-p3000` stay elsewhere). */
const MYSQL_LINE = /^.*(?<![\w.-])(?:mysql|mariadb)[\w-]*(?:\.exe)?(?![\w.]).*$/gm
const GLUED_PASSWORD = /(?<=[ \t]-p)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"']+)/g
/** `?code=` of an OAuth redirect. Only in a query string: `code: ENOENT` and `exit code=1` are ordinary. */
const QUERY_CODE = /([?&#]code=)[^&#\s"'\[]{8,}/g
/** The shape of a bare AWS secret access key: 40 characters of base64, `/` included. `isRandomKey` tells it from a path. */
const AWS_SECRET = /(?<![A-Za-z0-9+/=_.\\-])(?!\/)[A-Za-z0-9+/]{40}(?![A-Za-z0-9+/=_\\-]|\.\w)/g
const LONG_WORD = /[A-Za-z0-9+=_-]{32,}/g
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|json)$/i

/** `C:\Users\name`, `/c/Users/name`, `/mnt/c/users/name`, JSON-escaped and URL-encoded drives: the folder becomes `~`. */
const DRIVE_USER_FOLDER = /(?:(?<![A-Za-z])[A-Za-z](?::|%3A)|\/mnt\/[a-z](?![\w-])|(?<![\w.-])\/[a-z](?=\/))[\\/]+[Uu][Ss][Ee][Rr][Ss][\\/]+(?:[^\\/\r\n"'<>|:*?]{1,40}?(?=[\\/])|(?:[A-Z\u00C0-\u00DE][^\\/\s"'<>|:*?,;()[\]]*(?: (?:(?:de|da|do|das|dos) )?[A-Z\u00C0-\u00DE][A-Za-z\u00C0-\u00FF-]*(?![\w:.\\/\u00C0-\u00FF-])){1,3})|[^\\/\s"'<>|:*?,;()[\]]+)/g
/** `\\wsl$\Distro\home\name`, `\\server\homes\name`: a network share that holds user folders. */
const UNC_USER_FOLDER = /(?<![\w.$:\\/-])(?:\\{2,}|\/\/)[\w.$-]+(?:[\\/]+[\w.$-]+){0,3}?[\\/]+(?:homes?|users)[\\/]+(?:[^\\/\r\n"'<>|:*?]{1,40}?(?=[\\/])|[^\\/\s"'<>|:*?,;()[\]]+)/gi
/** The same folders with URL-encoded separators (`c%3A%5CUsers%5Cname`, `%2Fhome%2Fname`). */
const ENCODED_USER_FOLDER = /(?:(?<![A-Za-z])[A-Za-z](?::|%3A)(?:%5C|%2F)+Users|%2F(?:home|Users))(?:%5C|%2F)+(?:(?!%5C|%2F)[^\\/\s"'<>|:*?&#])+/gi
/** `/Users/name` and `/home/name` without a drive. Exact case, so a `/api/users/1` route stays. */
const USER_FOLDER = /(?:[\\/]+Users|(?<![\w.-])[\\/]+home)[\\/]+(?:[^\\/\r\n"'<>|:*?]{1,40}?(?=[\\/])|[^\\/\s"'<>|:*?,;()[\]]+)/g
/** The same folder flattened into a name (`C--Users-name-project`). */
const FLAT_USER_FOLDER = /(?<![A-Za-z])[A-Za-z]--Users-[^-\\/\s"']+/g

const OPENER: Record<string, string> = { ')': '(', ']': '[', '}': '{', '>': '<' }

/** Drops the punctuation around the value (`(password=x), …`); a bracket opened inside the value is part of it. */
function trimClosers(v: string): string {
  let end = v.length
  for (; end > 1; end--) {
    const c = v[end - 1]!
    const open = OPENER[c]
    if (c !== ',' && c !== '.' && (open === undefined || v.lastIndexOf(open, end - 2) >= 0)) break
  }
  return v.slice(0, end)
}

/** The value to mask at `at`, or nothing when this name and separator are not a secret's assignment. */
function secretValueAt(text: string, at: number, name: string, sep: string): string | undefined {
  if (!looksSecretName(name) || text.startsWith(MASK, at)) return undefined
  // `TokenError: message` names an error class, `auth.ts:12:3` a source position: neither is an assignment.
  if (sep.includes(':') && /(?:Error|Exception)$/.test(name)) return undefined
  VALUE.lastIndex = at
  let value = VALUE.exec(text)?.[0]
  if (value === undefined || (SOURCE_FILE.test(name) && /^\d/.test(value)) || /^(?:Bearer|Basic)$/i.test(value)) return undefined
  if (PASSWORD_NAME.test(name) && !/^\\*["']/.test(value)) {
    BARE_PASSWORD.lastIndex = at
    value = trimClosers(BARE_PASSWORD.exec(text)?.[0] ?? value)
  }
  return value
}

function maskNamed(text: string): string {
  let out = ''
  let done = 0
  NAMED.lastIndex = 0
  for (let m = NAMED.exec(text); m !== null; m = NAMED.exec(text)) {
    const at = NAMED.lastIndex
    const value = secretValueAt(text, at, m[1]!, m[2]!)
    if (value === undefined) continue
    out += text.slice(done, at) + MASK
    done = NAMED.lastIndex = at + value.length
  }
  return out + text.slice(done)
}

/** A random key changes between lower, upper, digit and sign all the time; a path or a camel-case name seldom does. */
function isRandomKey(s: string): boolean {
  if (!/[a-z]/.test(s) || !/[A-Z]/.test(s) || !/\d/.test(s)) return false
  const kinds = [...s].map(c => (/[a-z]/.test(c) ? 0 : /[A-Z]/.test(c) ? 1 : /\d/.test(c) ? 2 : 3))
  const changes = kinds.filter((k, i) => i > 0 && k !== kinds[i - 1]).length
  return changes / (s.length - 1) >= 0.4
}

function homePattern(home: string): RegExp | undefined {
  const parts = home.split(/[\\/]+/).filter(p => p !== '')
  if (parts.length < 2) return undefined
  const body = parts.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+')
  return new RegExp(`${/^[\\/]/.test(home) ? '[\\\\/]+' : ''}${body}(?![\\w-])`, 'gi')
}

export function redactText(text: string, opts: RedactOptions = {}): string {
  // Invisible characters go before the escape sequences and controls after: a sequence starts with one.
  let out = text.replace(INVISIBLE, '').replace(ANSI, '').replace(CONTROLS, '')
  const secrets = (opts.secrets ?? []).filter(s => s.length >= MIN_SECRET_LENGTH).sort((a, b) => b.length - a.length)
  for (const s of secrets) out = out.split(s).join(MASK)
  out = out
    .replace(PRIVATE_KEY, MASK)
    .replace(URL_USERINFO, `${MASK}@`)
    .replace(CREDENTIAL_HEADER, `$1${MASK}`)
    .replace(AUTH_SCHEME, `$1 ${MASK}`)
    .replace(TOKEN_SHAPES, MASK)
    .replace(USER_PASSWORD, `$1${MASK}`)
    .replace(CURL_LINE, line => line.replace(GLUED_USER_PASSWORD, `$1${MASK}`))
    .replace(MYSQL_LINE, line => line.replace(GLUED_PASSWORD, MASK))
    .replace(QUERY_CODE, `$1${MASK}`)
  out = maskNamed(out)
    .replace(SECRET_FLAG, (m, flag: string, sep: string) => (looksSecretName(flag) ? `${flag}${sep}${MASK}` : m))
    .replace(LONG_WORD, word => (looksSecretValue(word) ? MASK : word))
    .replace(AWS_SECRET, word => (isRandomKey(word) ? MASK : word))
  const own = opts.home ? homePattern(opts.home) : undefined
  if (own) out = out.replace(own, '~')
  return out.replace(UNC_USER_FOLDER, '~').replace(ENCODED_USER_FOLDER, '~').replace(DRIVE_USER_FOLDER, '~').replace(USER_FOLDER, '~').replace(FLAT_USER_FOLDER, '~')
}
