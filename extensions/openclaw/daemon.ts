// The openclaw extension in tetherd (and in the CLI through src/agents/load.ts): only the `tether doctor` checks, from the agent
// CLI kit's doctor. No agent, no MCP, no skills: OpenClaw enters the tether as a background process recipe (manifest.ts).
//   - install: the `openclaw` executable (the npm shim, as `npm i -g openclaw` leaves it), with its version;
//   - Node: the Node that runs that shim (else the one on PATH) satisfies OpenClaw's engines (>=24.16.0 <25 || >=26.1.0);
//   - token: where the gateway's token comes from. Nothing is probed: the tether never reads it.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { cliDoctor, firstSemver, type CliDoctorDeps, type CliDoctorSpec } from '../../src/agents/cli-kit/doctor.ts'
import { resolveCliCommand, type CliCommand, type CliResolveSpec } from '../../src/agents/cli-kit/index.ts'
import type { CheckResult } from '../../src/doctor.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
export { manifest } from './manifest.ts'

/** The official install, by platform (OpenClaw's README: the installer scripts, or npm). */
export function openclawInstallHint(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? 'no PowerShell: iwr -useb https://openclaw.ai/install.ps1 | iex (ou npm install -g openclaw@latest --allow-scripts=openclaw)'
    : 'curl -fsSL https://openclaw.ai/install.sh | bash (ou npm install -g openclaw@latest --allow-scripts=openclaw)'
}

export const OPENCLAW_RESOLVE: CliResolveSpec = { name: 'openclaw', overrideVar: 'TETHER_OPENCLAW_CMD' }

/** OpenClaw is a process recipe, not an agent: the kit's turn-report check does not apply, only its install check is used. */
export function openclawDoctorSpec(platform: NodeJS.Platform = process.platform): CliDoctorSpec {
  return { ...OPENCLAW_RESOLVE, label: 'OpenClaw', optional: true, install: openclawInstallHint(platform), turnReport: { via: 'screen' } }
}

/** OpenClaw's `engines.node`: >=24.16.0 <25 || >=26.1.0. */
export function nodeFitsOpenclaw(version: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.replace(/^v/, ''))
  if (!m) return false
  const [maj, min] = [Number(m[1]), Number(m[2])]
  if (maj === 24) return min >= 16
  if (maj === 25) return false
  if (maj === 26) return min >= 1
  return maj > 26
}

export const NODE_CHECK = 'Node do OpenClaw'
const NODE_HINT = 'o OpenClaw pede Node >=24.16 (24.x) ou >=26.1: atualize o Node antes de instalar o openclaw'

/** The Node check from the kit's install check of `node` (its detail carries the version). */
export function checkOpenclawNode(nodeInstall: CheckResult): CheckResult {
  if (nodeInstall.level !== 'OK') return { ...nodeInstall, name: NODE_CHECK, level: 'AVISO', hint: nodeInstall.hint ?? NODE_HINT }
  const version = firstSemver(nodeInstall.detail)
  if (version && nodeFitsOpenclaw(version)) return { level: 'OK', name: NODE_CHECK, detail: nodeInstall.detail }
  return { level: 'AVISO', name: NODE_CHECK, detail: `${nodeInstall.detail}: fora do que o OpenClaw aceita`, hint: NODE_HINT }
}

/** Where the gateway's token comes from: the person's environment, never the recipe. Static: the tether does not read it. */
export function checkOpenclawToken(): CheckResult {
  return {
    level: 'OK',
    name: 'token do OpenClaw Gateway',
    detail: 'a receita não leva token: o gateway lê OPENCLAW_GATEWAY_TOKEN (ou OPENCLAW_GATEWAY_PASSWORD) do ambiente que o processo herda do tetherd',
    hint: 'defina a variável no seu ambiente antes de abrir o tether; a casa do gateway é a do tether (OPENCLAW_STATE_DIR), então a config de ~/.openclaw não vale ali',
  }
}

/** The three checks; `deps` lets the tests stand in for the disk and the version probes. */
export function openclawChecks(deps: CliDoctorDeps = {}, platform: NodeJS.Platform = process.platform): (() => Promise<CheckResult>)[] {
  const resolve = deps.resolve ?? ((s: CliResolveSpec) => resolveCliCommand(s))
  const install = cliDoctor(openclawDoctorSpec(platform), { ...deps, resolve })[0]!
  const node = async (): Promise<CheckResult> => {
    // The npm shim runs as `<node> <script>`: that node is the one OpenClaw gets. Without the shim, the node on PATH.
    const oc = await resolve(OPENCLAW_RESOLVE)
    const viaShim: CliCommand | undefined = oc.found && oc.via === 'npm-shim' ? { command: oc.command, prefix: [], found: true, via: 'binary' } : undefined
    const nodeSpec: CliDoctorSpec = { name: 'node', label: NODE_CHECK, optional: true, install: NODE_HINT, turnReport: { via: 'screen' } }
    const [check] = cliDoctor(nodeSpec, { ...deps, resolve: viaShim ? async () => viaShim : resolve })
    return checkOpenclawNode(await check!())
  }
  return [install, node, async () => checkOpenclawToken()]
}

export function activate(api: TetherDaemon): IDisposable[] {
  return openclawChecks().map((c) => api.doctor.register(c))
}
