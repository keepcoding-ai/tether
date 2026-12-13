// OpenClaude (a fork of Claude Code that talks to other providers) as a built-in extension: the claude engine's factory
// (src/agents/claude-like.ts) with OpenClaude's data. The daemon side registers the agent (the openclaude and openclaude-dev
// profiles, hooks, MCP, skills, the door's channel) and its doctor checks; the renderer side how the app names and draws it.
// Its conductor rides in conductor-claude. Turned off, its slots stay listed as "Agente indisponível".
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'openclaude',
  version: '1.0.0',
  displayName: 'OpenClaude',
  description: 'Painéis do OpenClaude, o Claude Code de outros provedores, que retomam a própria sessão.',
  hosts: ['renderer', 'daemon'],
  // Its agents reach the remote app as conversations ("Direto").
  contributes: { remote: [{ id: 'openclaude', use: 'direct', title: 'OpenClaude' }] },
}
