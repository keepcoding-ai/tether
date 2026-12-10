// Claude Code inherits trust from the ancestors of a folder: once someone accepts the dialog for `C:/` (or any parent), no folder
// under it meets the dialog again. The e2e that expects the dialog asks first whether the machine will show it.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface ClaudeConfigTrust { projects?: Record<string, { hasTrustDialogAccepted?: boolean } | undefined> }

const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')

/** The trusted folder (as the config names it) that is `folder` or one of its ancestors; undefined when none is. */
export function trustedAbove(config: ClaudeConfigTrust | undefined, folder: string): string | undefined {
  const win = /^[A-Za-z]:/.test(folder)
  const fold = (s: string): string => (win ? s.toLowerCase() : s)
  const target = fold(norm(folder))
  for (const [key, entry] of Object.entries(config?.projects ?? {})) {
    if (entry?.hasTrustDialogAccepted !== true) continue
    const k = fold(norm(key))
    if (target === k || target.startsWith(`${k}/`)) return key.replace(/\\/g, '/')
  }
  return undefined
}

/** Reads only the trust flags of Claude's user config; an unreadable config trusts nothing. */
export function readClaudeTrust(): ClaudeConfigTrust | undefined {
  try {
    const j = JSON.parse(readFileSync(join(process.env.CLAUDE_CONFIG_DIR ?? homedir(), '.claude.json'), 'utf8')) as ClaudeConfigTrust
    return { projects: Object.fromEntries(Object.entries(j.projects ?? {}).map(([k, v]) => [k, { hasTrustDialogAccepted: v?.hasTrustDialogAccepted }])) }
  } catch { return undefined }
}
