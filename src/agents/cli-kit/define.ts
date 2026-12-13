// Agent CLI kit: an AgentContribution assembled from the kit's pieces, so a new engine's daemon.ts is mostly data. The adapter
// (plan, sessionExists, title) stays the engine's own: it is where each CLI differs. Nothing here changes the registry.
import type { Profile } from '../../core/profile.ts'
import type { AgentContribution } from '../registry.ts'
import type { AgentAdapter } from '../types.ts'
import type { TurnParts } from './turn.ts'

export interface CliAgentSpec extends Partial<Omit<AgentContribution, 'name' | 'adapter' | 'attention' | 'typing' | 'defaultProfiles'>> {
  adapter: AgentAdapter
  /** Shown in the profiles' names (`Codex`, `CodeWhale`). */
  label: string
  /** `turnByScreen(...)` or `turnByReport(...)` (./turn.ts). */
  turn: TurnParts
  /** The flag of a "<name>-dev" profile (`--dangerously-bypass-approvals-and-sandbox`); absent = only the default profile. */
  unsafeArg?: string
  /** Own profiles instead of the default + dev pair. */
  defaultProfiles?: AgentContribution['defaultProfiles']
}

/** `<name>` (default) and, with `unsafeArg`, `<name>-dev` ("<label> modo dev"), as codex and claude bring. */
export function cliProfiles(name: string, label: string, unsafeArg?: string): Profile[] {
  const out: Profile[] = [{ id: name, name: label, agent: name, args: [], default: true }]
  if (unsafeArg) out.push({ id: `${name}-dev`, name: `${label} modo dev`, agent: name, args: [unsafeArg] })
  return out
}

/** The env var of a CLI's dev/E2E args: `TETHER_<NAME>_ARGS` (dashes as underscores). */
export function envArgsVarOf(name: string): string {
  return `TETHER_${name.toUpperCase().replace(/-/g, '_')}_ARGS`
}

/** The contribution: name from the adapter, envArgsVar `TETHER_<NAME>_ARGS` unless given, profiles from `cliProfiles`. */
export function defineCliAgent(spec: CliAgentSpec): AgentContribution {
  const { adapter, label, turn, unsafeArg, defaultProfiles, reservedArgs, envArgsVar, ...rest } = spec
  const name = adapter.name
  return {
    ...rest,
    name,
    adapter,
    attention: turn.attention,
    ...(turn.typing ? { typing: turn.typing } : {}),
    defaultProfiles: defaultProfiles ?? (() => cliProfiles(name, label, unsafeArg)),
    reservedArgs: reservedArgs ?? {},
    envArgsVar: envArgsVar ?? envArgsVarOf(name),
  }
}
