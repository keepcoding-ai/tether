// Operations of the hands adapter (src/agents/hands.ts): finding the tether's own hands, copying node to tether-hands.
// Synchronous on purpose: they run inside an executor worker (lane `work`). Exempt area of the sync ratchet, like every
// ops-*.ts. Derived from the soul's operations in ops-agents.ts and kept apart: each evolves alone.
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { ensureRenamedNode as ensureRenamedNodeSync, fileSig, isNodeExecutable, isRenamedNode } from '../core/exe-sync.ts'
import { findOnPath } from '../agents/shell-sync.ts'
import { ENV_HANDS_BUNDLED, ENV_HANDS_CMD, HANDS_EXE, handsBinDir, splitCommandLine, type HandsCommand } from '../agents/hands.ts'
import { tetherHome } from '../core/paths.ts'
import type { EnvMap } from './protocol.ts'

const RESOLVE_TTL_MS = 60_000
const resolved = new Map<string, { value: HandsCommand; paths: string[]; sigs: (string | undefined)[]; at: number }>()
/** Drops the memoized resolution (tests). */
export function clearHandsResolveCache(): void { resolved.clear() }

export function resolveHandsCommand(env: EnvMap = process.env, home: string = tetherHome(env as NodeJS.ProcessEnv)): HandsCommand {
  // Memoized by the inputs that decide it; a hit costs one stat per absolute path of the command. A version put in the
  // program folder meanwhile is taken once the entry expires.
  const key = [env[ENV_HANDS_CMD] ?? '', env[ENV_HANDS_BUNDLED] ?? '', env.PATH ?? env.Path ?? '', home].join('|')
  const hit = resolved.get(key)
  const now = Date.now()
  const pathsOf = (c: HandsCommand): string[] => [c.command, ...c.args].filter((a) => isAbsolute(a))
  if (hit && now - hit.at < RESOLVE_TTL_MS && hit.sigs.every((s, i) => s !== undefined && s === fileSig(hit.paths[i]!))) return { command: hit.value.command, args: [...hit.value.args] }
  const found = resolveUncached(env, home)
  const paths = pathsOf(found)
  const sigs = paths.map((p) => fileSig(p))
  if (paths.length && isAbsolute(found.command) && sigs.every((s) => s !== undefined)) {
    if (resolved.size >= 16) resolved.clear()
    resolved.set(key, { value: found, paths, sigs, at: now })
  } else resolved.delete(key)
  return found
}

function resolveUncached(env: EnvMap, home: string): HandsCommand {
  const custom = env[ENV_HANDS_CMD]?.trim()
  if (custom) {
    const [first, ...rest] = splitCommandLine(custom)
    if (!first) throw new Error(`${ENV_HANDS_CMD} vazio`)
    const command = existsSync(first) || isAbsolute(first) ? first : (findOnPath(first, env) ?? first)
    return { command, args: rest }
  }
  // The tether's own hands, never the machine's: no PATH, no ~/bin, no login shell.
  const bin = handsBinDir(home)
  const bundled = env[ENV_HANDS_BUNDLED]?.trim()
  if (bundled) installBundledHands(bundled, bin)
  const best = highestHands(bin)
  if (best) return { command: best, args: [] }
  if (bundled) throw new Error(`o hands do tether não está em ${bundled} nem em ${bin}: reinstale o tether`)
  throw new Error(`este tether não traz o hands (só o instalador traz) e ${bin} está vazia: aponte ${ENV_HANDS_CMD} para um hands`)
}

/** `1.2.3` (a pre-release suffix ignored) as numbers; undefined for any other name. */
function versionOf(name: string): number[] | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(name)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined
}

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! - b[i]!
  return 0
}

/** The hands.exe of the highest version under `bin` (<bin>/<version>/hands.exe); undefined when there is none. */
export function highestHands(bin: string): string | undefined {
  let names: string[]
  try { names = readdirSync(bin) } catch { return undefined }
  let best: { v: number[]; exe: string } | undefined
  for (const name of names) {
    const v = versionOf(name)
    const exe = join(bin, name, HANDS_EXE)
    if (v && existsSync(exe) && (!best || compareVersions(v, best.v) > 0)) best = { v, exe }
  }
  return best?.exe
}

/**
 * Puts the hands that came with the tether (`bundled`, its version in VERSION beside it) in <bin>/<version>/hands.exe when that
 * folder lacks it. Atomic: a temp file beside it, then a hard link to the final name, which fails instead of replacing an exe
 * that exists (another launch won the race, or it is running). Never throws: a failure leaves the folder as it was.
 */
export function installBundledHands(bundled: string, bin: string): void {
  try {
    if (!existsSync(bundled)) return
    const version = readFileSync(join(dirname(bundled), 'VERSION'), 'utf8').trim()
    if (!versionOf(version)) return
    const dir = join(bin, version)
    const exe = join(dir, HANDS_EXE)
    if (existsSync(exe)) return
    mkdirSync(dir, { recursive: true })
    const tmp = `${exe}.${process.pid}.tmp`
    copyFileSync(bundled, tmp)
    try { linkSync(tmp, exe) } catch {
      // Already there: keep the one in place. A volume without hard links: a rename, only while the name is still free.
      if (!existsSync(exe)) renameSync(tmp, exe)
    }
    try { unlinkSync(tmp) } catch { /* a leftover temp is harmless */ }
  } catch { /* the folder stays as it was; the resolution reports what is missing */ }
}

/**
 * The command with its node replaced by <home>/bin/tether-hands.exe, when it is a node at all. The daemon may itself be a
 * renamed node (tetherd.exe): the node it was made from is in TETHER_NODE. On macOS the name goes through `exec -a`.
 */
export function withHandsNode(cmd: HandsCommand, home: string, env: EnvMap = process.env, log: (msg: string) => void = () => {}): HandsCommand {
  if (!isNodeExecutable(cmd.command)) return cmd
  const source = isRenamedNode(cmd.command) ? (env.TETHER_NODE?.trim() || cmd.command) : cmd.command
  const exe = ensureRenamedNodeSync(home, 'tether-hands', source, log)
  if (exe.argv0) return { command: '/bin/sh', args: ['-c', `exec -a ${exe.argv0} "$0" "$@"`, exe.path, ...cmd.args] }
  return { command: exe.path, args: cmd.args }
}

/** The hands command of a launch: resolved on `env`, its node renamed for `home`. The log lines come back for the caller. */
export function handsLaunch(env: EnvMap, home: string): { command: HandsCommand; logs: string[] } {
  const logs: string[] = []
  return { command: withHandsNode(resolveHandsCommand(env, home), home, env, (m) => logs.push(m)), logs }
}

export const handsOps = {
  resolveHands: (env: EnvMap): HandsCommand => resolveHandsCommand(env),
  handsLaunch: (env: EnvMap, home: string): { command: HandsCommand; logs: string[] } => handsLaunch(env, home),
}
