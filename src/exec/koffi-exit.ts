// koffi flushes stderr when the process ends, and aborts it (exit code 0xC0000409 in place of the real one) when Windows cannot
// flush that handle, as with the null device of `stdio: 'ignore'`: the remote portal, a CLI run from a hook, the app relaunched
// by itself. A closed handle is fine for it, so a stderr that nobody reads is closed as the process leaves. Only the main thread
// hears the process' exit: whoever loads koffi in a worker calls this from the main thread.
import { createRequire } from 'node:module'
import { isMainThread } from 'node:worker_threads'

const STD_ERROR_HANDLE = -12
const ERROR_INVALID_HANDLE = 6

let armed = false
/** Windows: arms the closing of an unflushable stderr at the process' exit, once. Nothing in a worker or in another system. */
export function surviveKoffiExit(): void {
  if (armed || process.platform !== 'win32' || !isMainThread) return
  armed = true
  process.once('exit', () => { try { closeUnflushableStderr() } catch { /* no koffi, nothing to survive */ } })
}

function closeUnflushableStderr(): void {
  const koffi = createRequire(typeof __filename === 'string' ? __filename : import.meta.url)('koffi') as { load(name: string): { func(signature: string): (...args: unknown[]) => unknown } }
  const k = koffi.load('kernel32.dll')
  const lastError = k.func('uint32_t __stdcall GetLastError()')
  const stderr = k.func('intptr_t __stdcall GetStdHandle(int which)')(STD_ERROR_HANDLE)
  if (k.func('int __stdcall FlushFileBuffers(intptr_t h)')(stderr) || lastError() === ERROR_INVALID_HANDLE) return
  k.func('int __stdcall CloseHandle(intptr_t h)')(stderr)
}
