// Hermes (Nous Research's Hermes Agent) as a built-in extension, declared with the agent CLI kit (src/agents/cli-kit): the
// daemon side registers the agent (adapter, screen-read turns, the hermes and hermes-dev profiles; no MCP, no skills) and its
// doctor checks; the renderer side how the app names and draws it. Turned off, its slots stay listed as "Agente indisponível".
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'hermes',
  version: '1.0.0',
  displayName: 'Hermes',
  description: 'Painéis do Hermes Agent, o agente de terminal da Nous Research.',
  hosts: ['renderer', 'daemon'],
  // Its agents reach the remote app as conversations ("Direto").
  contributes: { remote: [{ id: 'hermes', use: 'direct', title: 'Hermes' }] },
}
