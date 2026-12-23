// What Claude's questions say in the person's language (the chat's card, DetectedCard.said): only for a question known here, word
// by word; any other has none and shows as Claude wrote it. The names of the models come from the question and the status line.
import type { DetectedCard } from '../for-agents/conductor-api.ts'

const SWITCH_TITLE = /^Switch model\?$/
const SWITCH_YES = /^Yes, switch to (\S.*)$/
const SWITCH_NO = /^No, go back$/

/** Claude's "Switch model?" (2.1.352), asked when the conversation is cached for the current model. */
export const isSwitchModel = (card: DetectedCard): boolean =>
  SWITCH_TITLE.test(card.title) && card.options.length === 2 && SWITCH_YES.test(card.options[0]!.label) && SWITCH_NO.test(card.options[1]!.label)

// ---- the plan (ExitPlanMode) -------------------------------------------------------------------------------------------

/** The words the plan's card asks in the chat; the transcript's line of ExitPlanMode says the same (direct-log-claude.ts). */
export const PLAN_TITLE = 'O plano está pronto: aprova?'
const PLAN_PROCEED = /^\s*Would you like to proceed\?\s*$/m
const PLAN_MARK = /Ready to code\?|Here is Claude's plan|shift\+tab to approve with this feedback|Tell Claude what to change/
const PLAN_LABELS: Readonly<Record<string, string>> = {
  'Yes, and use auto mode': 'Sim, e seguir no automático',
  'Yes, manually approve edits': 'Sim, e aprovar cada edição',
  'Yes, auto-accept edits': 'Sim, e aceitar as edições',
  'Yes, and bypass permissions': 'Sim, e seguir sem permissões',
  'Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session': 'Sim, e seguir sem permissões nesta sessão',
  'Tell Claude what to change': 'Dizer o que mudar',
}

/** Claude's plan approval, known by its own words: the title is its first row, which depends on the rules the screen draws. */
export const isPlan = (card: DetectedCard): boolean => PLAN_PROCEED.test(card.text) && PLAN_MARK.test(card.text)

/**
 * The id of the option that asks for changes: the one with its words, else (the person is writing in that field in the
 * terminal, so its label is what she wrote) the one right above the hint of that field.
 */
export function changesOption(card: DetectedCard): string | undefined {
  const named = card.options.find((o) => o.label === 'Tell Claude what to change')
  if (named) return named.id
  const rows = card.text.split('\n')
  const hint = rows.findIndex((r) => r.trim() === 'shift+tab to approve with this feedback')
  const n = hint > 0 ? /^\s*(\d+)\./.exec(rows[hint - 1]!)?.[1] : undefined
  return n === undefined ? undefined : card.options[Number(n) - 1]?.id
}

/** The plan's card in Portuguese; `plan`: the text the hook brought, else what the screen shows stays. */
export function planSaid(card: DetectedCard, plan?: string): NonNullable<DetectedCard['said']> {
  return { title: PLAN_TITLE, text: plan ?? card.text, options: card.options.map((o) => ({ id: o.id, label: PLAN_LABELS[o.label] ?? o.label })) }
}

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
