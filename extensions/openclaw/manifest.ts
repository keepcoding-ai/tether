// OpenClaw as a built-in extension: no agent and no new tab, one background process recipe, the OpenClaw Gateway
// (`openclaw gateway --port ${port}` in the foreground, never `gateway install`, which would put a Scheduled Task / service
// outside the tether), listed in the Processos pad's "Receitas" and started only when the person presses "Ligar". Its state
// lives in the tether's home (OPENCLAW_STATE_DIR), so the person's ~/.openclaw is untouched. The gateway's token is never in
// the recipe: OpenClaw reads OPENCLAW_GATEWAY_TOKEN from the environment the process inherits; the doctor says so (daemon.ts).
import type { ExtensionManifest, ProcRecipeContribution } from '../types.ts'

/** OpenClaw's own default gateway port (docs/gateway/index.md): the recipe starts there and takes the next free one if busy. */
export const OPENCLAW_GATEWAY_PORT = 18789

export const GATEWAY_RECIPE: ProcRecipeContribution = {
  id: 'gateway',
  label: 'OpenClaw Gateway',
  description: 'Gateway do OpenClaw (mensageria e API) com a casa no tether',
  command: 'openclaw',
  args: ['gateway', '--port', '${port}'],
  env: { OPENCLAW_STATE_DIR: '${home}/openclaw/state' },
  port: OPENCLAW_GATEWAY_PORT,
  lease: { duration: '24h', reason: 'gateway do OpenClaw ligado pela pessoa: serviço da sessão, renove se ele deve seguir' },
}

export const manifest: ExtensionManifest = {
  id: 'openclaw',
  version: '1.0.0',
  displayName: 'OpenClaw',
  description: 'A receita do Gateway do OpenClaw na prancheta Processos, e a checagem dele no tether doctor.',
  hosts: ['renderer', 'daemon'],
  contributes: {
    procRecipes: [GATEWAY_RECIPE],
  },
}
