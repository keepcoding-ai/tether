// CodeWhale as a built-in extension, the first engine declared with the agent CLI kit (src/agents/cli-kit): the daemon side
// registers the agent (adapter, screen-read turns, the codewhale and codewhale-dev profiles, MCP, skills) and its doctor
// checks; the renderer side how the app names and draws it. Turned off, its slots stay listed as "Agente indisponível".
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'codewhale',
  version: '1.0.0',
  displayName: 'CodeWhale',
  description: 'Painéis do CodeWhale, o agente de terminal da família DeepSeek.',
  hosts: ['renderer', 'daemon'],
  // Its agents reach the remote app as conversations ("Direto").
  contributes: { remote: [{ id: 'codewhale', use: 'direct', title: 'CodeWhale' }] },
}
