// Qwen Code as a built-in extension, declared with the agent CLI kit (src/agents/cli-kit): the daemon side registers the agent
// (adapter, turns reported by the hooks of its per-slot settings layer, the qwen and qwen-dev profiles, MCP in the same layer,
// skills as system prompt text) and its doctor checks; the renderer side how the app names and draws it. Turned off, its slots
// stay listed as "Agente indisponível".
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'qwen',
  version: '1.0.0',
  displayName: 'Qwen Code',
  description: 'Painéis do Qwen Code, o agente de terminal da Qwen.',
  hosts: ['renderer', 'daemon'],
  // Its agents reach the remote app as conversations ("Direto").
  contributes: { remote: [{ id: 'qwen', use: 'direct', title: 'Qwen Code' }] },
}
