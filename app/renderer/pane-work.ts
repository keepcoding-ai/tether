// What a pane's content would lose if it went away (closed, or rebuilt somewhere else by a move), and how it is saved or
// carried. The type declares (`PaneType.work`) and the live instance answers (`PaneWork`): never a lookup by pane id, since
// a quick view copy, a screen with no tab and an embedded content have drafts of their own. Pure, for the unit tests; who
// closes and moves is pane-leave.ts.
//
// What is typed never goes into an id, a label, a log or an error. For the same reason no error of a content is reported
// from here or from pane-leave.ts: its message could quote the text.

import { tellSlow, type WaitClock } from '../../src/daemon/slow-wait.ts'

/**
 * One thing that would be lost. `id` is stable while the pending content stays the same and changes with it (a field plus a
 * local revision): it is how something new is noticed right before a removal. `label` is short, in Portuguese, without
 * what was typed ("mensagem não enviada"). `movable: false`: it cannot be given back, so moving asks first (an operation
 * in progress, an answer to a page's `prompt()`, an environment variable's value). `mustSave`: it saves by itself (through
 * `settle`), so the person is never asked to discard it: until it is saved the pane neither closes nor moves, whatever
 * `movable` says. `saves`: the content's `savePending` writes it when the person chooses to save in the question (a text given
 * back, a dialog with something in it); without a `savePending`, it is dropped.
 */
export interface PendingItem {
  id: string
  label: string
  movable: boolean
  mustSave?: true
  saves?: true
}

/** What is pending, or that there is no way to know (which always asks). */
export type Pending = readonly PendingItem[] | 'unknown'

/** A content that can lose something implements this (it is found at `PaneShell.content`). */
export interface PaneWork {
  /** Only what differs from its original value, and the operations in progress. Synchronous and cheap: it is read often. */
  pending(): Pending
  /** Only for what saves by itself (a note). False: it could not be saved, the pane stays open. */
  settle?(): Promise<boolean>
  /**
   * Only at the person's choice ("Salvar e fechar", "Salvar e mover"): writes every item it marked `saves`, as the content's
   * own save would (the same checks, the same answer). True once all of them are written; false (or an error) keeps the pane
   * where it is. It bounds its own wait under the core's `SETTLE_MS`. What is not saved here is never `saves`: a message
   * not sent, an answer not given travels or is discarded.
   */
  savePending?(): Promise<boolean>
  /** Synchronous and in memory only (it may hold a File, a Blob, the base). Comes with `restore`, or nothing is movable. */
  capture?(): unknown
  /**
   * Takes a draft back; false = it did not. A content that loads later keeps the draft and applies it when it is ready.
   * After a false (or an error) the same draft may come again: what was already put back must not be put back twice.
   */
  restore?(draft: unknown): boolean
  /** Suspends saving on blur, right before the removal; the function undoes it, if the pane ends up staying. */
  leaving?(): () => void
}

/** How a type answers: its instances implement `PaneWork`, or there is nothing to lose (with the reason in writing). */
export type PaneWorkDeclaration = 'content' | { none: string }

/** What the question says of a pane that cannot tell. */
export const UNKNOWN_LABEL = 'não dá para saber se há algo não salvo'

/** The `PaneWork` of a live instance; undefined when its type has none, or says it has and the instance does not. */
export function workOf(declared: PaneWorkDeclaration | undefined, content: unknown): PaneWork | undefined {
  if (declared !== 'content' || typeof content !== 'object' || content === null) return undefined
  try { return typeof (content as Partial<PaneWork>).pending === 'function' ? content as PaneWork : undefined } catch { return undefined }
}

/** What is pending in a live instance. Whatever is not a clear answer is 'unknown', never "nothing". */
export function readPending(declared: PaneWorkDeclaration | undefined, content: unknown): Pending {
  // An outside extension is plain JavaScript: the declaration may be anything.
  if (typeof declared === 'object' && declared !== null && typeof declared.none === 'string' && declared.none.trim() !== '') return []
  return pendingOf(workOf(declared, content))
}

/**
 * The answer of one `PaneWork`, as a copy (the content may reuse its array): an error or a malformed answer is 'unknown',
 * and nothing is movable without both `capture` and `restore`.
 */
export function pendingOf(work: PaneWork | undefined): Pending {
  if (!work) return 'unknown'
  try {
    const answer: unknown = work.pending()
    if (!Array.isArray(answer)) return 'unknown'
    const carries = canCarry(work)
    const saves = typeof work.savePending === 'function'
    const out: PendingItem[] = []
    for (const item of answer as Array<Partial<PendingItem> | null | undefined>) {
      const { id, label, movable, mustSave } = item ?? {}
      if (typeof id !== 'string' || id === '' || typeof label !== 'string') return 'unknown'
      out.push({ id, label, movable: movable === true && carries, ...(mustSave === true ? { mustSave } : {}), ...(item?.saves === true && saves ? { saves: true as const } : {}) })
    }
    return out
  } catch { return 'unknown' }
}

function canCarry(work: PaneWork): boolean {
  return typeof work.capture === 'function' && typeof work.restore === 'function'
}

/**
 * The draft to carry, for what `pending` said; undefined when there is nothing to carry (no item can be given back). Throws
 * when there is something and it cannot be taken: the removal must not happen then.
 */
export function captureWork(work: PaneWork | undefined, pending: Pending): { readonly value: unknown } | undefined {
  const movable = pending !== 'unknown' && pending.some(i => i.movable)
  if (!work || (pending !== 'unknown' && !movable)) return undefined
  if (!canCarry(work)) {
    if (movable) throw new Error('pane work: nothing to capture with')
    return undefined
  }
  const value = work.capture!()
  if (value === undefined) {
    if (movable) throw new Error('pane work: capture gave nothing')
    return undefined
  }
  if (typeof (value as { then?: unknown } | null)?.then === 'function') {
    void Promise.resolve(value).catch(() => {}) // not ours to wait for; its error must not surface either
    throw new Error('pane work: capture must be synchronous')
  }
  return { value }
}

/** Saves at the person's choice; only a plain `true` counts as saved. */
export async function saveWork(work: PaneWork | undefined): Promise<boolean> {
  if (typeof work?.savePending !== 'function') return false
  try { return await work.savePending() === true } catch { return false }
}

/** Gives a draft back; only a plain `true` counts as given back. */
export function restoreWork(work: PaneWork | undefined, draft: unknown): boolean {
  try { return work?.restore?.(draft) === true } catch { return false }
}

/** Runs `leaving`; throws when it fails or gives no way to undo it. */
export function suspendWork(work: PaneWork | undefined): () => void {
  if (typeof work?.leaving !== 'function') return () => {}
  const undo: unknown = work.leaving()
  if (typeof undo !== 'function') throw new Error('pane work: leaving gave no undo')
  return undo as () => void
}

/**
 * Whether an owner (an extension acting for an agent, through the door) may close or move a pane now, with no question:
 * what saves by itself is saved first, then nothing may be pending. The type's declaration is the only source: a type with
 * nothing to lose is safe, and so is one whose instance does not answer yet (no declaration, or `'content'` not implemented
 * by this instance), as before the contract. A doubt (`'unknown'`, a `settle` that fails or throws) is not safe.
 */
export async function settleForOwner(declared: PaneWorkDeclaration | undefined, content: unknown): Promise<boolean> {
  if (declared !== 'content') return true
  const work = workOf(declared, content)
  if (!work) return true
  if (typeof work.settle === 'function') {
    try { if (await work.settle() !== true) return false } catch { return false }
  }
  const pending = pendingOf(work)
  return pending !== 'unknown' && pending.length === 0
}

const pageClock: WaitClock = {
  now: () => performance.now(),
  after: (ms, fn) => { const t = setTimeout(fn, ms); return () => { clearTimeout(t) } },
}

/**
 * `settleForOwner`, waited for whatever it takes: a slow one is only told (`say` gets the end of a sentence, see `tellSlow`).
 * What the caller knew before the wait may be other after it.
 */
export async function settleTold(declared: PaneWorkDeclaration | undefined, content: unknown, say: (text: string) => void, clock: WaitClock = pageClock): Promise<boolean> {
  const heard = tellSlow(say, clock)
  try { return await settleForOwner(declared, content) } finally { heard() }
}

/**
 * Whether the live instance holds something closing it would lose: a type with nothing to lose, or whose instance does not
 * answer yet, holds nothing (as `settleForOwner`); a doubt holds something.
 */
export function holdsWork(declared: PaneWorkDeclaration | undefined, content: unknown): boolean {
  if (declared !== 'content') return false
  const work = workOf(declared, content)
  if (!work) return false
  const pending = pendingOf(work)
  return pending === 'unknown' || pending.length > 0
}

/**
 * A move with no question (an extension's `moveToDesk`): `move` runs only when nothing would be lost, that is, nothing is
 * pending, or everything pending travels (movable, none `mustSave`), its draft taken before and given back to the rebuilt
 * instance after. False: it did not move, and the pane is as it was. `content` is read again after the move (the instance
 * is rebuilt).
 */
export function moveKeepingWork(declared: PaneWorkDeclaration | undefined, content: () => unknown, move: () => boolean): boolean {
  let draft: { readonly value: unknown } | undefined
  const work = declared === 'content' ? workOf(declared, content()) : undefined
  if (work) {
    const pending = pendingOf(work)
    if (pending === 'unknown' || pending.some(i => i.mustSave === true || !i.movable)) return false
    if (pending.length > 0) {
      try { draft = captureWork(work, pending) } catch { return false }
      if (!draft) return false
    }
  }
  if (!move()) return false
  if (draft && !restoreWork(workOf(declared, content()), draft.value)) console.warn('tether: o rascunho da guia movida não voltou')
  return true
}

/** One content of a sum. `key` is unique in it and the same in the rebuilt instance: that is how each part finds its draft. */
export interface WorkPart {
  key: string
  work: PaneWork
}

/** A sum's draft. A part leaves it once it is given back, so trying again never gives the same part back twice. */
class SumDraft {
  readonly parts = new Map<string, unknown>()
}

/**
 * A content that embeds others (an effort or the Regency with a channel) as one `PaneWork`: its own part and each embedded
 * one. `parts` is read on every call, since a part may come and go. A part that cannot tell becomes an item of its own,
 * instead of making the whole sum 'unknown': what is new in the other parts is still noticed.
 */
export function sumWork(parts: () => readonly WorkPart[]): PaneWork {
  /** Two parts with one key could not be told apart: an error (which reads as 'unknown', and stops a move). */
  const distinct = (): readonly WorkPart[] => {
    const all = parts()
    if (new Set(all.map(p => p.key)).size !== all.length) throw new Error('pane work: repeated part key')
    return all
  }
  return {
    pending: () => distinct().flatMap(({ key, work }): PendingItem[] => {
      const pending = pendingOf(work)
      if (pending === 'unknown') return [{ id: JSON.stringify([key]), label: UNKNOWN_LABEL, movable: false }]
      return pending.map(i => ({ ...i, id: JSON.stringify([key, i.id]) }))
    }),
    settle: async () => {
      const answers = await Promise.all(parts().map(async ({ work }) => {
        try { return typeof work.settle !== 'function' || await work.settle() === true } catch { return false }
      }))
      return answers.every(Boolean)
    },
    // Only the parts with something to save: one that has nothing is not asked (and has no say).
    savePending: async () => {
      const owed = distinct().filter(({ work }) => { const p = pendingOf(work); return p !== 'unknown' && p.some(i => i.saves) })
      const answers = await Promise.all(owed.map(({ work }) => saveWork(work)))
      return answers.every(Boolean)
    },
    capture: () => {
      const draft = new SumDraft()
      for (const { key, work } of distinct()) {
        const captured = captureWork(work, pendingOf(work))
        if (captured) draft.parts.set(key, captured.value)
      }
      return draft.parts.size > 0 ? draft : undefined
    },
    restore: draft => {
      if (!(draft instanceof SumDraft)) return false
      const all = distinct()
      for (const [key, value] of [...draft.parts]) {
        if (restoreWork(all.find(p => p.key === key)?.work, value)) draft.parts.delete(key)
      }
      return draft.parts.size === 0
    },
    leaving: () => {
      const undos: Array<() => void> = []
      const undoAll = (): void => {
        let failed = false
        for (const undo of undos.splice(0).reverse()) { try { undo() } catch { failed = true } }
        if (failed) throw new Error('pane work: a part could not be resumed')
      }
      try {
        for (const { work } of parts()) undos.push(suspendWork(work))
      } catch (err) {
        try { undoAll() } catch { /* the failure that stops the removal is the one below */ }
        throw err
      }
      return undoAll
    },
  }
}
