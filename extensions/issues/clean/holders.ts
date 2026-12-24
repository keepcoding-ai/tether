// Who keeps a folder or a file from being removed. It only looks, and never ends a process. Windows, without admin rights:
//   cwd    a process whose current directory is inside, read from its own memory (the PEB; for a 32-bit process, its 32-bit PEB)
//   image  a process whose program is inside
//   open   a process with a file of it open or loaded (told by the Restart Manager), or a folder of it (a watcher; told by the
//          kernel, since the Restart Manager knows files only)
// Naming the user of one file costs from 5 to 400 ms, so what is in use is found first: an open that shares nothing is refused at
// once for it, and is closed at once for the rest. Only what was refused is asked about.
// What it cannot see: a process of another account or an elevated one (counted in `blind`), and what lies past the bounds below.
// So an empty answer is "I do not know", not "nobody". Every call is synchronous: this belongs in a short-lived process, not in a
// loop that serves others.
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename } from 'node:path'
import { surviveKoffiExit } from '../../../src/exec/koffi-exit.ts'
import { keyOf, within } from './guards.ts'
import { childOf, long } from './walk.ts'

export interface Holder { pid: number; /** Birth of the process in ms (0 when not told): with the pid, it names one process for good. */ startedAt: number; name: string; how: 'cwd' | 'open' | 'image' }
export interface Held { holders: Holder[]; /** Processes whose current directory could not be read; `all` when this system is not looked at. */ blind: number | 'all' }
export type HolderFinder = (path: string) => Promise<Held>

/** Entries looked at, and for how long. */
const SEEN_MAX = 20_000
const LOOK_MS = 1000
/** Files in use asked of the Restart Manager, and folders asked of the kernel, for at most this long. */
const FILES_MAX = 50
const FOLDERS_MAX = 10
const FOLDERS_MS = 800

type Fn = (...args: unknown[]) => unknown
const requireNative = createRequire(typeof __filename === 'string' ? __filename : import.meta.url)

const PROCESS_QUERY_INFORMATION = 0x0400
const PROCESS_VM_READ = 0x0010
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000 // a Windows constant name: secret-guard:allow
const ProcessBasicInformation = 0
const ProcessWow64Information = 26
const DRIVE_REMOTE = 4
const DELETE = 0x00010000
const FILE_WRITE_DATA = 2
const FILE_READ_ATTRIBUTES = 0x80
const SHARE_ALL = 7
const OPEN_EXISTING = 3
/** FILE_FLAG_BACKUP_SEMANTICS (a folder opens too) and FILE_FLAG_OPEN_REPARSE_POINT (a link is itself). */
const AS_IT_IS = 0x02200000
const FileProcessIdsUsingFileInformation = 47 // a Windows constant name: secret-guard:allow
const ERROR_SHARING_VIOLATION = 32
const ERROR_MORE_DATA = 234
const RM_PROCESS_INFO_BYTES = 668 // { DWORD pid; FILETIME start; WCHAR app[256]; WCHAR service[64]; DWORD type, status, session; BOOL restartable }
const FILETIME_EPOCH_MS = 11_644_473_600_000

let api: ReturnType<typeof loadApi> | undefined
function loadApi() {
  if (process.arch !== 'x64' && process.arch !== 'arm64') throw new Error(`unsupported architecture: ${process.arch}`) // the offsets below are 64-bit
  const koffi = requireNative('koffi') as { load(name: string): { func(signature: string): Fn } }
  const k = koffi.load('kernel32.dll')
  const nt = koffi.load('ntdll.dll')
  const rm = koffi.load('rstrtmgr.dll')
  surviveKoffiExit()
  return {
    listPids: k.func('int __stdcall K32EnumProcesses(void *pids, uint32_t bytes, void *needed)'),
    open: k.func('intptr_t __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)'),
    close: k.func('int __stdcall CloseHandle(intptr_t h)'),
    read: k.func('int __stdcall ReadProcessMemory(intptr_t h, uintptr_t at, void *data, size_t len, void *read)'),
    image: k.func('int __stdcall QueryFullProcessImageNameW(intptr_t h, uint32_t flags, void *text, void *len)'),
    times: k.func('int __stdcall GetProcessTimes(intptr_t h, void *created, void *exited, void *kernel, void *user)'),
    createFile: k.func('intptr_t __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *sa, uint32_t disposition, uint32_t flags, intptr_t template)'),
    lastError: k.func('uint32_t __stdcall GetLastError()'),
    queryFile: nt.func('int32_t __stdcall NtQueryInformationFile(intptr_t h, void *status, void *data, uint32_t len, int what)'),
    driveType: k.func('uint32_t __stdcall GetDriveTypeW(str16 root)'),
    query: nt.func('int32_t __stdcall NtQueryInformationProcess(intptr_t h, int what, void *data, uint32_t len, void *needed)'),
    rmStart: rm.func('uint32_t __stdcall RmStartSession(void *session, uint32_t flags, void *key)'),
    rmEnd: rm.func('uint32_t __stdcall RmEndSession(uint32_t session)'),
    rmRegister: rm.func('uint32_t __stdcall RmRegisterResources(uint32_t session, uint32_t files, str16 *names, uint32_t apps, void *a, uint32_t services, void *s)'),
    rmList: rm.func('uint32_t __stdcall RmGetList(uint32_t session, void *needed, void *count, void *list, void *reasons)'),
  }
}
const native = (): ReturnType<typeof loadApi> => (api ??= loadApi())

function pids(): number[] {
  for (let size = 4096; ; size *= 2) {
    const list = Buffer.alloc(size * 4)
    const needed = Buffer.alloc(4)
    if (!native().listPids(list, list.length, needed)) throw new Error('EnumProcesses failed')
    const bytes = needed.readUInt32LE(0)
    if (bytes < list.length) return Array.from({ length: bytes / 4 }, (_, i) => list.readUInt32LE(i * 4)).filter((p) => p > 4) // 0 and 4 are the system itself
  }
}

function memory(h: unknown, at: bigint, len: number): Buffer | undefined {
  const data = Buffer.alloc(len)
  const read = Buffer.alloc(8)
  return at !== 0n && native().read(h, at, data, len, read) && read.readBigUInt64LE(0) === BigInt(len) ? data : undefined
}

function cwdOf(h: unknown): string | undefined {
  const n = native()
  const wow = Buffer.alloc(8)
  if (Number(n.query(h, ProcessWow64Information, wow, wow.length, null)) !== 0) return undefined
  const peb32 = wow.readBigUInt64LE(0)
  let at: bigint | undefined
  let bytes = 0
  if (peb32 !== 0n) { // a 32-bit process keeps its current directory in its own PEB: the 64-bit one still says where it was born
    const params = memory(h, peb32 + 0x10n, 4)?.readUInt32LE(0)
    const text = params ? memory(h, BigInt(params) + 0x24n, 8) : undefined // UNICODE_STRING32 { u16 bytes, u16 max, u32 at }
    if (text) { bytes = text.readUInt16LE(0); at = BigInt(text.readUInt32LE(4)) }
  } else {
    const basic = Buffer.alloc(48)
    if (Number(n.query(h, ProcessBasicInformation, basic, basic.length, null)) !== 0) return undefined
    const params = memory(h, basic.readBigUInt64LE(8) + 0x20n, 8)?.readBigUInt64LE(0)
    const text = params ? memory(h, params + 0x38n, 16) : undefined // UNICODE_STRING { u16 bytes, u16 max, pad, u64 at }
    if (text) { bytes = text.readUInt16LE(0); at = text.readBigUInt64LE(8) }
  }
  return at === undefined || bytes === 0 ? undefined : memory(h, at, bytes)?.toString('utf16le')
}

function imageOf(h: unknown): string | undefined {
  const text = Buffer.alloc(32768 * 2)
  const len = Buffer.alloc(4)
  len.writeUInt32LE(32768, 0)
  return native().image(h, 0, text, len) ? text.toString('utf16le', 0, len.readUInt32LE(0) * 2) : undefined
}

const msOf = (filetime: bigint): number => (filetime === 0n ? 0 : Number(filetime / 10_000n) - FILETIME_EPOCH_MS)
function birthOf(h: unknown): number {
  const t = Buffer.alloc(32)
  return native().times(h, t, t.subarray(8), t.subarray(16), t.subarray(24)) ? msOf(t.readBigUInt64LE(0)) : 0
}

function withProcess<T>(pid: number, access: number, act: (h: unknown) => T): T | undefined {
  const h = native().open(access, 0, pid)
  if (Number(h) === 0) return undefined
  try { return act(h) } finally { native().close(h) }
}
const aboutPid = (pid: number): { name: string; startedAt: number } =>
  withProcess(pid, PROCESS_QUERY_LIMITED_INFORMATION, (h) => ({ name: basename(imageOf(h) ?? ''), startedAt: birthOf(h) })) ?? { name: '', startedAt: 0 } // a Windows constant name: secret-guard:allow

/** Paths as processes keep them may go through a link or an 8.3 name; a network drive is not asked, it could take a minute to answer. */
function insideOf(root: string): (path: string) => boolean {
  const known = new Map<string, boolean>()
  return (path) => {
    const key = keyOf(path)
    if (within(key, root)) return true
    let is = known.get(key)
    if (is === undefined) {
      is = false
      if (/^[a-z]:/.test(key) && native().driveType(`${key.slice(0, 2)}\\`) !== DRIVE_REMOTE) {
        try { is = within(keyOf(realpathSync.native(path)), root) } catch { /* gone or closed to us: its text is all there is */ }
      }
      known.set(key, is)
    }
    return is
  }
}

/** Someone has it open (or, for a program or a library, has it loaded: that refuses only who asks to write). */
function inUse(path: string, program: boolean): boolean {
  const n = native()
  const h = n.createFile(long(path), program ? DELETE | FILE_WRITE_DATA : DELETE, 0, null, OPEN_EXISTING, AS_IT_IS, 0)
  if (Number(h) === -1) return Number(n.lastError()) === ERROR_SHARING_VIOLATION
  n.close(h)
  return false
}

/** What is in use under `root`, itself included. Breadth first: what is near the root is likelier to be. */
function usedUnder(root: string): { files: string[]; folders: string[] } {
  const files: string[] = []
  const folders: string[] = []
  const until = performance.now() + LOOK_MS
  const file = (path: string): void => { if (files.length < FILES_MAX && inUse(path, /\.(exe|dll|node|pyd|ocx|com|scr)$/i.test(path))) files.push(path) }
  if (!lstatSync(long(root)).isDirectory()) { file(root); return { files, folders } }
  const todo = [root]
  let seen = 0
  for (let i = 0; i < todo.length && seen < SEEN_MAX && performance.now() < until; i++) {
    const dir = todo[i]!
    if (inUse(dir, false)) folders.push(dir)
    let entries
    try { entries = readdirSync(long(dir), { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      if (++seen > SEEN_MAX || performance.now() > until) break
      if (e.isDirectory()) todo.push(childOf(dir, e.name)) // readdir tells links apart, mounted volumes included
      else if (e.isFile()) file(childOf(dir, e.name))
    }
  }
  return { files, folders }
}

/** The processes with a handle to this very folder, told by the kernel. */
function folderUsers(path: string): number[] {
  const n = native()
  const h = n.createFile(long(path), FILE_READ_ATTRIBUTES, SHARE_ALL, null, OPEN_EXISTING, AS_IT_IS, 0)
  if (Number(h) === -1) return []
  try {
    const list = Buffer.alloc(8 + 8 * 1024) // { ULONG count; ULONG_PTR pids[] }
    if (Number(n.queryFile(h, Buffer.alloc(16), list, list.length, FileProcessIdsUsingFileInformation)) !== 0) return [] // a Windows constant name: secret-guard:allow
    return Array.from({ length: list.readUInt32LE(0) }, (_, i) => Number(list.readBigUInt64LE(8 + i * 8)))
  } finally { n.close(h) }
}

/** The processes the Restart Manager says are using these files. */
function openers(files: string[]): { pid: number; startedAt: number }[] {
  if (files.length === 0) return []
  const n = native()
  const session = Buffer.alloc(4)
  if (Number(n.rmStart(session, 0, Buffer.alloc(66))) !== 0) return []
  const s = session.readUInt32LE(0)
  try {
    if (Number(n.rmRegister(s, files.length, files, 0, null, 0, null)) !== 0) return []
    const needed = Buffer.alloc(4)
    const count = Buffer.alloc(4)
    for (let room = 16, tries = 0; tries < 4; tries++) {
      const list = Buffer.alloc(room * RM_PROCESS_INFO_BYTES)
      count.writeUInt32LE(room, 0)
      const code = Number(n.rmList(s, needed, count, list, Buffer.alloc(4)))
      if (code === 0) return Array.from({ length: count.readUInt32LE(0) }, (_, i) => ({ pid: list.readUInt32LE(i * RM_PROCESS_INFO_BYTES), startedAt: msOf(list.readBigUInt64LE(i * RM_PROCESS_INFO_BYTES + 4)) }))
      if (code !== ERROR_MORE_DATA) return []
      room = needed.readUInt32LE(0) + 8
    }
    return []
  } finally { n.rmEnd(s) }
}

/** Who holds `path` (a real path). */
export const holders: HolderFinder = async (path) => {
  if (process.platform !== 'win32') return { holders: [], blind: 'all' }
  const inside = insideOf(keyOf(path))
  const out: Holder[] = []
  const cwds = new Set<string>()
  let blind = 0
  for (const pid of pids()) {
    const cwd = withProcess(pid, PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, cwdOf)
    if (cwd === undefined) blind++
    const image = withProcess(pid, PROCESS_QUERY_LIMITED_INFORMATION, imageOf) // a Windows constant name: secret-guard:allow
    const how: Holder['how'][] = []
    if (cwd !== undefined && inside(cwd)) { how.push('cwd'); cwds.add(keyOf(cwd)) }
    if (image !== undefined && inside(image)) how.push('image')
    if (how.length > 0) { const about = aboutPid(pid); for (const h of how) out.push({ pid, startedAt: about.startedAt, name: about.name, how: h }) }
  }
  const used = usedUnder(path)
  const opened = (pid: number, startedAt?: number): void => {
    if (out.some((h) => h.pid === pid && h.how !== 'cwd')) return // its own program, or said already
    const about = aboutPid(pid)
    out.push({ pid, startedAt: startedAt ?? about.startedAt, name: about.name, how: 'open' })
  }
  for (const o of openers(used.files)) opened(o.pid, o.startedAt)
  const until = performance.now() + FOLDERS_MS
  for (const dir of used.folders.filter((d) => !cwds.has(keyOf(d))).slice(0, FOLDERS_MAX)) { // a current directory explains itself
    if (performance.now() > until) break
    for (const pid of folderUsers(dir)) opened(pid)
  }
  return { holders: out, blind }
}
