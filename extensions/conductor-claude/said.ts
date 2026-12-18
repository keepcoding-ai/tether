// What Claude's questions say in the person's language (the chat's card, DetectedCard.said): only for a question known here, word
// by word; any other has none and shows as Claude wrote it. The names of the models come from the question and the status line.
import type { DetectedCard } from '../for-agents/conductor-api.ts'

const SWITCH_TITLE = /^Switch model\?$/
const SWITCH_YES = /^Yes, switch to (\S.*)$/
const SWITCH_NO = /^No, go back$/

/** Claude's "Switch model?" (2.1.352), asked when the conversation is cached for the current model. */
export const isSwitchModel = (card: DetectedCard): boolean =>
  SWITCH_TITLE.test(card.title) && card.options.length === 2 && SWITCH_YES.test(card.options[0]!.label) && SWITCH_NO.test(card.options[1]!.label)

/** The question in Portuguese; `current`: the name of the model in use, when known. Undefined for a question not known here. */
export function saidOf(card: DetectedCard, current?: string): DetectedCard['said'] {
  if (!isSwitchModel(card)) return undefined
  const [yes, no] = card.options as [DetectedCard['options'][number], DetectedCard['options'][number]]
  const wanted = SWITCH_YES.exec(yes.label)![1]!.trim()
  // The status line may lag behind a change: a current model that is the one offered is not the current one.
  const stays = current !== undefined && current !== '' && current.toLowerCase() !== wanted.toLowerCase() ? `Continuar no ${current}` : 'Continuar como está'
  return {
    title: `Trocar para o ${wanted}?`,
    text: 'A próxima resposta vai demorar mais e gastar mais tokens: o Claude relê a conversa inteira com o modelo novo.',
    options: [{ id: yes.id, label: 'Trocar' }, { id: no.id, label: stays }],
  }
}
