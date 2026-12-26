// `agents compact`: compacts the conversation of an agent's pane, the engine's compaction command written for it (proposta.md,
// "Encaixe com agents_compact"). A shell over `agents command`: on the caller's own pane it is deferred to the end of the turn
// (`{ deferred: true }`, and `agents context` shows `pendingCompact` until it is typed); on a pane the caller commands it waits
// in the pane's queue for the turn to end. The translation by engine is `compactCommand`, pure.
import { commanded, GUIA_PROP, optString, ownPaneOf, refuse, type VerbDef } from './common.ts'
import { issueCommand } from './command.ts'

/** The engines whose compaction the tether knows how to write (the slot's `kind`). */
export type CompactEngine = 'claude' | 'soul' | 'hands' | 'codex'

const COMPACT_ENGINES: ReadonlySet<string> = new Set<CompactEngine>(['claude', 'soul', 'hands', 'codex'])

/**
 * The compaction command for an engine: the command's name and its arguments (one line, absent when there are none).
 * claude, soul and hands take free text after `/compact`: "Also retain the information in <file>. <instructions>", each part
 * only when given. codex takes a bare `/compact` and no text: a file or instructions refuse with `unsupported-instructions`.
 * An engine the tether does not compact refuses with `unsupported`.
 */
export function compactCommand(engine: string | undefined, file?: string, instructions?: string): { name: 'compact'; args?: string } {
  if (engine === undefined || !COMPACT_ENGINES.has(engine)) refuse('unsupported', `o tether não sabe compactar a conversa de ${engine ? `um ${engine}` : 'uma guia sem agente'}`)
  const f = file?.trim() || undefined
  const i = instructions?.replace(/\s+/g, ' ').trim() || undefined
  if (f !== undefined && /[\r\n\x1b]/.test(f)) refuse('bad-request', 'file: o caminho tem de caber numa linha')
  if (engine === 'codex') {
    if (f !== undefined || i !== undefined) refuse('unsupported-instructions', 'o /compact do Codex não aceita arquivo nem instruções; chame sem file e sem instructions')
    return { name: 'compact' }
  }
  const parts = [...(f !== undefined ? [`Also retain the information in ${f}.`] : []), ...(i !== undefined ? [i] : [])]
  return parts.length > 0 ? { name: 'compact', args: parts.join(' ') } : { name: 'compact' }
}

export const compactVerb: VerbDef = {
  name: 'compact',
  needsProof: true,
  description: "Compact the conversation of an agent, with the engine's own compaction command. Without `guia`, your own pane: it needs your pane to be given to you (\"de si\"), is deferred to the end of your current turn and answers `deferred` (until then `agents context` shows `pendingCompact: true`); with `guia`, a pane you command, compacted when its turn ends. `file`: a file whose information the summary must keep; `instructions`: what else to keep. claude, soul and hands take both; codex compacts only bare (`unsupported-instructions` with either) and only when its pane is idle. The screen it leaves comes back to you as a notice. Measure with `agents context` first.",
  help: 'Compacta a conversa do agente de uma guia (sem guia: a sua, no fim do turno).',
  input: {
    type: 'object',
    properties: {
      guia: { ...GUIA_PROP, description: 'Absent: your own pane.' },
      file: { type: 'string', description: 'Absolute path of a file whose information the summary must retain (your saved state).' },
      instructions: { type: 'string', description: 'What else the summary must keep, in one line.' },
    },
  },
  positional: ['guia'],
  async run(deps, caller, args) {
    const guia = optString(args, 'guia') ?? ownPaneOf(caller)
    const resolved = commanded(deps, caller, guia, 'command')
    const cmd = compactCommand(resolved.target.slot?.kind, optString(args, 'file'), optString(args, 'instructions'))
    return issueCommand(deps, caller, resolved, cmd.name, cmd.args, true)
  },
}
