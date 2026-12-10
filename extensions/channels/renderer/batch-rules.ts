// Batch actions on the members' list (the selection mode): which actions a selection offers, how many members each one affects, the
// plan that undoes a batch, and the words (confirmation, notice, failure). Pure: no DOM, no daemon. The pane runs the plan with the
// per-member requests that already exist (deafen, undeafen, mute, unmute, remove, join): no new protocol.
import type { DialogSpec } from '../../../app/shared/dialog.ts'
import { refusalWords } from './texts.ts'

export type BatchAct = 'deafen' | 'undeafen' | 'mute' | 'unmute' | 'remove'

/** What a selected member tells the rules. "Você" is never a member row, so it cannot be in the selection. */
export interface BatchMember { id: string; name: string; owner: boolean; muted: boolean; deafened: boolean }

export interface BatchAction {
  act: BatchAct
  label: string
  /** The members the action affects (in the selection's order). */
  ids: string[]
  /** Shown beside the label only when the selection is mixed (the action's twin also has members): the count it affects. */
  count: number | null
  danger?: boolean
  /** The action is drawn but cannot run (the owner in the batch blocks only "Retirar"); `why` is the tip. */
  disabled?: boolean
  why?: string
}

export const BATCH_LABEL: Record<BatchAct, string> = {
  deafen: 'Ensurdecer', undeafen: 'Chamar de volta', mute: 'Calar', unmute: 'Devolver a voz', remove: 'Retirar',
}
export const OWNER_BLOCKS_REMOVE = 'O dono não pode ser retirado do canal'
export const ME_NOT_IN_BATCH = 'Você não entra no lote'

/** The act that undoes another (remove comes back by `join`, not by an act of this table). */
export const INVERSE: Record<Exclude<BatchAct, 'remove'>, Exclude<BatchAct, 'remove'>> = {
  deafen: 'undeafen', undeafen: 'deafen', mute: 'unmute', unmute: 'mute',
}

/** Whether the act changes this member (the ones it would leave as they are are not asked). */
export function affects(act: BatchAct, m: BatchMember): boolean {
  switch (act) {
    case 'deafen': return !m.deafened
    case 'undeafen': return m.deafened
    case 'mute': return !m.muted
    case 'unmute': return m.muted
    case 'remove': return true
  }
}

/**
 * The actions a selection offers, in the order of the bar. Each act appears when it affects somebody; a pair is split by count only when
 * both halves have members. `canDeafen` is false in a host that cannot deafen (the remote). Nobody selected: no action.
 */
export function batchActions(sel: readonly BatchMember[], canDeafen: boolean): BatchAction[] {
  if (sel.length === 0) return []
  const idsOf = (act: BatchAct): string[] => sel.filter(m => affects(act, m)).map(m => m.id)
  const pair = (a: Exclude<BatchAct, 'remove'>): BatchAction[] => {
    const b = INVERSE[a]
    const ia = idsOf(a), ib = idsOf(b)
    const mixed = ia.length > 0 && ib.length > 0
    return [a, b].flatMap((act): BatchAction[] => {
      const ids = act === a ? ia : ib
      return ids.length === 0 ? [] : [{ act, label: BATCH_LABEL[act], ids, count: mixed ? ids.length : null }]
    })
  }
  const owner = sel.some(m => m.owner)
  return [
    ...(canDeafen ? pair('deafen') : []),
    ...pair('mute'),
    { act: 'remove', label: BATCH_LABEL.remove, ids: sel.map(m => m.id), count: null, danger: true, ...(owner ? { disabled: true, why: OWNER_BLOCKS_REMOVE } : {}) },
  ]
}


/** What undoes a batch: the inverse act on the same members, or, for a removal, the members to call back with `join`. */
export type UndoPlan = { kind: 'act'; act: Exclude<BatchAct, 'remove'>; ids: string[] } | { kind: 'join'; ids: string[] }

export function undoPlan(act: BatchAct, doneIds: readonly string[]): UndoPlan {
  return act === 'remove' ? { kind: 'join', ids: [...doneIds] } : { kind: 'act', act: INVERSE[act], ids: [...doneIds] }
}

/** The count line of the bar. */
export const selectedLabel = (n: number): string => (n === 0 ? 'Nenhum selecionado' : `${n} selecionado${n > 1 ? 's' : ''}`)

/** The list's heading: "N membros". */
export const membersHeading = (n: number): string => `${n} ${n === 1 ? 'membro' : 'membros'}`

const DONE: Record<BatchAct, [string, string]> = {
  deafen: ['ensurdecido', 'ensurdecidos'], undeafen: ['chamado de volta', 'chamados de volta'],
  mute: ['calado', 'calados'], unmute: ['com a voz de volta', 'com a voz de volta'], remove: ['retirado do canal', 'retirados do canal'],
}

/** The notice after a batch: "2 membros calados." / "Ink chamado de volta." */
export function doneText(act: BatchAct, names: readonly string[]): string {
  const n = names.length
  return n === 1 ? `${names[0]} ${DONE[act][0]}.` : `${n} membros ${DONE[act][1]}.`
}

export interface BatchFailure { name: string; code: string; reason?: string }

/** What to do, by the kind of refusal: the notice says which member, why, and the next step. */
function nextStep(code: string): string {
  if (code === 'not-moderator') return 'Só a pessoa, no app, pode fazer isso.'
  if (code === 'not-found' || code === 'not-member') return 'Atualize a lista e tente de novo.'
  return 'Tente de novo ou use o menu do membro.'
}

/** The notice of a batch that failed in part (or entirely): each failure with who, why and what to do. */
export function failureText(act: BatchAct, failures: readonly BatchFailure[], okCount: number, what: 'fazer' | 'desfazer' = 'fazer'): string {
  const label = what === 'desfazer' ? `Desfazer ${BATCH_LABEL[act].toLowerCase()}` : BATCH_LABEL[act]
  const head = okCount > 0 ? `${label}: ${okCount} ok, ${failures.length} não.` : `${label} não foi feito.`
  const lines = failures.slice(0, 3).map(f => `${f.name}: ${refusalWords(f.code)}${f.reason ? ` (${f.reason})` : ''} ${nextStep(f.code)}`)
  const more = failures.length > 3 ? [`E mais ${failures.length - 3}.`] : []
  return [head, ...lines, ...more].join(' ')
}

/** The confirmation of "Retirar", naming who leaves. */
export function removeBatchDialog(names: readonly string[], channel: string): DialogSpec {
  const n = names.length
  return {
    situation: 'channels.remove-batch', tone: 'danger', icon: 'user-minus',
    title: n === 1 ? `Retirar ${names[0]} de #${channel}?` : `Retirar ${n} membros de #${channel}?`,
    message: `${n === 1 ? 'Ele deixa' : 'Eles deixam'} de ouvir o canal e ${n === 1 ? 'recebe' : 'recebem'} um aviso da sala. Dá para chamar de novo depois. Quem sai: ${names.join(', ')}.`,
    choices: [{ id: 'remove', icon: 'user-minus', label: n === 1 ? 'Retirar' : `Retirar ${n}`, consequence: `${names.join(', ')} deixa${n === 1 ? '' : 'm'} de ouvir #${channel} até ser chamado de novo.`, tone: 'destructive' }],
    cancelLabel: 'Cancelar',
  }
}

// ---------- the three click areas of a member's row ----------

/** The row has four areas: the engine icon (the checkbox), the identity (emblem and name, one target), the bar on the right, and the blank. */
export type RowZone = 'cli' | 'identity' | 'blank' | 'bar'
/** What a gesture does: open the agent, tick the row for the batch, or nothing (a bar button does its own act, without ticking). */
export type RowGesture = 'open' | 'toggle' | 'none'

/** The zone a click fell in, from where it landed (the icon and the identity are targets of their own; the bar never holds them). */
export function zoneOf(hit: { cli: boolean; identity: boolean; bar: boolean }): RowZone {
  return hit.cli ? 'cli' : hit.identity ? 'identity' : hit.bar ? 'bar' : 'blank'
}

/** The click: the icon ticks, the identity opens (never "Você"), the blank does nothing, the bar's buttons act alone. No modifier changes it. */
export function clickGesture(zone: RowZone, me: boolean): RowGesture {
  if (me) return 'none'
  return zone === 'cli' ? 'toggle' : zone === 'identity' ? 'open' : 'none'
}

/** The keyboard on the row itself: Space ticks, Enter opens ("Você" has neither). */
export function keyGesture(key: string, me: boolean): RowGesture {
  if (me) return 'none'
  if (key === ' ' || key === 'Spacebar') return 'toggle'
  if (key === 'Enter') return 'open'
  return 'none'
}

export const PICK_TIP = 'Marcar para o lote'
export const openTip = (name: string): string => `Abrir ${name}`
