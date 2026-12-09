// A panel pad (`<pad id>@<panel id>`) is its panel's own place: the panel itself never goes in. A pane inside its own pad
// sits in no desk, so no desk list, move or link reaches it again. desk.ts asks this through `DeskHost.refusePane` at every
// door a pane comes in by (a drag, a drop on an edge or an empty frame); main.ts asks it in "Mover…" and in a note link
// with `--pad`. Pure (unit-tested in test/unit/app.self-pad-rules.test.ts).

/** The pad a pane is about to enter: a panel pad names its panel; a desk pad or the global pad has no panel. */
export interface PadOwner { padId: string; panelId?: string | undefined; deskId?: string | undefined }

/** Why `paneId` may not enter `pad` (it is the pad's own panel), with the pane and the pad named; undefined when it may. */
export function selfPadRefusal(paneId: string, pad: PadOwner): string | undefined {
  if (pad.panelId === undefined || pad.panelId !== paneId) return undefined
  return `A guia ${paneId} não pode entrar na prancheta ${pad.padId}@${pad.panelId}: é a prancheta dela mesma, e lá dentro ela sairia de todas as mesas.`
}

/** The next step, after the refusal, by the door that asked. */
export const SELF_PAD_NEXT = {
  gesture: 'Leve a guia para outra mesa, para a prancheta da mesa ou para a prancheta de outro painel.',
  command: 'Abra a nota na prancheta da mesa com --pad desk, ou na prancheta de outro painel com --slot <id>.',
} as const
