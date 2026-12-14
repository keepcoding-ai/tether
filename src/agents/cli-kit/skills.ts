// Agent CLI kit, piece 3: the ways a CLI takes the tether's skills, as AgentSkills values (AgentContribution.skills). Built on
// src/agents/skills.ts (skillsFor, the executor's `materializeSkills`, withLeadingArgs, skillsPromptText), which stays the
// mechanism; claudeSkills, soulSkills and codexSkills keep their own code. Every copy lands under <TETHER_HOME>/skills/<agent>/,
// never in the user's home or repo. A skill's own agents (TetherSkill.subagents) go only where the CLI has a per-launch way to take
// them; skillsDirSkills can hand them over as `agents/<name>.md` in the same root (oh-my-pi, through `-e`), the others get the skill alone.
//   - pluginDirSkills:   a Claude Code-like plugin (`.claude-plugin/plugin.json` + skills/ + agents/) through `--plugin-dir`;
//   - sharedFolderSkills: a folder holding `skills/<name>/SKILL.md`, given by an env var (PATH-delimited, appended) or a flag;
//   - skillsDirSkills:   the `.agents/skills`-like case (code-whale, oh-my-pi, opencode read `<dir>/<name>/SKILL.md`): the
//                        folder of SKILL.md folders itself, handed by a flag, an env var or the engine's own callback (a line
//                        of its slot config);
//   - promptSkills:      the last resort, the skills' text in a system prompt flag, only the skills meant for this agent.
import { delimiter, join } from 'node:path'
import type { AgentSkills, SkillBundle, TetherSkill } from '../skills.ts'
import type { SubagentsFormat } from '../../exec/protocol.ts'
import { skillsFor, skillsPromptText, specSkills, withLeadingArgs } from '../skills.ts'
import type { LaunchPlan } from '../types.ts'

/** How a folder reaches the CLI. `env` with `append` joins it to the variable's current value (PATH delimiter). */
export type FolderDelivery =
  | { flag: string; leading?: boolean }
  | { env: string; append?: boolean }
  | { custom: (plan: LaunchPlan, dir: string) => LaunchPlan | Promise<LaunchPlan> }

/** `plan` with `dir` handed over as `how` says (a copy). A leading flag goes first (a variadic option at the end would swallow it). */
export function deliverFolder(plan: LaunchPlan, dir: string, how: FolderDelivery): LaunchPlan | Promise<LaunchPlan> {
  if ('custom' in how) return how.custom(plan, dir)
  if ('flag' in how) return how.leading === false ? { ...plan, args: [...plan.args, how.flag, dir] } : withLeadingArgs(plan, [how.flag, dir])
  const current = how.append ? plan.env[how.env]?.trim() : undefined
  return { ...plan, env: { ...plan.env, [how.env]: current ? `${current}${delimiter}${dir}` : dir } }
}

const specOf = (bundle: SkillBundle, skills: readonly TetherSkill[], target: string, agents?: SubagentsFormat) => ({
  target,
  version: bundle.version,
  layout: 'shared' as const,
  skills: specSkills(skills),
  ...(agents ? { agents } : {}),
})

export interface PluginDirOptions {
  agent: string
  /** The plugin's name (the skills are `/<plugin>:<skill>`); default `tether`. */
  plugin?: string
  /** Default `--plugin-dir`. */
  flag?: string
  description?: string
}

/** A Claude Code-like plugin under <home>/skills/<agent>/<plugin>, loaded for this launch by a leading flag. */
export function pluginDirSkills(opts: PluginDirOptions): AgentSkills {
  const plugin = opts.plugin ?? 'tether'
  return {
    async inject(plan, bundle) {
      const skills = skillsFor(opts.agent, bundle.skills)
      if (!skills.length) return plan
      const dir = await bundle.exec.run('materializeSkills', [{
        ...specOf(bundle, skills, join(bundle.home, 'skills', opts.agent, plugin)),
        layout: 'claude-plugin',
        pluginJson: JSON.stringify({ name: plugin, description: opts.description ?? 'Skills do tether, entregues a todo agente aberto num painel.', version: '1.0.0' }, null, 2) + '\n',
      }])
      return withLeadingArgs(plan, [opts.flag ?? '--plugin-dir', dir])
    },
  }
}

/** A shared folder (<home>/skills/<agent>, holding `skills/<name>/SKILL.md`), as soul's `SOUL_CLI_SHARED_FOLDERS`. */
export function sharedFolderSkills(opts: { agent: string; deliver: FolderDelivery }): AgentSkills {
  return {
    async inject(plan, bundle) {
      const skills = skillsFor(opts.agent, bundle.skills)
      if (!skills.length) return plan
      const root = await bundle.exec.run('materializeSkills', [specOf(bundle, skills, join(bundle.home, 'skills', opts.agent))])
      return deliverFolder(plan, root, opts.deliver)
    },
  }
}

/**
 * The folder of SKILL.md folders itself (<home>/skills/<agent>/skills, each `<name>/SKILL.md`), for CLIs that scan a
 * `.agents/skills`-like directory. `deliver` says how the CLI learns it. With `subagents`, the skills' agents are also
 * written in the copy's root (`<root>/agents/...`, in the shape `format` names) and, only when some skill brings one, the root
 * itself is handed over with `deliver` too (the skills folder stays on its own delivery).
 */
export function skillsDirSkills(opts: { agent: string; deliver: FolderDelivery; subagents?: { format: SubagentsFormat; deliver: FolderDelivery } }): AgentSkills {
  return {
    async inject(plan, bundle) {
      const skills = skillsFor(opts.agent, bundle.skills)
      if (!skills.length) return plan
      const root = await bundle.exec.run('materializeSkills', [specOf(bundle, skills, join(bundle.home, 'skills', opts.agent), opts.subagents?.format)])
      const out = await deliverFolder(plan, join(root, 'skills'), opts.deliver)
      return opts.subagents && skills.some((s) => s.subagents?.length) ? deliverFolder(out, root, opts.subagents.deliver) : out
    },
  }
}

/**
 * The skills meant for `agent` as system prompt text after `flag` (`--append-system-prompt`), at the end of the args. Unlike
 * systemPromptSkills (src/agents/skills.ts), the `agents:` restriction of each skill is honoured.
 */
export function promptSkills(opts: { agent: string; flag: string; render?: (text: string) => string }): AgentSkills {
  return {
    inject(plan, bundle) {
      const skills = skillsFor(opts.agent, bundle.skills)
      if (!skills.length) return plan
      const text = skillsPromptText(skills)
      return { ...plan, args: [...plan.args, opts.flag, opts.render ? opts.render(text) : text] }
    },
  }
}
