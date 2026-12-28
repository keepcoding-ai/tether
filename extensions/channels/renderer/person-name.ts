// The person's name in the channels, for the app's screen: what she chose in the settings, else the one the daemon says
// (`moderator` in the answers of `list` and `history`: her user's name), which is what the lines' `to` name her by.
import type { TetherUi } from '../../../app/renderer/ext-api.ts'
import { DEFAULT_MODERATOR_NAME } from './view-model.ts'

let told: string | undefined

/** Keeps the name an answer of the daemon brought. */
export function tellPersonName(answer: { moderator?: { name: string } }): void {
  if (answer.moderator?.name) told = answer.moderator.name
}

export const personNameOf = (ui: Pick<TetherUi, 'settings'>): string => ui.settings.get<string>('moderatorName') ?? told ?? DEFAULT_MODERATOR_NAME
