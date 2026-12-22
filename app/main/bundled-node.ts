// The "-node" distributable (electron-builder.node.yml) carries Node in resources/node, for a machine that has none. The app then
// runs tetherd with it (TETHER_NODE), and everything that looks `node` up by name (Claude Code hooks, MCP configs,
// `node "$TETHER_CLI"` inside the panes) finds it through the PATH tetherd inherits from this process. A Node the person already
// has on PATH keeps winning when it is new enough. Without resources/node (the plain distributable) nothing changes.
import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { delimiter, join } from 'node:path'

/** The same minimum as src/doctor.ts (not imported: the doctor's graph stays out of the main process). */
export const MIN_NODE_MAJOR = 24

/**
 * The PATH the app and its children get, given the version the first `node` on `path` answers (undefined: none, or it did
 * not run): unchanged when that one is new enough, else with `bundledDir` in front.
 */
export function pathWithBundledNode(path: string, bundledDir: string, pathNodeVersion: string | undefined, separator: string = delimiter): string {
  const major = Number(/^v?(\d+)\./.exec(pathNodeVersion?.trim() ?? '')?.[1] ?? 0)
  if (major >= MIN_NODE_MAJOR) return path
  return [bundledDir, ...path.split(separator).filter(dir => dir && dir !== bundledDir)].join(separator)
}

const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false)

/** What a by-name `node` resolves to: the first hit on PATH, the only one a shell or a spawn would run. */
async function firstNodeOnPath(path: string): Promise<string | undefined> {
  for (const dir of path.split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir.replace(/^"|"$/g, ''), 'node.exe')
    if (await exists(candidate)) return candidate
  }
  return undefined
}

/** Generous timeout: a cold first run under an antivirus is slow. */
const versionOf = (node: string): Promise<string | undefined> => new Promise(resolve => {
  execFile(node, ['--version'], { windowsHide: true, timeout: 15_000, encoding: 'utf8' }, (err, stdout) => resolve(err ? undefined : stdout))
})

/**
 * Applies the rule to `env` when `resourcesPath` holds a bundled Node: TETHER_NODE (unless the person set it) and PATH.
 * Must settle before tetherd or any other child is started. Never rejects.
 */
export async function useBundledNode(resourcesPath: string, env: NodeJS.ProcessEnv, log: (msg: string) => void): Promise<void> {
  try {
    const dir = join(resourcesPath, 'node')
    const exe = join(dir, 'node.exe')
    if (!(await exists(exe))) return
    env.TETHER_NODE ||= exe
    const path = env.PATH ?? env.Path ?? ''
    const found = await firstNodeOnPath(path)
    const next = pathWithBundledNode(path, dir, found ? await versionOf(found) : undefined)
    if (next !== path) env.PATH = next
    log(`node embutido: TETHER_NODE ${env.TETHER_NODE}; ${next === path ? `PATH inalterado (${found})` : `${dir} na frente do PATH`}`)
  } catch (e) {
    log(`node embutido: ${e instanceof Error ? e.message : String(e)}`)
  }
}
