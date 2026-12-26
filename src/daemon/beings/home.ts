// The home of a being: the one folder, besides those of its panes, from which it attaches files in the channels. It is used for
// nothing else. Which folders may be one is decided here, when it is set, when the record is read and at each use.
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, relative, resolve } from 'node:path'

/** The folders a home may neither be nor hold: each as it is written and with its links resolved. */
export interface HomeLimits {
  /** The tether's data folder: a home may not be inside it either. */
  data: readonly string[]
  /** The profile folder of the account. */
  profile: readonly string[]
}

/** Why a folder cannot be a home. The message never repeats what was given. */
export class HomeRefused extends Error {
  readonly code = 'bad-home'
}

const written = async (folder: string): Promise<string[]> => {
  const plain = resolve(folder)
  return [...new Set([plain, await realpath(plain).catch(() => plain)])]
}

export const homeLimits = async (dataHome: string): Promise<HomeLimits> => ({ data: await written(dataHome), profile: await written(homedir()) })

/** `inner` is `outer`, or is inside it. */
function holds(outer: string, inner: string): boolean {
  const rel = relative(outer, inner)
  return !isAbsolute(rel) && rel.split(/[\\/]/)[0] !== '..'
}

/** Why the path cannot be a home, by its text alone; undefined when nothing in it says so. */
export function homeRefusal(path: unknown, limits: HomeLimits): string | undefined {
  if (typeof path !== 'string' || path === '' || /\p{Cc}/u.test(path)) return 'a pasta do ser precisa ser um caminho absoluto'
  if (/^[\\/]{2}/.test(path)) return 'a pasta do ser não pode ser um caminho de rede'
  if (!isAbsolute(path) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(path))) return 'a pasta do ser precisa ser um caminho absoluto'
  const folder = resolve(path)
  if (dirname(folder) === folder) return 'a pasta do ser não pode ser a raiz de um disco'
  if (limits.profile.some((p) => holds(folder, p))) return 'a pasta do ser não pode ser a pasta do usuário do computador, nem uma que a contém'
  if (limits.data.some((d) => holds(folder, d) || holds(d, folder))) return 'a pasta do ser não pode conter a pasta de dados do tether, nem estar dentro dela'
  return undefined
}

/** The folder with links resolved, once it is known to be a good home; HomeRefused otherwise. */
export async function checkedHome(path: unknown, limits: HomeLimits): Promise<string> {
  const assertAllowed = (p: unknown): void => { const why = homeRefusal(p, limits); if (why) throw new HomeRefused(why) }
  assertAllowed(path)
  const real = await realpath(resolve(path as string)).catch(() => { throw new HomeRefused('a pasta do ser não existe') })
  assertAllowed(real)
  if (!(await stat(real).catch(() => undefined))?.isDirectory()) throw new HomeRefused('a pasta do ser precisa ser uma pasta, e o caminho é de um arquivo')
  return real
}

/** The home as it can be used now: undefined when it is gone, or when a link put in its place leads elsewhere. */
export async function usableHome(home: string, limits: HomeLimits): Promise<string | undefined> {
  const real = await checkedHome(home, limits).catch(() => undefined)
  return real !== undefined && relative(home, real) === '' ? real : undefined
}
