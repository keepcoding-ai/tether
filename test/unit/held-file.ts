// A file another process has open, as an antivirus or a reader does: Windows refuses to rename over it meanwhile.
import { spawn } from 'node:child_process'

export interface Holder { release(): Promise<void> }
/** Opens `file` in a process of its own, for `ms` or until the release. `share`: what the others may do meanwhile, besides reading. */
export async function hold(file: string, share: 'Delete' | 'None', ms?: number): Promise<Holder> {
  const script = `$f = [IO.File]::Open($env:HELD_FILE, 'Open', 'Read', ${share === 'Delete' ? "'Read, Delete'" : "'Read'"}); [Console]::Out.WriteLine('held'); `
    + `${ms === undefined ? '[void][Console]::In.ReadLine()' : `Start-Sleep -Milliseconds ${ms}`}; $f.Close()`
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, HELD_FILE: file }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  child.stdin.on('error', () => { /* it had ended by itself */ })
  const ended = new Promise<void>((r) => { child.once('close', () => { r() }) })
  await new Promise<void>((resolve, reject) => { child.stdout.once('data', () => { resolve() }); child.once('close', () => { reject(new Error('the holder ended before it held')) }) })
  return { release: async () => { child.stdin.end('\n'); await ended } }
}
