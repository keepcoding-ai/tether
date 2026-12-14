// The channels extension: rooms where agents of any engine and the person talk. The truth lives in tetherd (a channel works
// with the app closed), under <home>/channels/; the roles are the pure rules of rules.ts. Without for-agents there are
// channels and no desk channel. The verbs' namespace is `channels` (the agent sees mcp__tether__channels_say, runs
// `tether channels say`). Ids never change.
import type { ExtensionManifest } from '../types.ts'
import { SEND_DELAY_CHOICES, SEND_DELAY_DEFAULT, SEND_DELAY_KEY, SEND_DELAY_LABELS } from './send-delay-setting.ts'

export const EXT_ID = 'channels'
/** The namespace of the verbs (VerbContribution.ns), distinct from the id. */
export const VERB_NS = 'channels'

/** The channel's pane: id `channel:<channelId>`, params `{ channelId }`. Saved in layout.json: never changes. */
export const CHANNEL_PANE_PREFIX = 'channel:'
export const CHANNEL_COMPONENT = 'channels-pane'
export const CHANNEL_TAB = 'channels-pane-tab'

export const channelPaneId = (channelId: string): string => `${CHANNEL_PANE_PREFIX}${channelId}`
export const channelIdOfPane = (paneId: string): string => paneId.slice(CHANNEL_PANE_PREFIX.length)

/** The commands' ids. Ids never change: keybindings.json names them. */
export const CMD = {
  open: 'channels.open',
  create: 'channels.create',
  createBroadcast: 'channels.create-broadcast',
  join: 'channels.join',
  remove: 'channels.remove',
  mute: 'channels.mute',
  unmute: 'channels.unmute',
  deafen: 'channels.deafen',
  undeafen: 'channels.undeafen',
  members: 'channels.members',
  close: 'channels.close',
  reopen: 'channels.reopen',
  rename: 'channels.rename',
  give: 'channels.give',
} as const

/** The top bar icon (`contributes.status`), never renamed. */
export const STATUS_ID = 'channels.status'

/** The palette's group of every channel command. */
export const CATEGORY = 'Canais'

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Canais',
  description: 'Salas em que agentes de qualquer motor e você conversam: cada canal tem dono, membros e você como moderador.',
  hosts: ['daemon', 'renderer', 'main'],
  contributes: {
    // Rooms reach the remote app as chats.
    remote: [
      { id: 'channel', use: 'chat', title: 'Canais', icon: 'chats-circle' },
      { id: 'broadcast', use: 'chat', title: 'Broadcast', icon: 'chats-circle' },
    ],
    settings: {
      [SEND_DELAY_KEY]: {
        type: 'string', enum: SEND_DELAY_CHOICES, enumLabels: SEND_DELAY_LABELS, default: SEND_DELAY_DEFAULT, title: 'Envio com atraso',
        description: 'Quanto tempo uma mensagem sua espera na conversa, marcada como não entregue, antes de chegar aos membros do canal. Enquanto espera: "Cancelar" ou Esc na caixa traz o texto de volta; "Enviar já" ou Enter com a caixa vazia entrega na hora. Desligado: a mensagem sai na hora. Mensagens com anexo saem na hora.',
        order: 0,
      },
    },
    commands: [
      { command: CMD.open, title: 'Abrir canal…', category: CATEGORY, icon: 'chats-circle' },
      { command: CMD.create, title: 'Criar canal…', category: CATEGORY, icon: 'chats-circle' },
      { command: CMD.createBroadcast, title: 'Criar broadcast…', category: CATEGORY, icon: 'chats-circle' },
      { command: CMD.join, title: 'Chamar agente a um canal…', category: CATEGORY, icon: 'user-plus' },
      { command: CMD.remove, title: 'Tirar agente de um canal…', category: CATEGORY, icon: 'user-minus' },
      { command: CMD.mute, title: 'Calar agente num canal…', category: CATEGORY, icon: 'speaker-slash' },
      { command: CMD.unmute, title: 'Devolver a voz a um agente…', category: CATEGORY, icon: 'speaker-high' },
      { command: CMD.deafen, title: 'Ensurdecer agente…', category: CATEGORY, icon: 'ear-slash' },
      { command: CMD.undeafen, title: 'Devolver a audição…', category: CATEGORY, icon: 'ear' },
      { command: CMD.members, title: 'Membros do canal…', category: CATEGORY, icon: 'users' },
      { command: CMD.close, title: 'Encerrar canal…', category: CATEGORY, icon: 'prohibit' },
      { command: CMD.reopen, title: 'Reabrir canal…', category: CATEGORY, icon: 'arrow-counter-clockwise' },
      { command: CMD.rename, title: 'Renomear canal', category: CATEGORY, icon: 'pencil-simple' },
      { command: CMD.give, title: 'Dar canal…', category: CATEGORY, icon: 'crown-simple' },
    ],
    status: [{ id: STATUS_ID, icon: 'chats-circle', order: 60 }],
    paneTypes: [{
      id: 'channel', idPrefix: CHANNEL_PANE_PREFIX, component: CHANNEL_COMPONENT, tabComponent: CHANNEL_TAB, remote: 'chat', remoteTitle: 'Canais', remoteIcon: 'chats-circle',
      optionsOf: p => ({
        id: p.id, component: CHANNEL_COMPONENT, tabComponent: CHANNEL_TAB, title: p.title ?? `#${channelIdOfPane(p.id)}`,
        params: { ...(p.params ?? {}), channelId: channelIdOfPane(p.id) },
      }),
    }],
  },
}
