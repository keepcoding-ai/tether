// Derived agents (issue #85): an agent the person makes from another one (only `claude` for now) by changing who it is: its
// name, icon, colour, the command that runs in place of the base's executable (it gets the same args the tether would give the
// base) and the config folder where its sessions live. Everything else is the base's: resuming the session, the hooks, the
// context gauge, skills, MCP, channels. Kept in <home>/agents.json, apart from profiles.json: an agent must be registered before
// the profiles are read (their validation and the default profiles consult the registry), and profiles.json is mirrored by
// the sync to other machines, where a command path of this one means nothing.
//
// The config folder is never put in the launched process: the command sets the CLI's own (CLAUDE_CONFIG_DIR, say). It only
// tells the tether where to look to resume the session and read the context.
//
// With a `conductor` the agent is a Claude Code conducted by a Soul agent, opened by the hands (led-claude.ts): the hands sets the
// command and the config folder, so the entry's own are ignored.
//
// Pure: no disk here. tetherd reads the file through its executor (derived-store.ts), the CLI and Electron main synchronously
// (derived-sync.ts). Nothing at load reads an import: core/profile.ts reaches this module while it loads (through load.ts).
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { claudeLikeAdapter, type ClaudeLikeSpec } from './claude-like.ts'
import { claudeLikeAgent } from './claude-like-agent.ts'
import type { AgentContribution, AgentRegistry } from './registry.ts'
import type { DerivedAgent } from './derived-data.ts'
import { ledClaudeAgent } from './led-claude.ts'
import { claudeSkills } from './skills.ts'

export * from './derived-data.ts'

// ---- the agent ----------------------------------------------------------------

/**
 * The Claude-like data of a derived agent: the base's config variable and folder (so the status line, run by the CLI the
 * command starts, reads the folder the command set), the fixed `path` for the tether's own lookups, and the command as is.
 */
export function derivedSpec(d: DerivedAgent): ClaudeLikeSpec {
  return {
    name: d.id,
    label: d.name,
    configDir: { env: 'CLAUDE_CONFIG_DIR', dir: '.claude', ...(d.configDir ? { path: d.configDir } : {}) },
    projectDirName: '.claude',
    resolve: async () => ({ command: d.command, prefix: [] }),
  }
}

/** The contribution of a derived agent: the base's (claude: claude-like-agent.ts) under the derived agent's name. */
export function derivedAgentContribution(d: DerivedAgent): AgentContribution {
  const { conductor } = d
  const own = conductor
    ? ledClaudeAgent(d.id, d.name, (slot) => ({ by: conductor, args: slot.args }))
    : claudeLikeAgent({ adapter: claudeLikeAdapter(derivedSpec(d)), label: d.name, skills: claudeSkills, channels: 'leading' })
  const configDir = conductor ? own.derived?.configDir : d.configDir
  return {
    ...own,
    // One profile: the agent as it is, no args. Its id is the agent's; a clash with a profile of another agent is resolved
    // by the merge (core/profile.ts mergeMissingMotors).
    defaultProfiles: () => [{ id: d.id, name: d.name, agent: d.id, args: [], default: true }],
    derived: { base: d.base, ...(configDir ? { configDir } : {}), ...(d.args ? { args: d.args } : {}), ...(d.env ? { env: d.env } : {}) },
  }
}

/**
 * Keeps an agent registry in step with a list of derived agents: `apply` registers the new ones, drops the gone ones and
 * re-registers the ones that changed. A name taken by an extension's agent is skipped and reported through `log`.
 */
export class DerivedAgentSet {
  private readonly live = new Map<string, { key: string; reg: IDisposable }>()
  private readonly registry: Pick<AgentRegistry, 'register'>
  private readonly log: (msg: string) => void
  private readonly contribution: (d: DerivedAgent) => AgentContribution

  constructor(registry: Pick<AgentRegistry, 'register'>, log: (msg: string) => void = () => {}, contribution: (d: DerivedAgent) => AgentContribution = derivedAgentContribution) {
    this.registry = registry
    this.log = log
    this.contribution = contribution
  }

  /** The ids registered now. */
  ids(): string[] { return [...this.live.keys()] }

  apply(agents: readonly DerivedAgent[]): void {
    const wanted = new Map(agents.map((a) => [a.id, a]))
    for (const [id, cur] of [...this.live]) {
      const next = wanted.get(id)
      if (next && JSON.stringify(next) === cur.key) continue
      cur.reg.dispose()
      this.live.delete(id)
    }
    for (const a of agents) {
      if (this.live.has(a.id)) continue
      try {
        this.live.set(a.id, { key: JSON.stringify(a), reg: this.registry.register(this.contribution(a)) })
      } catch (e) {
        this.log(`agente derivado ${a.id} não registrado: ${(e as Error).message}`)
      }
    }
  }

  dispose(): void { this.apply([]) }
}
