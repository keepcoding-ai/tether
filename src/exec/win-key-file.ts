// A key file born private on Windows: CreateFileW receives the final DACL (the user and SYSTEM, protected), so the file never
// exists, not for an instant, with an entry for another account (whoever opens a handle in such an instant keeps it through any
// later restriction). node:fs cannot pass a security descriptor, so this goes through koffi, loaded on the first call and only
// on Windows. The calls are synchronous: only the executor's operations (ops-os.ts) import this file.
//
// The handle stays open from the birth to the end of the rename, sharing reads only: nobody can open the file to write, delete
// or rename it, whatever rights the folder gives, so the name cannot be swapped before the key is in place. The key is written
// and the file renamed through that same handle (SetFileInformationByHandle), never through the staged path.
import { createRequire } from 'node:module'
import { resolve, toNamespacedPath } from 'node:path'
import { keyDaclProblem } from '../core/private-dir-core.ts'

type Fn = (...args: unknown[]) => unknown
interface Koffi {
  load(name: string): { func(signature: string): Fn }
  address(ptr: unknown): bigint
  decode(ptr: unknown, type: string, length: number): unknown
}

const GENERIC_WRITE = 0x40000000
const DELETE = 0x00010000
const READ_CONTROL = 0x00020000
const FILE_SHARE_READ = 1
const CREATE_NEW = 1
const FILE_ATTRIBUTE_NORMAL = 0x80
const SDDL_REVISION_1 = 1
const DACL_SECURITY_INFORMATION = 4
const FileRenameInfo = 3
const FileDispositionInfo = 4
const FileRenameInfoEx = 22
const RENAME_REPLACE = 1
const RENAME_POSIX = 2
const ERROR_ACCESS_DENIED = 5
const ERROR_SHARING_VIOLATION = 32
/**
 * How long a refused rename is tried again. The key being replaced is held at times by a reader without delete sharing, or by the
 * system itself (seen under load: the only holder was pid 4), and renames were seen refused for up to 1 s, by any way of renaming.
 */
const RENAME_PATIENCE_MS = 5000
const RENAME_RETRY_MS = 50

const requireNative = createRequire(import.meta.url)

let api: ReturnType<typeof loadApi> | undefined
function loadApi() {
  if (process.platform !== 'win32') throw new Error('só no Windows')
  if (process.arch !== 'x64' && process.arch !== 'arm64') throw new Error(`arquitetura sem suporte: ${process.arch}`) // the structures below are 64-bit
  let koffi: Koffi
  try { koffi = requireNative('koffi') as Koffi } catch (e) { throw new Error(`o koffi não carregou: ${(e as Error).message.split('\n')[0]}`) }
  const k = koffi.load('kernel32.dll')
  const a = koffi.load('advapi32.dll')
  return {
    koffi,
    createFile: k.func('intptr_t __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *sa, uint32_t disposition, uint32_t flags, intptr_t template)'),
    writeFile: k.func('int __stdcall WriteFile(intptr_t h, void *data, uint32_t len, void *written, void *overlapped)'),
    setInfo: k.func('int __stdcall SetFileInformationByHandle(intptr_t h, int what, void *data, uint32_t len)'),
    closeHandle: k.func('int __stdcall CloseHandle(intptr_t h)'),
    lastError: k.func('uint32_t __stdcall GetLastError()'),
    localFree: k.func('void * __stdcall LocalFree(void *p)'),
    sddlToSd: a.func('int __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(str16 sddl, uint32_t revision, _Out_ void **sd, void *size)'), // a Windows function name: secret-guard:allow
    sdToSddl: a.func('int __stdcall ConvertSecurityDescriptorToStringSecurityDescriptorW(void *sd, uint32_t revision, uint32_t what, _Out_ void **text, void *len)'), // a Windows function name: secret-guard:allow
    getSecurity: a.func('int __stdcall GetKernelObjectSecurity(intptr_t h, uint32_t what, void *sd, uint32_t len, void *needed)'),
  }
}
const native = (): ReturnType<typeof loadApi> => (api ??= loadApi())

const failed = (call: string): Error => new Error(`${call} falhou (erro ${String(native().lastError())} do Windows)`)

/** The DACL of an open file, as SDDL, asked of its handle. */
function daclOf(handle: number): string {
  const n = native()
  const sd = Buffer.alloc(65536) // the largest a DACL can be
  if (!n.getSecurity(handle, DACL_SECURITY_INFORMATION, sd, sd.length, Buffer.alloc(4))) throw failed('GetKernelObjectSecurity')
  const out: unknown[] = [null]
  if (!n.sdToSddl(sd, SDDL_REVISION_1, DACL_SECURITY_INFORMATION, out, null)) throw failed('ConvertSecurityDescriptorToStringSecurityDescriptorW') // secret-guard:allow
  try { return String(n.koffi.decode(out[0], 'char16_t', -1)) } finally { n.localFree(out[0]) }
}

/**
 * Creates `path` (CREATE_NEW: an existing file, planted or left, fails) already private to `sid` and SYSTEM, owned by `sid`,
 * and returns its open handle. The DACL is read back from the handle (a volume without ACLs, FAT, ignores the one it was given):
 * anything but private removes the file and throws. The caller ends the handle with placeKeyFile or dropKeyFile.
 */
export function createPrivateFile(path: string, sid: string): number {
  if (!/^S-1-\d+(-\d+)+$/.test(sid)) throw new Error('não consegui ler o SID do usuário atual')
  const n = native()
  const sd: unknown[] = [null]
  if (!n.sddlToSd(`O:${sid}D:P(A;;FA;;;${sid})(A;;FA;;;SY)`, SDDL_REVISION_1, sd, null)) throw failed('ConvertStringSecurityDescriptorToSecurityDescriptorW') // secret-guard:allow
  let handle: number
  try {
    // SECURITY_ATTRIBUTES { DWORD nLength; void *lpSecurityDescriptor; BOOL bInheritHandle = 0 (no child process gets it) }
    const sa = Buffer.alloc(24)
    sa.writeUInt32LE(sa.length, 0)
    sa.writeBigUInt64LE(n.koffi.address(sd[0]), 8)
    handle = Number(n.createFile(toNamespacedPath(resolve(path)), GENERIC_WRITE | DELETE | READ_CONTROL, FILE_SHARE_READ, sa, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, 0))
    if (handle === -1) throw failed('CreateFileW')
  } finally {
    n.localFree(sd[0])
  }
  try {
    const problem = keyDaclProblem(daclOf(handle), sid)
    if (problem) throw new Error(problem)
    return handle
  } catch (e) {
    dropPrivateFile(handle)
    throw e
  }
}

/** Deletes the file behind the handle and closes it. */
export function dropPrivateFile(handle: number): void {
  const n = native()
  n.setInfo(handle, FileDispositionInfo, Buffer.from([1]), 1)
  n.closeHandle(handle)
}

/** FILE_RENAME_INFO (64-bit): flags or ReplaceIfExists, RootDirectory (null), FileNameLength in bytes, FileName. */
function renameInfo(flags: number, to: string): Buffer {
  const name = Buffer.from(toNamespacedPath(resolve(to)), 'utf16le')
  const info = Buffer.alloc(20 + name.length + 2)
  info.writeUInt32LE(flags, 0)
  info.writeUInt32LE(name.length, 16)
  name.copy(info, 20)
  return info
}

/** 0, or the Windows error. The POSIX rename replaces a file a reader still holds open; a volume without it gets the plain one. */
function renameTo(handle: number, to: string): number {
  const n = native()
  const posix = renameInfo(RENAME_REPLACE | RENAME_POSIX, to)
  if (n.setInfo(handle, FileRenameInfoEx, posix, posix.length)) return 0
  const plain = renameInfo(RENAME_REPLACE, to)
  return n.setInfo(handle, FileRenameInfo, plain, plain.length) ? 0 : Number(n.lastError()) || -1
}

/**
 * Writes `text` through the handle, renames the file to `path` (replacing what is there) and closes the handle. On a failure
 * the file is deleted and this throws. The handle is spent either way.
 */
export async function placePrivateFile(handle: number, path: string, text: string): Promise<void> {
  const n = native()
  try {
    const data = Buffer.from(text, 'utf8')
    const written = Buffer.alloc(4)
    if (!n.writeFile(handle, data, data.length, written, null)) throw failed('WriteFile')
    if (written.readUInt32LE(0) !== data.length) throw new Error('a escrita ficou pela metade')
    const deadline = performance.now() + RENAME_PATIENCE_MS
    for (;;) {
      const error = renameTo(handle, path)
      if (error === 0) break
      if (performance.now() > deadline || (error !== ERROR_ACCESS_DENIED && error !== ERROR_SHARING_VIOLATION)) throw new Error(`a troca do arquivo falhou (erro ${error} do Windows)`)
      await new Promise((r) => setTimeout(r, RENAME_RETRY_MS))
    }
  } catch (e) {
    dropPrivateFile(handle)
    throw e
  }
  n.closeHandle(handle)
}
