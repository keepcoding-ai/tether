// Runs the Start Menu self-heal (app/shared/shortcut-heal.ts) off the critical path: Windows only, only from the installed
// runtime copy (<TETHER_HOME>/runtime/.../tether.exe: the everyday app, not `npm run app` nor a test), a few seconds after
// launch, in PowerShell processes that reuse app/shortcut.ps1 (scan / ensure / release). Never throws; the outcome goes to
// the app log. Dev runs and E2E never touch the user's Start Menu (TETHER_NO_SHORTCUT_HEAL=1 turns it off anyway).
import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { cookieRuntimeDir, runtimeExe } from '../shared/cookie-runtime.ts'
import { OWN_SHORTCUT_NAME, parseScan, planShortcutHeal } from '../shared/shortcut-heal.ts'

const DELAY_MS = 8_000
const PS_TIMEOUT_MS = 20_000

/** True when this process is the runtime copy that app:install prepares. */
export function isInstalledRuntime(opts: { home: string, execPath: string, electronVersion: string }): boolean {
  const norm = (p: string): string => p.replace(/\//g, '\\').toLowerCase()
  return norm(opts.execPath) === norm(runtimeExe(cookieRuntimeDir(opts.home, opts.electronVersion)))
}

function ps(script: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
      { windowsHide: true, timeout: PS_TIMEOUT_MS, encoding: 'utf8', maxBuffer: 4_000_000 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)))
  })
}

export function scheduleShortcutHeal(opts: { home: string, execPath: string, electronVersion: string, aumid: string, appDir: string, log: (msg: string) => void }): void {
  if (process.platform !== 'win32' || process.env.TETHER_NO_SHORTCUT_HEAL === '1') return
  if (!isInstalledRuntime(opts)) return
  const script = join(opts.appDir, 'shortcut.ps1')
  const timer = setTimeout(() => {
    void (async () => {
      try {
        try { await access(script) } catch { return }
        const plan = planShortcutHeal({ aumid: opts.aumid, links: parseScan(await ps(script, ['-Action', 'scan'])) })
        for (const action of plan.actions) {
          try {
            if (action.kind === 'set') await ps(script, ['-Action', 'ensure', '-Aumid', opts.aumid])
            else await ps(script, ['-Action', 'release', '-LnkPath', action.path])
          } catch (e) { opts.log(`atalho: ${action.kind} em ${action.path} falhou (${e instanceof Error ? e.message : String(e)})`) }
        }
        for (const n of plan.notes) opts.log(n)
        if (plan.notes.length === 0) opts.log(`atalho: ${OWN_SHORTCUT_NAME} em dia`)
      } catch (e) { opts.log(`atalho: conferência não rodou (${e instanceof Error ? e.message : String(e)})`) }
    })()
  }, DELAY_MS)
  timer.unref()
}
