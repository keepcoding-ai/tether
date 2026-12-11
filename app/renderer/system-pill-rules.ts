// The fixed pills after the Gaveta's, as pure rules (no DOM, unit-tested): the system desks, the panes extensions pin there
// (`contributes.panePills`), their order, which one is lit and what a click does. A desk's pill is a toggle, like the
// Gaveta's ⚡: lit, its click goes back to where the person was (return-place-rules.ts says where); a pane's pill always goes.
import { PANE_PILL_OPEN, type PanePillContribution } from '../../extensions/types.ts'
import { toDisposable, type IDisposable } from '../shared/vscode-lifecycle.ts'

/** A pill's target: a system desk (with its main pane, when it names one) or a pinned pane. */
export type PillTarget =
  | { kind: 'desk'; id: string; pane?: string }
  | { kind: 'pane'; id: string; pane: string; command: string; title: string; icon: string }

/** The pane pills declared now; a declaration lasts as long as its disposable. */
export class PanePillRegistry {
  private readonly entries: PanePillContribution[] = []
  private readonly onChange: () => void

  constructor(onChange: () => void) { this.onChange = onChange }

  /** Declares a pill; the disposable takes it back. Throws for an id of another extension or declared twice. */
  declare(extension: string, pill: PanePillContribution): IDisposable {
    if (!pill.id.startsWith(`${extension}.`)) throw new Error(`o id do ícone de guia ${pill.id} deve começar com "${extension}."`)
    if (this.entries.some(p => p.id === pill.id)) throw new Error(`ícone de guia declarado duas vezes: ${pill.id}`)
    this.entries.push(pill)
    this.onChange()
    return toDisposable(() => {
      const i = this.entries.indexOf(pill)
      if (i === -1) return
      this.entries.splice(i, 1)
      this.onChange()
    })
  }

  all(): readonly PanePillContribution[] { return this.entries }
}

/** The desks in order, each followed by the pane pills that name it; a pane pill whose desk is not there goes last. */
export function pillTargets(desks: readonly { id: string; pane?: string }[], pins: readonly PanePillContribution[]): PillTarget[] {
  const pin = (p: PanePillContribution): PillTarget => ({ kind: 'pane', id: p.id, pane: p.paneId, command: p.command, title: p.title, icon: p.icon })
  return [
    ...desks.flatMap((d): PillTarget[] => [{ kind: 'desk', ...d }, ...pins.filter(p => p.after === d.id).map(pin)]),
    ...pins.filter(p => !desks.some(d => d.id === p.after)).map(pin),
  ]
}

/**
 * The lit pill, at most one. A pill with a pane is lit by that pane alone: the one with the focus (a pad's too), else the
 * visible desk's active one. A desk with no main pane (the drawer, the Browser) is lit while it is the visible desk.
 */
export function litPill(targets: readonly PillTarget[], now: { desk: string; focused?: string | undefined; deskPane?: string | undefined }): string | undefined {
  for (const pane of [now.focused, now.deskPane]) {
    const hit = pane === undefined ? undefined : targets.find(t => t.pane === pane)
    if (hit) return hit.id
  }
  return targets.find(t => t.kind === 'desk' && t.pane === undefined && t.id === now.desk)?.id
}

/** Is the target in front, so its toggle leaves it? When its pill is lit. */
export function isInFront(target: PillTarget, targets: readonly PillTarget[], now: { desk: string; focused?: string | undefined; deskPane?: string | undefined }): boolean {
  return litPill(targets, now) === target.id
}

/**
 * What a click on a fixed pill does: the pill of a desk with no main pane (the Browser; the drawer's ⚡ too) toggles, goes or
 * comes back when lit, as such a desk is never a place to come back to; every other pill (the Regency, a pane's) always goes.
 */
export function pillClick(target: PillTarget): 'toggle' | 'go' {
  return target.kind === 'desk' && target.pane === undefined ? 'toggle' : 'go'
}

export interface PillActs {
  /** Brings the desk forward; already the visible one, it only takes the focus. */
  enterDesk(id: string): void
  hasPane(id: string): boolean
  revealPane(id: string): void
  /** `arg` tells the command to only open the pane (a command that toggles would come back here). */
  run(command: string, arg: typeof PANE_PILL_OPEN): void
}

/** A click on a pill. Entering a desk lets its owner make the main pane when it is missing, so the pane is looked up after. */
export function goToPill(target: PillTarget, acts: PillActs): void {
  if (target.kind === 'desk') acts.enterDesk(target.id)
  if (target.pane !== undefined && acts.hasPane(target.pane)) acts.revealPane(target.pane)
  else if (target.kind === 'pane') acts.run(target.command, PANE_PILL_OPEN)
}
