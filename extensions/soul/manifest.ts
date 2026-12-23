// The soul-cli agent as a built-in extension (F9 slice 4): the daemon side registers the agent (adapter, attention,
// default profile, reserved args, TETHER_SOUL_ARGS), its doctor check and the service of the chat tab (serve/); the renderer side
// registers how the app names and draws it (AgentUi) and the chat tab (renderer/). Turned off, its slots stay listed as
// "Agente indisponível" until it is back on.
import type { ExtensionManifest, PaneTypeContribution } from '../types.ts'

/** The chat tab: id `soul-chat:<uuid>`, one per conversation on screen. Saved in layout.json: the names never change. */
export const CHAT_PREFIX = 'soul-chat:'
export const CHAT_COMPONENT = 'soul-chat'
export const CHAT_TAB = 'soul-chat-tab'
export const CHAT_ITEM = 'soul-chat'

/** The tab as layout.json knows it; everything is rebuilt from its params (renderer/chat-source.ts ChatParams). */
export const CHAT_LAYOUT: PaneTypeContribution = {
  id: 'soul-chat', idPrefix: CHAT_PREFIX, component: CHAT_COMPONENT, tabComponent: CHAT_TAB, remote: 'pc-only',
  optionsOf: p => ({ id: p.id, component: CHAT_COMPONENT, tabComponent: CHAT_TAB, title: p.title ?? 'soul em chat', params: p.params ?? {} }),
}

export const manifest: ExtensionManifest = {
  id: 'soul',
  version: '1.2.0',
  displayName: 'soul',
  description: 'Painéis do soul-cli que retomam a própria sessão, e a conversa com o soul numa guia de chat.',
  hosts: ['renderer', 'daemon'],
  contributes: {
    paneTypes: [CHAT_LAYOUT],
    chooser: {
      groups: [],
      items: [{
        id: CHAT_ITEM, group: 'soul', name: 'soul em chat', hint: 'A mesma conversa, sem terminal', icon: 'chats-circle',
        keywords: ['soul', 'chat', 'conversa', 'agente'], button: { verb: 'open', name: 'soul em chat' },
      }],
    },
    // Its terminal agents reach the remote app as conversations ("Direto").
    remote: [{ id: 'soul', use: 'direct', title: 'soul' }],
  },
}
