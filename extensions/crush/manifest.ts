// Crush (Charm) as a built-in extension, declared with the agent CLI kit (src/agents/cli-kit): the daemon side registers the agent
// (adapter, turns reported by the hooks of its per-slot config folder, the crush and crush-dev profiles, MCP and skills in the same
// folder) and its doctor checks; the renderer side how the app names and draws it. Turned off, its slots stay listed as
// "Agente indisponível".
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'crush',
  version: '1.0.0',
  displayName: 'Crush',
  description: 'Painéis do Crush, o agente de terminal da Charm.',
  hosts: ['renderer', 'daemon'],
  // Its agents reach the remote app as conversations ("Direto").
  contributes: { remote: [{ id: 'crush', use: 'direct', title: 'Crush' }] },
}
