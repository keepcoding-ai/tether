// Agent CLI kit, piece 5: the `tether doctor` checks every agent CLI needs, from one declaration.
//   - install: the executable found through the kit's resolver (PATH, npm shim, Scoop, binary), the way a launch finds it;
//   - version: `<exe> --version` answers with a version number;
//   - turn report: does the tether hear when a turn ends from the CLI itself, or only from the screen heuristic?
// The pure checks (`checkCliInstall`, `checkCliTurnReport`) take their facts as arguments for the unit tests; `cliDoctor`
// gathers them. The version is read with spawnSync, as src/doctor.ts and src/doctor-hands.ts do: only `tether doctor` runs
// these checks. An extension whose daemon.ts imports this file puts it in the tetherd graph, and that commit lists it under
// "cliOnly" of test/unit/arch.sync-ratchet.baseline.json with that reason (as src/doctor-hands.ts).
import { spawnSync } from 'node:child_process'
import type { CheckResult } from '../../doctor.ts'
import { cleanEnv } from '../claude.ts'
import { cliCommandText, resolveCliCommand, type CliCommand, type CliResolveSpec } from './resolve.ts'

/** How the CLI tells the tether a turn ended: its own report (hooks, notify program, plugin, events) or only the screen. */
export type TurnReport = { via: 'hooks' | 'notify' | 'plugin' | 'events'; detail?: string } | { via: 'screen' }

export interface CliDoctorSpec extends CliResolveSpec {
  /** Name shown in the report (default `name`). */
  label?: string
  /** A missing optional CLI is an AVISO (only matters to who uses it), a required one an ERRO. Default true. */
  optional?: boolean
  /** How to install it, in Portuguese (`npm i -g codewhale`). */
  install: string
  /** Default `['--version']`. */
  versionArgs?: string[]
  /** Extracts the version from the output (default: the first `x.y.z`). */
  parseVersion?: (output: string) => string | undefined
  turnReport: TurnReport
}

export const firstSemver = (output: string): string | undefined => /(\d+\.\d+\.\d+)/.exec(output)?.[1]

/** Install and version in one line, as checkCodex does. */
export function checkCliInstall(spec: CliDoctorSpec, command: CliCommand, versionOutput: string | undefined): CheckResult {
  const name = spec.label ?? spec.name
  if (!command.found) {
    const optional = spec.optional ?? true
    return { level: optional ? 'AVISO' : 'ERRO', name, detail: 'não encontrado no PATH', hint: optional ? `só importa se você usa o ${name}: ${spec.install}` : spec.install }
  }
  const shown = command.prefix[0] ?? command.command
  const version = (spec.parseVersion ?? firstSemver)(versionOutput ?? '')
  if (!version) return { level: 'ERRO', name, detail: `${shown} não respondeu a ${(spec.versionArgs ?? ['--version']).join(' ')}`, hint: `rode \`${cliCommandText(command)} ${(spec.versionArgs ?? ['--version']).join(' ')}\` à mão e veja o erro` }
  return { level: 'OK', name, detail: `${version} (${shown})` }
}

/** Does the tether hear turns from the CLI itself? The screen alone is an AVISO: the last answer closes late or not at all. */
export function checkCliTurnReport(spec: Pick<CliDoctorSpec, 'name' | 'label' | 'turnReport'>): CheckResult {
  const name = `reporte de turno do ${spec.label ?? spec.name}`
  const r = spec.turnReport
  if (r.via === 'screen') {
    return { level: 'AVISO', name, detail: 'sem hook: o fim do turno é lido da tela (saída que silencia, BEL)', hint: 'um turno com pausa longa pode contar como fim; a última resposta fecha pela heurística' }
  }
  return { level: 'OK', name, detail: r.detail ? `${r.via}: ${r.detail}` : r.via }
}

export interface CliDoctorDeps {
  resolve?: (spec: CliResolveSpec) => Promise<CliCommand>
  /** Runs the version probe and returns stdout+stderr (undefined when it could not run). */
  run?: (command: string, args: string[]) => string | undefined
}

function runVersion(command: string, args: string[]): string | undefined {
  const r = spawnSync(command, args, { encoding: 'utf8', env: cleanEnv(), timeout: 20_000, windowsHide: true, shell: /\.(cmd|bat)$/i.test(command) })
  if (r.error) return undefined
  return `${r.stdout ?? ''}${r.stderr ?? ''}`
}

/** The checks of one CLI, ready for `api.doctor.register` each: `for (const c of cliDoctor(spec)) api.doctor.register(c)`. */
export function cliDoctor(spec: CliDoctorSpec, deps: CliDoctorDeps = {}): (() => Promise<CheckResult>)[] {
  const resolve = deps.resolve ?? ((s: CliResolveSpec) => resolveCliCommand(s))
  const run = deps.run ?? runVersion
  return [
    async () => {
      const command = await resolve(spec)
      const output = command.found ? run(command.command, [...command.prefix, ...(spec.versionArgs ?? ['--version'])]) : undefined
      return checkCliInstall(spec, command, output)
    },
    async () => checkCliTurnReport(spec),
  ]
}
