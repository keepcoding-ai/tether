// Grok Build as a built-in extension, declared with the agent CLI kit (src/agents/cli-kit): the daemon side registers the agent
// (adapter, turns reported by the hooks of its per-slot plugin, the grok and grok-dev profiles, MCP in the same plugin, skills as a
// second plugin) and its doctor checks; the renderer side how the app names and draws it. Turned off, its slots stay listed as
// "Agente indisponível".
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'grok',
  version: '1.0.0',
  displayName: 'Grok Build',
  description: 'Painéis do Grok Build, o agente de terminal da xAI.',
  hosts: ['renderer', 'daemon'],
  // Its agents reach the remote app as conversations ("Direto").
  contributes: { remote: [{ id: 'grok', use: 'direct', title: 'Grok Build' }] },
}
