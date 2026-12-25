// The palette's rows of a channel pane (what has a key has a menu): the poll and the reactions, on the pane that is active.
// With an input, the poll and the reaction to the last speech act on the channel it names, and no pane is needed.
import type { Command } from '../../../app/renderer/commands.ts'
import type { TetherUi } from '../../../app/renderer/ext-api.ts'
import { inputOf, withInput } from '../../command-input.ts'
import type { ChannelSummary } from '../daemon/requests.ts'
import { CATEGORY, manifest, POLL_COMMAND_ID, REACT_COMMAND } from '../manifest.ts'
import { POLL_OPTION_MAX, POLL_OPTIONS_MAX, POLL_OPTIONS_MIN, POLL_QUESTION_MAX } from '../rules.ts'
import { pollAct, reactLastAct } from './agent-acts.ts'
import { FIVE } from './reactions.ts'

/** What the rows ask of the active channel pane. */
export interface PaneActs {
  openPollForm(): void
  reactFocused(emoji: string | undefined, last?: boolean): void
}

const CHANNEL = { type: 'string', minLength: 1, description: 'The id of the channel (not its name).' }

export function paneCommands(ui: TetherUi, active: () => PaneActs | undefined, channelList: () => readonly ChannelSummary[]): Command[] {
  const row = { group: CATEGORY, icon: 'chats-circle', when: (ctx: { paneType?: string }): boolean => ctx.paneType === manifest.contributes!.paneTypes![0]!.id }
  const react = { ...row, ignoreRepeat: true, scope: 'house' as const }
  return [
    {
      ...row, scope: 'house', id: POLL_COMMAND_ID, title: 'Abrir enquete…',
      description: 'Use it to put a question to the vote in a channel, in the name of the person; for a poll of yours, use the verbs of the channels. It answers the poll\'s number, when it closes and who is not hearing now.',
      input: inputOf(['channel', 'question'], {
        channel: CHANNEL,
        question: { type: 'string', minLength: 1, maxLength: POLL_QUESTION_MAX },
        options: { type: 'array', items: { type: 'string', minLength: 1, maxLength: POLL_OPTION_MAX }, minItems: POLL_OPTIONS_MIN, maxItems: POLL_OPTIONS_MAX, description: 'The choices. Without them the vote is ok or not.' },
        voters: { type: 'array', items: { type: 'string', minLength: 1 }, description: 'The pane ids of the agents called to vote. A broadcast needs them; elsewhere they may be left out when `person` votes.' },
        person: { type: 'boolean', description: 'true calls the person to vote too.' },
        minutes: { type: 'integer', minimum: 1, maximum: 24 * 60, description: 'How long it stays open; 10 when left out.' },
      }),
      targets: { channel: 'channel', voters: 'pane' },
      run: withInput(pollAct(ui, channelList), () => { active()?.openPollForm() }),
    },
    { ...react, id: REACT_COMMAND, title: 'Reagir à fala focada…', description: 'It opens the choice of a reaction for the person. To react yourself, run command.channels.react.last.', run: () => { active()?.reactFocused(undefined) } },
    {
      ...react, id: `${REACT_COMMAND}.last`, title: 'Reagir à última fala…',
      description: 'Use it to put a reaction on the newest speech of a channel, in the name of the person; for a reaction of yours, use the verbs of the channels.',
      input: inputOf(['channel', 'reaction'], {
        channel: CHANNEL, reaction: { type: 'string', minLength: 1, description: `An emoji, or one of: ${FIVE.map(f => f.name).join(', ')}.` },
      }),
      targets: { channel: 'channel' },
      run: withInput(reactLastAct(ui), () => { active()?.reactFocused(undefined, true) }),
    },
    ...FIVE.map((f): Command => ({
      ...react, id: `${REACT_COMMAND}.${f.name}`, title: `Reagir à fala focada: ${f.emoji} ${f.label}`,
      run: () => { active()?.reactFocused(f.emoji) },
    })),
  ]
}
