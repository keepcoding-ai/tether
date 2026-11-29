// The polite pause on the agent door: daemon only. The batch, its deadlines and the report file stay in the core
// (src/daemon/server.ts, src/daemon/pause.ts); this extension gives the agent its three answers as tools and carries the
// core's request to the agent mid-turn through the door's delivery.
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'pause',
  version: '0.1.0',
  displayName: 'Pausa gentil',
  description: 'Entrega o pedido de pausa ao agente no meio do turno e dá a ele as respostas de pausa como ferramentas.',
  hosts: ['daemon'],
}
