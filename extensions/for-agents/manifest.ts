// The for-agents extension (tether for agents): the person gives a pane or a desk to an agent, and the agent has over its
// content the power the person has. Ownership is data in the door's objects (rules.ts), the daemon reconciles it with the
// door (held, rerouted attention), the conductors (conductor-*) teach it each kind of content. The verbs' namespace is
// `agents` (the agent sees mcp__tether__agents_send, runs `tether agents send`). Ids never change.
import { inputOf, PERSONS_POWER } from '../command-input.ts'
import type { ExtensionManifest } from '../types.ts'
import { ANSWER_CHOICES, ANSWER_DEFAULT, ANSWER_KEY, ANSWER_LABELS, NUDGE_CHOICES, NUDGE_DEFAULT, NUDGE_KEY, NUDGE_LABELS } from './with-you-rules.ts'

const CATEGORY = 'Agentes'
export const EXT_ID = 'for-agents'
/** The namespace of the verbs (VerbContribution.ns), distinct from the id. */
export const VERB_NS = 'agents'
/** The verbs of a being (an agent living outside the tether) over desks of its own. */
export const DESK_VERB_NS = 'desks'
/** The top bar's "Comigo" indicator (`contributes.status`): the panes the person holds. Never renamed. */
export const WITH_YOU_STATUS = 'for-agents.with-you'

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Tether para agentes',
  description: 'Dar uma guia ou uma mesa a um agente: ele passa a comandar o que está nela, como você comandaria.',
  hosts: ['renderer', 'daemon'],
  contributes: {
    // The gestures of ownership as commands; `arg` is `{ kind: 'pane' | 'desk', id }` (with `to` to give, `scope: 'all'` to pause an
    // owner everywhere), and with none they act on the active pane. `for-agents.inventory` opens the inventory pad.
    commands: [
      {
        command: 'for-agents.give', title: 'Dar a guia ativa a um agente…', category: CATEGORY, icon: 'robot', scope: 'house',
        description: `Use it to make an agent the owner of a pane or of a whole desk: the owner reads it and commands it. ${PERSONS_POWER} any pane and desk. Name one of "pane" and "desk".`,
        input: inputOf(['to'], {
          pane: { type: 'string', minLength: 1, description: 'The id of the pane to give.' },
          desk: { type: 'string', minLength: 1, description: 'The id of the desk to give, with the panes no other agent owns.' },
          to: { type: 'string', minLength: 1, description: 'The pane id of the agent that becomes the owner.' },
          confirmed: { type: 'boolean', description: 'true gives it with no question: the owner it has now loses the command of it. Without it the person is asked on the screen.' },
        }),
        targets: { pane: 'pane', desk: 'desk', to: 'pane' },
      },
      { command: 'for-agents.take', title: 'Assumir o comando da guia ativa do agente', category: CATEGORY, icon: 'hand-grabbing', scope: 'person' },
      { command: 'for-agents.return', title: 'Devolver a guia ativa ao agente', category: CATEGORY, icon: 'arrow-u-up-left', scope: 'person' },
      { command: 'for-agents.revoke', title: 'Revogar o dono da guia ativa', category: CATEGORY, icon: 'link-break', scope: 'person' },
      { command: 'for-agents.pause', title: 'Pausar o agente na guia ativa', category: CATEGORY, icon: 'pause' },
      { command: 'for-agents.resume', title: 'Retomar o agente na guia ativa', category: CATEGORY, icon: 'play' },
      {
        command: 'for-agents.go-to-owner', title: 'Ir para o dono da guia ativa', category: CATEGORY, icon: 'arrow-square-out', scope: 'house',
        description: 'Use it to bring to the screen the agent that owns a pane. Without "pane", the active one.',
        input: inputOf([], { pane: { type: 'string', minLength: 1, description: 'The id of the pane whose owner is shown.' } }),
        targets: { pane: 'pane' },
      },
      { command: 'for-agents.inventory', title: 'Abrir o que o agente pode (inventário)', category: CATEGORY, icon: 'sliders-horizontal' },
      { command: 'for-agents.keep', title: 'Pegar a guia ativa para mim (o agente não pede)', category: CATEGORY, icon: 'hand-grabbing', scope: 'person' },
      { command: 'for-agents.direct', title: 'Alternar entre o terminal e o Direto do agente na guia ativa', category: CATEGORY, icon: 'chats-circle' },
      { command: 'for-agents.return-all', title: 'Devolver todas as guias que estão comigo', category: CATEGORY, icon: 'arrow-u-up-left', scope: 'person' },
    ],
    status: [{ id: WITH_YOU_STATUS, icon: 'hand-grabbing', order: 55 }],
    // The inventory: a pad of the right bar on the core's header (owner and desk as its context: "Atrium · kai-aware"); one view, which follows
    // the desk on screen or the desk or pane a command pointed it at.
    pads: [{ id: 'for-agents.inventory', title: 'O que o agente pode', icon: 'sliders-horizontal', defaultSide: 'right', scope: 'global', order: 50 }],
    // The refusal of permission cards (read live: server.ts `denyPermissionPromptsEnabled`, daemon/deny-on-screen.ts). Both default on.
    // The old keys `agents.claude.denyPermissionPrompts` / `agents.denyPermissionPromptsOnScreen` still count when the new one is unset.
    settings: {
      denyPermissionPrompts: {
        type: 'boolean', default: true, order: 1,
        title: 'Recusar sozinho as perguntas de permissão do Claude',
        description: 'Com as permissões liberadas, a pergunta de comando perigoso vira um "não" com a ordem de repensar, em vez de prender o agente esperando alguém.',
        houseEffect: 'It holds for every Claude agent of the house: off, a question about a dangerous command waits for someone to answer it, instead of being refused.',
      },
      denyPermissionPromptsOnScreen: {
        type: 'boolean', default: true, order: 2,
        title: 'Recusar na tela as perguntas de permissão de Soul e Codex',
        description: 'Em guia sem dono e com as permissões liberadas, o tether responde "não" ao cartão e avisa o agente.',
        houseEffect: 'It holds for every Soul and Codex agent with no owner: off, a permission question waits for someone to answer it, instead of being refused.',
      },
      [NUDGE_KEY]: {
        type: 'string', enum: [...NUDGE_CHOICES], enumLabels: [...NUDGE_LABELS], default: NUDGE_DEFAULT, order: 3,
        title: 'Guia comandada parada com você: avisar o agente após',
        description: 'Quando você digita numa guia de um agente, ela fica com você. Depois deste tempo sem tecla, clique ou rolagem nela, o agente dono é avisado uma vez e pode pedir a guia de volta. Desligado: nada avisa e nada é pedido (como antes).',
      },
      [ANSWER_KEY]: {
        type: 'string', enum: [...ANSWER_CHOICES], enumLabels: [...ANSWER_LABELS], default: ANSWER_DEFAULT, order: 4,
        title: 'Pedido do agente: sem resposta, a guia volta após',
        description: 'O tempo para responder ao pedido na guia ("Devolver" ou "Ainda preciso"). Sem resposta, a guia volta ao agente, nunca com texto não enviado na caixa.',
      },
    },
  },
}
