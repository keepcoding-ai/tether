// The channels extension: rooms where agents of any engine and the person talk. The truth lives in tetherd (a channel works
// with the app closed), under <home>/channels/; the roles are the pure rules of rules.ts. Without for-agents there are
// channels and no desk channel. The verbs' namespace is `channels` (the agent sees mcp__tether__channels_say, runs
// `tether channels say`). Ids never change.
import type { JsonSchema } from '../../app/shared/functions.ts'
import { inputOf, PERSONS_POWER } from '../command-input.ts'
import type { ExtensionManifest } from '../types.ts'
import { DEFAULT_PERSON_NAME } from './rules.ts'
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

const CHANNEL: JsonSchema = { type: 'string', minLength: 1, description: 'The id of the channel (not its name).' }
const AGENT: JsonSchema = { type: 'string', minLength: 1, description: 'The pane id of the agent (not its name).' }
const NAME: JsonSchema = { type: 'string', minLength: 1, maxLength: 40, description: 'Lowercase letters, digits and hyphens, no `#`.' }
const NEW_CHANNEL = inputOf(['name'], { name: NAME, title: { type: 'string', minLength: 1, description: 'What it is about, in a few words.' } })
const ON_AGENT = inputOf(['channel', 'agent'], { channel: CHANNEL, agent: AGENT })
const ON_AGENT_TARGETS = { channel: 'channel', agent: 'pane' }
const OVER_CHANNELS = `${PERSONS_POWER} any channel.`
const confirmed = (effect: string): JsonSchema => ({ type: 'boolean', description: `true does it with no question: ${effect}. Without it the person is asked on the screen.` })

/** The commands of the active channel pane, registered in code (renderer/pane-commands.ts). */
export const REACT_COMMAND = 'channels.react'
export const POLL_COMMAND_ID = 'channels.poll'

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
    palettePrefixes: [{ prefix: '#', name: 'canais' }, { prefix: '!', name: 'broadcasts' }],
    settings: {
      [SEND_DELAY_KEY]: {
        type: 'string', enum: SEND_DELAY_CHOICES, enumLabels: SEND_DELAY_LABELS, default: SEND_DELAY_DEFAULT, title: 'Envio com atraso',
        description: 'Quanto tempo uma mensagem sua espera na conversa, marcada como não entregue, antes de chegar aos membros do canal. Enquanto espera: "Cancelar" ou Esc na caixa traz o texto de volta; "Enviar já" ou Enter com a caixa vazia entrega na hora. Desligado: a mensagem sai na hora. Mensagens com anexo saem na hora.',
        order: 0,
      },
      moderatorName: {
        type: 'string', default: DEFAULT_PERSON_NAME, title: 'Seu nome nos canais',
        description: 'Com que nome a sua fala chega aos agentes nos canais, para eles saberem quem falou. O papel não muda: a sua fala continua valendo como a da pessoa dona deste tether. Vazio: "usuário".',
        order: 1,
        houseEffect: 'It is the person\'s own name: every agent in every channel reads their speech as coming from it.',
      },
    },
    commands: [
      {
        command: CMD.open, title: 'Abrir canal…', category: CATEGORY, icon: 'chats-circle',
        description: 'Use it to have a channel at hand on a desk: it opens there behind the tabs, and nobody is taken to it. It answers `opened: false` when the channel already has a pane.',
        input: inputOf(['channel', 'desk'], { channel: CHANNEL, desk: { type: 'string', minLength: 1, description: 'The id of the desk it opens on.' } }), targets: { channel: 'channel', desk: 'desk' },
      },
      {
        command: CMD.create, title: 'Criar canal…', category: CATEGORY, icon: 'chats-circle',
        description: `Use it to create a channel of the person. ${OVER_CHANNELS} It answers the id the other commands take, and opens nothing.`, scope: 'house', input: NEW_CHANNEL,
      },
      {
        command: CMD.createBroadcast, title: 'Criar broadcast…', category: CATEGORY, icon: 'chats-circle',
        description: `Use it to create a broadcast of the person: a room where only its owner speaks and each agent answers to the owner alone. ${OVER_CHANNELS} It answers the id, and opens nothing.`, scope: 'house', input: NEW_CHANNEL,
      },
      {
        command: CMD.join, title: 'Chamar agente a um canal…', category: CATEGORY, icon: 'user-plus', scope: 'house',
        description: `Use it to call one agent into a channel. ${OVER_CHANNELS} For several, command.channels.members.`,
        input: ON_AGENT, targets: ON_AGENT_TARGETS,
      },
      {
        command: CMD.remove, title: 'Tirar agente de um canal…', category: CATEGORY, icon: 'user-minus', scope: 'house',
        description: `Use it to take an agent out of a channel. ${OVER_CHANNELS}`,
        input: inputOf(['channel', 'agent'], { channel: CHANNEL, agent: AGENT, confirmed: confirmed('the agent stops receiving the channel and comes back only when called again; an owner taken out gives the channel up') }), targets: ON_AGENT_TARGETS,
      },
      {
        command: CMD.mute, title: 'Calar agente num canal…', category: CATEGORY, icon: 'speaker-slash', scope: 'house',
        description: `Use it to take the voice of an agent in a channel: it still reads. ${OVER_CHANNELS} command.channels.unmute gives it back.`,
        input: inputOf(['channel', 'agent'], { channel: CHANNEL, agent: AGENT, confirmed: confirmed('the agent cannot speak in the channel until it is unmuted') }), targets: ON_AGENT_TARGETS,
      },
      {
        command: CMD.unmute, title: 'Devolver a voz a um agente…', category: CATEGORY, icon: 'speaker-high', scope: 'house',
        description: `Use it to give an agent its voice back in a channel. ${OVER_CHANNELS}`,
        input: ON_AGENT, targets: ON_AGENT_TARGETS,
      },
      {
        command: CMD.deafen, title: 'Ensurdecer agente…', category: CATEGORY, icon: 'ear-slash', scope: 'house',
        description: `Use it to stop delivering a channel to an agent that stays a member. ${OVER_CHANNELS} command.channels.undeafen undoes it.`,
        input: ON_AGENT, targets: ON_AGENT_TARGETS,
      },
      {
        command: CMD.undeafen, title: 'Devolver a audição…', category: CATEGORY, icon: 'ear', scope: 'house',
        description: `Use it to deliver a channel again to an agent that was deafened. ${OVER_CHANNELS}`,
        input: ON_AGENT, targets: ON_AGENT_TARGETS,
      },
      {
        command: CMD.members, title: 'Membros do canal…', category: CATEGORY, icon: 'users', scope: 'house',
        description: `Use it to call several agents into a channel at once. ${OVER_CHANNELS} It answers who joined and, for each refused, why.`,
        input: inputOf(['channel', 'agents'], { channel: CHANNEL, agents: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, description: 'The pane ids of the agents to call.' } }), targets: { channel: 'channel', agents: 'pane' },
      },
      {
        command: CMD.close, title: 'Encerrar canal…', category: CATEGORY, icon: 'prohibit', scope: 'house',
        description: `Use it to close a channel. ${OVER_CHANNELS} command.channels.reopen opens it again. The channel of a desk follows the desk and refuses.`,
        input: inputOf(['channel'], { channel: CHANNEL, confirmed: confirmed('nobody can speak in it until it is reopened') }), targets: { channel: 'channel' },
      },
      {
        command: CMD.reopen, title: 'Reabrir canal…', category: CATEGORY, icon: 'arrow-counter-clockwise', scope: 'house',
        description: `Use it to reopen a closed channel. ${OVER_CHANNELS}`,
        input: inputOf(['channel'], { channel: CHANNEL, confirmed: confirmed('nothing is lost, and its members receive it again') }), targets: { channel: 'channel' },
      },
      {
        command: CMD.rename, title: 'Renomear canal', category: CATEGORY, icon: 'pencil-simple', scope: 'house',
        description: `Use it to give a channel another name. ${OVER_CHANNELS}`,
        input: inputOf(['channel', 'name'], { channel: CHANNEL, name: NAME }), targets: { channel: 'channel' },
      },
      {
        command: CMD.give, title: 'Dar canal…', category: CATEGORY, icon: 'crown-simple', scope: 'house',
        description: `Use it to make an agent the owner of a channel; it joins in the same act. ${OVER_CHANNELS}`,
        input: inputOf(['channel', 'agent'], { channel: CHANNEL, agent: { type: 'string', minLength: 1, description: 'The pane id of the new owner, or `user` for the person to take the channel back.' } }), targets: ON_AGENT_TARGETS,
      },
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
