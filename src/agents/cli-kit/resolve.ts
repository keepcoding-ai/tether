// Agent CLI kit, piece 1: finding an agent CLI's executable on any platform, so it can be spawned without a shell (no cmd.exe
// between tether and the CLI: cmd mangles quotes and `%` in the args). Generalizes resolveCodexCommand (src/exec/ops-agents.ts),
// which keeps its own copy. Every disk look goes through the executor (`exists`, `readText`), so tetherd's loop never stats.
//
// Order on Windows (and elsewhere, before the lookup): 0. the command the person set for the agent in the profile manager
// (src/agents/original-edits.ts, keyed by `name`: each kit agent's executable is named after it), as is;
//   1. the engine's override variable (`TETHER_<NAME>_CMD`), a command line split like a shell would (msys paths accepted);
//   2. an npm shim (`<name>.cmd` with its node script beside it) anywhere on PATH: runs as `node <script>`, with the node next
//      to the shim when there is one. The script is the declared `npmScript` or the one the shim itself names;
//   3. `<name>.exe` on PATH; a Scoop shim (`<name>.exe` + `<name>.shim`) becomes the program it points at;
//   4. the Scoop shims folder (`$SCOOP/shims`, `~/scoop/shims`) even when it is not on PATH;
//   5. any other `<name>.cmd` / `<name>.bat` on PATH (CreateProcess runs those);
//   6. `name` bare, `found: false`.
// Elsewhere: absolute PATH dirs, then ~/.local/bin, /opt/homebrew/bin, /usr/local/bin and the engine's `extraDirs`.
// PATH entries in msys form (`/c/Users/...`, from Git Bash) are read as Windows paths.
import { homedir } from 'node:os'
import path from 'node:path'
import type { Executor } from '../../exec/executor.ts'
import { agentExecutor } from '../agent-exec.ts'
import { editedCommand } from '../original-edits.ts'
import { fromMsysPath, splitCommandLine } from '../soul.ts'

export type ResolvedVia = 'override' | 'npm-shim' | 'scoop' | 'binary' | 'cmd' | 'none'

/** How to run the CLI: `command` plus leading args (the npm shim's script), and where it came from. */
export interface CliCommand {
  command: string
  prefix: string[]
  /** False when nothing was found and `command` is the bare name (the spawn will fail as "not found"). */
  found: boolean
  via: ResolvedVia
}

export interface CliResolveSpec {
  /** The executable's base name (`codex`, `codewhale`, `omp`). */
  name: string
  /** The npm package's script relative to the shim's folder (`node_modules/@openai/codex/bin/codex.js`); absent = read it from the shim. */
  npmScript?: string
  /** Env var holding a full command line that wins over every lookup (`TETHER_CODEWHALE_CMD`). */
  overrideVar?: string
  /** Extra folders searched after PATH (`~/.cargo/bin`, `~/.bun/bin`), on every platform. */
  extraDirs?: string[]
}

export interface CliResolveDeps {
  platform?: NodeJS.Platform
  home?: string
  exists?: (p: string) => Promise<boolean>
  readText?: (p: string) => Promise<string | undefined>
}

type Env = Record<string, string | undefined>

/** PATH split for `platform`, msys entries (`/c/x`) turned into Windows paths on win32. */
export function pathDirs(env: Env, platform: NodeJS.Platform = process.platform): string[] {
  const raw = env.PATH ?? env.Path ?? ''
  if (platform !== 'win32') return raw.split(':').filter(Boolean)
  // Git Bash hands native programs a Windows PATH; a PATH still in msys form has no `;` and `/x/` entries.
  const parts = !raw.includes(';') && /(^|:)\/[a-zA-Z]\//.test(raw) ? raw.split(':') : raw.split(';')
  return parts.filter(Boolean).map((d) => fromMsysPath(d))
}

/** The script an npm cmd-shim runs: `"%dp0%\node_modules\...\cli.js"` (npm 7+) or `"%~dp0\..."` (older), relative to the shim. */
export function npmShimScript(shimText: string): string | undefined {
  const m = /"%~?dp0%?\\([^"]+?\.[cm]?js)"/i.exec(shimText)
  return m ? m[1]!.replace(/\\/g, '/') : undefined
}

/** The target of a Scoop shim file (`path = "C:\...\app.exe"`) and its fixed args (`args = ...`). */
export function scoopShimTarget(shimText: string): { command: string; args: string[] } | undefined {
  const p = /^\s*path\s*=\s*"?([^"\r\n]+?)"?\s*$/m.exec(shimText)
  if (!p) return undefined
  const a = /^\s*args\s*=\s*(.+?)\s*$/m.exec(shimText)
  return { command: p[1]!, args: a ? splitCommandLine(a[1]!) : [] }
}

function defaultDeps(exec: Executor): Required<Pick<CliResolveDeps, 'exists' | 'readText'>> {
  return {
    exists: (p) => exec.run('exists', [p]),
    readText: (p) => exec.run('readText', [p]).then((t) => t, () => undefined),
  }
}

async function firstExisting(candidates: readonly string[], exists: (p: string) => Promise<boolean>): Promise<string | undefined> {
  const hits = await Promise.all(candidates.map((c) => exists(c)))
  const i = hits.indexOf(true)
  return i < 0 ? undefined : candidates[i]
}

async function resolveWin(spec: CliResolveSpec, dirs: string[], env: Env, d: Required<CliResolveDeps>): Promise<CliCommand> {
  const p = path.win32
  const { name } = spec
  // npm shim: wherever it sits on PATH, so the choice does not hang on the order of the user's PATH (as codex).
  const shims = await Promise.all(dirs.map((dir) => d.exists(p.join(dir, `${name}.cmd`))))
  for (let i = 0; i < dirs.length; i++) {
    if (!shims[i]) continue
    const dir = dirs[i]!
    const rel = spec.npmScript ?? npmShimScript((await d.readText(p.join(dir, `${name}.cmd`))) ?? '')
    if (!rel) continue
    const script = p.join(dir, rel)
    if (!(await d.exists(script))) continue
    const node = p.join(dir, 'node.exe')
    return { command: (await d.exists(node)) ? node : 'node', prefix: [script], found: true, via: 'npm-shim' }
  }
  const scoopHome = env.SCOOP || p.join(d.home, 'scoop')
  const exeDirs = [...dirs, ...(spec.extraDirs ?? []), p.join(scoopHome, 'shims')]
  const exe = await firstExisting(exeDirs.map((dir) => p.join(dir, `${name}.exe`)), d.exists)
  if (exe) {
    const shim = exe.slice(0, -'.exe'.length) + '.shim'
    const target = (await d.exists(shim)) ? scoopShimTarget((await d.readText(shim)) ?? '') : undefined
    if (target && (await d.exists(target.command))) return { command: target.command, prefix: target.args, found: true, via: 'scoop' }
    return { command: exe, prefix: [], found: true, via: 'binary' }
  }
  const script = await firstExisting(exeDirs.flatMap((dir) => [p.join(dir, `${name}.cmd`), p.join(dir, `${name}.bat`)]), d.exists)
  if (script) return { command: script, prefix: [], found: true, via: 'cmd' }
  return { command: name, prefix: [], found: false, via: 'none' }
}

async function resolvePosix(spec: CliResolveSpec, dirs: string[], d: Required<CliResolveDeps>): Promise<CliCommand> {
  const p = path.posix
  const candidates = [
    ...dirs.filter((dir) => p.isAbsolute(dir)),
    p.join(d.home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin',
    ...(spec.extraDirs ?? []),
  ].map((dir) => p.join(dir, spec.name))
  const hit = await firstExisting(candidates, d.exists)
  return hit ? { command: hit, prefix: [], found: true, via: 'binary' } : { command: spec.name, prefix: [], found: false, via: 'none' }
}

/** Finds `spec.name` for a spawn without a shell. Never throws: a CLI that is not installed comes back `found: false`. */
export async function resolveCliCommand(spec: CliResolveSpec, env: Env = process.env, deps: CliResolveDeps = {}, exec: Executor = agentExecutor()): Promise<CliCommand> {
  const platform = deps.platform ?? process.platform
  const d: Required<CliResolveDeps> = { platform, home: deps.home ?? homedir(), ...defaultDeps(exec), ...stripUndefined(deps) }
  const edited = editedCommand(spec.name)
  if (edited) return { command: edited, prefix: [], found: true, via: 'override' }
  const override = spec.overrideVar ? env[spec.overrideVar]?.trim() : undefined
  if (override) {
    const [command, ...prefix] = splitCommandLine(override)
    if (command) return { command: platform === 'win32' ? fromMsysPath(command) : command, prefix, found: true, via: 'override' }
  }
  const dirs = pathDirs(env, platform)
  return platform === 'win32' ? resolveWin(spec, dirs, env, d) : resolvePosix(spec, dirs, d)
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>
}

/** The command line as one string, for logs and the doctor (`node C:/x/cli.js`). */
export function cliCommandText(c: Pick<CliCommand, 'command' | 'prefix'>): string {
  return [c.command, ...c.prefix].map((s) => (/\s/.test(s) ? `"${s}"` : s)).join(' ')
}
