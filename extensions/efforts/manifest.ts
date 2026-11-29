// The efforts extension: units of work any agent and the person carry together. The truth lives in tetherd, under
// <home>/efforts/ (daemon/store.ts); each effort has an owner agent and a channel of its own (daemon/channel.ts). No lock:
// anyone may do anything, and every change goes into the effort's Activity with who did it. The verbs' namespace is `efforts`
// (the agent sees mcp__tether__efforts_create, runs `tether efforts create`). Ids never change.
import type { ExtensionManifest } from '../types.ts'

export const EXT_ID = 'efforts'
/** The namespace of the verbs (VerbContribution.ns), distinct from the id. */
export const VERB_NS = 'efforts'

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Efforts',
  description: 'Frentes de trabalho que agentes e você tocam juntos: cada uma com dono, estado, agora e próximo, decisões, anexos, atividades e um canal próprio.',
  hosts: ['daemon'],
  optional: true,
  requires: ['channels'],
}
