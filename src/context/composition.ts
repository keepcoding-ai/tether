// The composition a soul or hands agent measured itself at the end of a turn (categories, memory files, skills, agents, MCP
// tools), as the "Contexto" pad draws it (proposta.md P10, marco 6). It is asked only by the pad (the `composition` flag of the
// `context` request and the context extension's daemon half), never part of the tool's answer. Built in the executor's
// `context` worker from the last `context` line of the session (src/exec/ops-context.ts); the tetherd loop only keeps the
// result of the one or few slots a pad looks at. Pure: no node:fs.
import type { SoulContext } from './soul.ts'
import type { HandsContext } from './hands.ts'

export interface CompositionCategory { name: string; tokens: number; percent: number | undefined; approx: boolean }
export interface CompositionFile { path: string; kind: string; tokens: number }
export interface CompositionItem { name: string; source: string; tokens: number }
export interface CompositionTool { server: string; name: string; tokens: number }

export interface ContextComposition {
  categories: CompositionCategory[]
  maxTokens: number | undefined
  memoryFiles: CompositionFile[]
  skills: CompositionItem[]
  agents: CompositionItem[]
  mcpTools: CompositionTool[]
  /** Epoch ms of the measured turn. */
  at: number
}

/** soul and hands report the same shape: a deferred category counts no tokens and says so in its name. */
export function compositionOf(c: SoulContext | HandsContext): ContextComposition {
  return {
    categories: c.categories.map(k => ({ name: k.isDeferred ? `${k.name} (adiado)` : k.name, tokens: k.isDeferred ? 0 : k.tokens, percent: undefined, approx: false })),
    maxTokens: c.maxTokens || undefined,
    memoryFiles: c.memoryFiles.map(m => ({ path: m.path, kind: m.type, tokens: m.tokens })),
    skills: c.skills.map(s => ({ name: s.name, source: s.source, tokens: s.tokens })),
    agents: c.agents.map(a => ({ name: a.agentType, source: a.source, tokens: a.tokens })),
    mcpTools: c.mcpTools.map(t => ({ server: t.serverName, name: t.name, tokens: t.tokens })),
    at: c.at,
  }
}
