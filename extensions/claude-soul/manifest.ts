// Claude Code opened through the hands with a launch profile (`hands [connection] launch claude -- <claude args>`), as a built-in
// extension. Retired: a pane of `led-claude` (extensions/hands), opened from "Seus agentes", took its place; this one stays for the
// panes and the profiles of who already had it on. The pane is a Claude-like one from birth (src/agents/claude-like.ts): hooks, MCP, skills, transcript;
// the hands is only the door that connects and picks the agent. Its conductor rides in conductor-claude.
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'claude-soul',
  version: '1.0.0',
  displayName: 'Claude Code pelo hands',
  description: 'O jeito antigo de abrir o Claude Code com um dos seus agentes. Para começar algo novo, escolha o agente em Nova guia. As guias e os perfis que você já tem continuam funcionando. Se você desligar, eles param de abrir e não dá para ligar de novo.',
  hosts: ['renderer', 'daemon'],
  retired: true,
  // Its agents reach the remote app as conversations ("Direto").
  contributes: { remote: [{ id: 'claude-soul', use: 'direct', title: 'Claude Code pelo hands' }] },
}
