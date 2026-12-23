// Aider as a built-in extension, declared with the agent CLI kit (src/agents/cli-kit): the daemon side registers the agent
// (adapter, screen-read turns, the aider and aider-dev profiles; no MCP, no skills) and its doctor checks; the renderer side how
// the app names and draws it. Turned off, its slots stay listed as "Agente indisponível".
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'aider',
  version: '1.0.0',
  displayName: 'Aider',
  description: 'Painéis do Aider, o assistente de programação em par que edita o seu repositório.',
  hosts: ['renderer', 'daemon'],
  // Its agents reach the remote app as conversations ("Direto").
  contributes: { remote: [{ id: 'aider', use: 'direct', title: 'Aider' }] },
}
