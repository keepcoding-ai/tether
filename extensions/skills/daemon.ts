// The skills extension in tetherd: a launch middleware hands the library's skills to every AI agent launch (never a plain
// shell) through the agent's own AgentContribution.skills; an agent without it is launched as before. The library is read
// at every launch (a few small files): an edited skill applies to the next agent started, and each adapter rewrites its
// copy under <TETHER_HOME>/skills/<agent>/ only when the library changed.
import { resolve } from 'node:path'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import { toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { AgentContribution } from '../../src/agents/registry.ts'
import { SkillsCache, type TetherSkill } from '../../src/agents/skills.ts'
import type { LaunchPlan } from '../../src/agents/types.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import type { Executor } from '../../src/exec/executor.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'

export { manifest } from './manifest.ts'

/** extensions/skills/library. Read on use: a CommonJS bundle (Electron main) has no import.meta.dirname, and never launches. */
export function libraryDir(): string {
  return resolve(import.meta.dirname ?? '.', 'library')
}

export interface SkillsDeps {
  agent(name: string): AgentContribution | undefined
  home: string
  library: string
  log(msg: string): void
  /** Whether an extension is active in tetherd at this moment, asked at each launch. Absent = every extension counts as active. */
  isActive?(id: string): boolean
  /** The executor that reads the library and writes the agents' copies (default: the process-wide one). */
  exec?: () => Executor
}

/**
 * The skills whose extension (frontmatter `extension:`) is active now; those with no such field always stay. The version
 * carries the names left out, so an adapter rewrites its copy (dropping the withdrawn skill) when the set changes, and
 * again when it comes back.
 */
export function forActiveExtensions(skills: readonly TetherSkill[], version: string, isActive?: (id: string) => boolean): { skills: TetherSkill[]; version: string } {
  if (!isActive) return { skills: [...skills], version }
  const kept = skills.filter(s => !s.extension || isActive(s.extension))
  const left = skills.filter(s => !kept.includes(s)).map(s => s.name)
  return { skills: kept, version: left.length ? `${version}#without:${left.join(',')}` : version }
}

/** The launch middleware: the plan given (same object) when nothing applies; a failing adapter is logged, never fatal. */
export function createSkillsMiddleware(deps: SkillsDeps, cache: SkillsCache = new SkillsCache(deps.library, deps.log)): (plan: LaunchPlan, slot: SlotMeta) => Promise<LaunchPlan> {
  return async (plan, slot) => {
    if (slot.agent === 'shell') return plan
    const agent = deps.agent(slot.agent)
    if (!agent?.skills) return plan
    try {
      const exec = deps.exec?.() ?? agentExecutor()
      const snap = await cache.get(exec)
      const { skills, version } = forActiveExtensions(snap.skills, snap.version, deps.isActive)
      if (!skills.length) return plan
      return await agent.skills.inject(plan, { skills, home: deps.home, version, exec })
    } catch (e) {
      deps.log(`skills não entregues a ${slot.agent} (${slot.slotId}): ${e instanceof Error ? e.message : String(e)}`)
      return plan
    }
  }
}

export function activate(api: TetherDaemon): IDisposable[] {
  const library = libraryDir()
  const cache = new SkillsCache(library, m => api.log(m))
  return [
    api.launch.use(createSkillsMiddleware({ agent: n => api.agents.get(n), home: api.home, library, log: m => api.log(m), isActive: id => api.extensions.isActive(id) }, cache)),
    toDisposable(() => cache.dispose()),
  ]
}
