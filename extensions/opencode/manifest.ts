// OpenCode as a built-in extension, declared with the agent CLI kit (src/agents/cli-kit): the daemon side registers the agent
// (adapter, turns reported by its per-slot server plugin, the opencode and opencode-dev profiles, MCP and skills through
// OPENCODE_CONFIG_CONTENT) and its doctor checks; the renderer side how the app names and draws it. Turned off, its slots stay
// listed as "Agente indisponível".
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'opencode',
  version: '1.0.0',
  displayName: 'OpenCode',
  description: 'Painéis do OpenCode (v2), o agente de terminal de código aberto.',
  hosts: ['renderer', 'daemon'],
  // Its agents reach the remote app as conversations ("Direto").
  contributes: { remote: [{ id: 'opencode', use: 'direct', title: 'OpenCode' }] },
}
