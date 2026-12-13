// oh-my-pi as a built-in extension, declared with the agent CLI kit (src/agents/cli-kit): the daemon side registers the agent
// (adapter, turns reported by its per-slot omp extension, the omp and omp-dev profiles, MCP, skills) and its doctor checks; the
// renderer side how the app names and draws it. Turned off, its slots stay listed as "Agente indisponível".
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'omp',
  version: '1.0.0',
  displayName: 'oh-my-pi',
  description: 'Painéis do oh-my-pi (omp), o agente de terminal derivado do pi.',
  hosts: ['renderer', 'daemon'],
  // Its agents reach the remote app as conversations ("Direto").
  contributes: { remote: [{ id: 'omp', use: 'direct', title: 'oh-my-pi' }] },
}
