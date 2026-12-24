// What may never be removed, decided without touching the disk: the caller brings what it saw (the real path, the birth, a link on
// the way) and the places to keep, and gets a refusal (a code and its facts) or nothing. Every path is compared by its key, as
// given and as the disk resolves it, so neither an 8.3 name nor a junction hides a place.
import { win32, posix } from 'node:path'

export type Kind = 'folder' | 'file'
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }
export type Facts = Record<string, Json>

export type GuardCode =
  | 'relative' | 'network' | 'device' | 'bad-name' | 'drive-root'
  | 'home' | 'home-folder' | 'system' | 'tether-home' | 'protected' | 'others' | 'through-link' | 'git-internals' | 'older' | 'age-unknown'
export interface Refusal<C extends string = string> { code: C; facts: Facts }

/** What other live owners linked. */
export interface Others { path: string; whose: string }
/** The places to keep. Each list holds every form of a place: as given and as the disk resolves it. */
export interface Places {
  home: string[]
  tetherHome: string[]
  protected: string[]
  /** Windows, Program Files and the like: refused itself, inside and above. */
  system: string[]
  /** Refused itself and above; something inside is allowed. */
  systemRoots: string[]
  others: Others[]
}
export interface Seen {
  /** The target as asked. */
  given: string
  /** Its real path: the parent resolved by the disk, and its own name. */
  real: string
  /** The first link on the way to it (never the target itself). */
  throughLink?: string
  /** Birth of the target itself in ms; 0 when the file system does not tell. */
  born: number
  notBefore?: number
}

const isWin = process.platform === 'win32'

/** The form a path is compared by: one separator, none at the end, no `\\?\`, and one letter case on Windows. */
export function keyOf(path: string, win = isWin): string {
  if (!win) return posix.normalize(path).replace(/(?<=.)\/+$/, '')
  return win32.normalize(path.replace(/\//g, '\\').replace(/^\\\\\?\\(?=[a-z]:)/i, '')).replace(/\\+$/, '').toLowerCase()
}

/** `path` is `root` or is inside it (keys). */
export function within(path: string, root: string, win = isWin): boolean {
  const sep = win ? '\\' : '/'
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
}

/** What is wrong with the address itself, before the disk is asked anything. */
export function addressRefusal(path: string, win = isWin): Refusal<GuardCode> | undefined {
  const no = (code: GuardCode): Refusal<GuardCode> => ({ code, facts: { path } })
  if (path.includes('\0') || path.trim() === '') return no('bad-name')
  const slashed = win ? path.replace(/\//g, '\\') : path
  const plain = win ? slashed.replace(/^\\\\\?\\(?=[a-z]:\\)/i, '') : slashed
  if (win) {
    if (/^\\\\[?.]\\/.test(plain) || plain.startsWith('\\??\\')) return no('device')
    if (plain.startsWith('\\\\')) return no('network')
    if (!/^[a-z]:\\/i.test(plain)) return no('relative')
    if (/[:*?"<>|]/.test(plain.slice(2))) return no('bad-name') // a `:` would name a stream of a file
  } else if (!plain.startsWith('/')) return no('relative')
  const parts = plain.slice(win ? 3 : 1).split(win ? '\\' : '/').filter((p) => p !== '')
  if (parts.includes('.') || parts.includes('..')) return no('relative')
  return parts.length === 0 ? no('drive-root') : undefined
}

/** Folders of a person's home that are never a target themselves; what is inside them may be. */
const DOCUMENTS = ['Documents', 'Desktop', 'Downloads', 'Pictures', 'Music', 'Videos', 'Documentos', 'Área de Trabalho', 'Imagens', 'Músicas', 'Vídeos']
const HOME_CHILDREN = [
  ...DOCUMENTS, 'Favorites', 'Contacts', 'Links', 'Saved Games', 'Searches', 'Public', 'Library', 'Applications',
  'AppData', 'AppData/Local', 'AppData/LocalLow', 'AppData/Roaming', 'AppData/Local/Temp', 'AppData/Local/Programs', 'AppData/Local/Packages', 'AppData/Local/Microsoft',
  '.config', '.cache', '.local', '.local/share', '.local/state', '.local/bin', '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.claude', '.codex',
]

function homeChild(path: string, home: string, win: boolean): boolean {
  if (path === home || !within(path, home, win)) return false
  const rest = path.slice(home.length + 1).replace(/\\/g, '/').normalize('NFC')
  const same = (name: string): boolean => (win ? name.toLowerCase() : name) === rest
  if (HOME_CHILDREN.some(same)) return true
  const [first, ...more] = rest.split('/')
  // "OneDrive", "OneDrive - Company", and the document folders Windows moves into it.
  return /^onedrive( - .+)?$/i.test(first!) && (more.length === 0 || (more.length === 1 && DOCUMENTS.some((d) => d.toLowerCase() === more[0]!.toLowerCase())))
}

/** The pure decision: why this target is not to be removed, or nothing. */
export function guardRefusal(seen: Seen, places: Places, win = isWin): Refusal<GuardCode> | undefined {
  for (const path of [seen.given, seen.real]) {
    const bad = addressRefusal(path, win)
    if (bad) return { code: bad.code, facts: { path: seen.given, real: seen.real } }
  }
  if (seen.throughLink !== undefined) return { code: 'through-link', facts: { path: seen.given, link: seen.throughLink } }
  const mine = [...new Set([keyOf(seen.given, win), keyOf(seen.real, win)])]
  const no = (code: GuardCode, facts: Facts = {}): Refusal<GuardCode> => ({ code, facts: { path: seen.real, ...facts } })
  /** The target is the place or is above it. */
  const takes = (place: string): boolean => mine.some((m) => within(keyOf(place, win), m, win))
  const isIn = (place: string): boolean => mine.some((m) => within(m, keyOf(place, win), win))
  // Git answers nothing about its own folder: removing it, or part of it, would look clean.
  if (mine.some((m) => m.split(/[\\/]/).some((part) => part.toLowerCase() === '.git'))) return no('git-internals')
  for (const p of places.system) if (takes(p) || isIn(p)) return no('system', { place: p })
  for (const p of places.systemRoots) if (takes(p)) return no('system', { place: p })
  for (const p of places.home) if (takes(p)) return no('home', { place: p })
  for (const p of places.home) if (mine.some((m) => homeChild(m, keyOf(p, win), win))) return no('home-folder')
  for (const p of places.tetherHome) if (takes(p) || isIn(p)) return no('tether-home', { place: p })
  for (const p of places.protected) if (takes(p)) return no('protected', { place: p })
  const met = places.others.filter((o) => takes(o.path) || isIn(o.path))
  if (met.length > 0) return no('others', { others: met.slice(0, 20).map((o) => ({ path: o.path, whose: o.whose })), count: met.length })
  if (seen.notBefore !== undefined) {
    if (!(seen.born > 0)) return no('age-unknown', { notBefore: seen.notBefore })
    if (!(seen.born >= seen.notBefore)) return no('older', { born: Math.floor(seen.born), notBefore: seen.notBefore }) // a notBefore that is no number refuses too
  }
  return undefined
}
