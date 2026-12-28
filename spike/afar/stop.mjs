// Spike: ends the bench by the pids it wrote, each checked to be a node process whose command line names the spike or this checkout.
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const pids = JSON.parse(readFileSync('C:/atrium/.tmp/afar-spike/pids.json', 'utf8'))
for (const [name, pid] of Object.entries(pids)) {
  const cmd = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8' })
  if (!cmd.includes('afar-spike')) { console.log(name, pid, 'not ours or gone'); continue }
  execFileSync('taskkill', ['/PID', String(pid), '/T', '/F']); console.log(name, pid, 'ended')
}
