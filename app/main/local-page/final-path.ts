// Where an OPEN file or folder really is, asked of its handle: the answer holds whatever is swapped on the disk meanwhile.
// When it cannot be told (koffi did not load, the call failed, a platform not listed) the file is refused. There is no second
// way on purpose: comparing device + file id after the opening is beaten by swapping the folder back and forth in time.
//   Windows  GetFinalPathNameByHandleW, long names and links resolved; only `\\?\X:\…` counts as local (not UNC, not a volume id)
//   Linux    /proc/self/fd/N
//   macOS    fcntl(F_GETPATH)
import { readlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import type { Platform } from './path-rules.ts'
import { Refused } from './refusal.ts'

/** Throws Refused('unverified') when the place cannot be told. */
export type FinalPath = (fd: number) => Promise<string>

type Fn = (...args: unknown[]) => unknown
export interface Koffi { load(name: string): { func(signature: string): Fn } }

export interface FinalPathDeps {
  platform: Platform
  koffi: () => Koffi
  readlink: (path: string) => Promise<string>
}

/** The bundled app is CommonJS (no import.meta.url); Node running the sources is ESM (no __filename). */
const loadKoffi = (): Koffi => createRequire(typeof __filename === 'string' ? __filename : import.meta.url)('koffi') as Koffi

const MAX_WIN32_CHARS = 32768
const MAX_DARWIN_BYTES = 1024
const F_GETPATH = 50

function windows(koffi: Koffi): (fd: number) => string | undefined {
  // Node's fd belongs to the C runtime inside this executable, which exports the way to its HANDLE.
  const handleOf = koffi.load(process.execPath).func('intptr_t uv_get_osfhandle(int fd)')
  const finalPath = koffi.load('kernel32.dll').func('uint32_t __stdcall GetFinalPathNameByHandleW(intptr_t h, _Out_ uint16_t *buf, uint32_t len, uint32_t flags)')
  return fd => {
    const handle = handleOf(fd)
    if (Number(handle) < 0) return undefined
    const buf = Buffer.alloc(MAX_WIN32_CHARS * 2)
    const length = Number(finalPath(handle, buf, MAX_WIN32_CHARS, 0))
    if (!(length > 0 && length < MAX_WIN32_CHARS)) return undefined
    const path = buf.toString('utf16le', 0, length * 2)
    return /^\\\\\?\\[A-Za-z]:\\/.test(path) ? path.slice(4) : undefined
  }
}

function darwin(koffi: Koffi): (fd: number) => string | undefined {
  const fcntl = koffi.load('/usr/lib/libSystem.B.dylib').func('int fcntl(int fd, int cmd, ...)')
  return fd => {
    const buf = Buffer.alloc(MAX_DARWIN_BYTES)
    if (Number(fcntl(fd, F_GETPATH, 'void *', buf)) !== 0) return undefined
    const end = buf.indexOf(0)
    return end > 0 && buf[0] === 0x2f ? buf.toString('utf8', 0, end) : undefined
  }
}

export function createFinalPath(deps: Partial<FinalPathDeps> = {}): FinalPath {
  const platform = deps.platform ?? process.platform
  const koffi = deps.koffi ?? loadKoffi
  const readLink = deps.readlink ?? readlink
  let native: ((fd: number) => string | undefined) | undefined
  const ask = async (fd: number): Promise<string | undefined> => {
    if (platform === 'linux') {
      const path = await readLink(`/proc/self/fd/${fd}`)
      return path.startsWith('/') ? path : undefined
    }
    if (platform === 'win32') native ??= windows(koffi())
    else if (platform === 'darwin') native ??= darwin(koffi())
    return native?.(fd)
  }
  return async fd => {
    let path: string | undefined
    try { path = await ask(fd) } catch { /* refused below */ }
    if (path === undefined) throw new Refused('unverified')
    return path
  }
}
