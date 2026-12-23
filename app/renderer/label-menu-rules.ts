// The rules of the label menu and editor (label-menu.ts), no DOM. The catalog's and a pane's own rules are in
// app/shared/label-rules.ts.
import { createLabel, findLabel, type Label, type LabelDraft } from '../shared/label-rules.ts'

/** The icons the editor offers before any search. */
export const LABEL_ICON_CHOICES: readonly string[] = [
  'eye', 'fire', 'briefcase', 'hourglass', 'flag', 'star', 'bug', 'rocket',
  'flask', 'lock', 'clock', 'warning', 'lightbulb', 'heart', 'book-open', 'check-circle',
]

/** The grid without a search: the choices, led by the label's icon when it is not one of them. */
export function iconChoices(current: string): string[] {
  return LABEL_ICON_CHOICES.includes(current) ? [...LABEL_ICON_CHOICES] : [current, ...LABEL_ICON_CHOICES]
}

/** How many panes wear the label, from the label ids of every pane. */
export function wearerCount(worn: readonly (readonly string[])[], labelId: string): number {
  return worn.filter(ids => ids.includes(labelId)).length
}

export function deleteQuestion(name: string, panes: number): string {
  const rest = panes === 0 ? 'Não está em nenhuma guia.' : panes === 1 ? 'Está em 1 guia, que fica sem ela.' : `Está em ${panes} guias, que ficam sem ela.`
  return `Excluir "${name}"? ${rest}`
}

/** Whether another label already has this name (names are matched without case, as `agents label` does). */
export function nameTaken(catalog: readonly Label[], name: string, exceptId?: string): boolean {
  const found = findLabel(catalog, name)
  return found !== undefined && found.id !== exceptId
}

/** "Criar e marcar": the label of that name when the catalog has it, else a new one. Undefined when the name is empty. */
export function createOrReuse(catalog: readonly Label[], draft: LabelDraft, now = Date.now()): { catalog: Label[]; label: Label } | undefined {
  const found = findLabel(catalog, draft.name)
  return found ? { catalog: [...catalog], label: found } : createLabel(catalog, draft, now)
}
