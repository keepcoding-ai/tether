// The tether's one way to tell the person about a passing event ("1 guia fechada · Desfazer"): a notice of the tether
// itself (its own seal, no agent) in the corner carousel of ask-card.ts, with the text, at most one action and the ×. It
// goes away on its own (8 s unless `ms` says otherwise), its time running only while it is the card in view and held while
// the pointer or the focus is on it. Several at once wait their turn in the carousel. Extensions reach it through
// `TetherUi.ui.toast` (ext-api.ts). It costs nothing at rest: the carousel makes no element and no timer until a notice shows.
import { askCarousel } from './ask-card.ts'
import { noticeOfToast, TOAST_ACTION_ID } from '../shared/ask-rules.ts'

export interface ToastSpec {
  text: string
  action?: { label: string; run(): void }
  /** How long it stays in view (ms). */
  ms?: number
  /** The answer to what the person just did: it comes into view at once, and the card it covers comes back after it. */
  front?: true
}

export interface ToastHandle {
  /** Takes this notice away; a no-op if it already went. */
  dismiss(): void
}

let seq = 0
/** The actions of the toasts still open, by item id; the carousel's outcomes run them. */
const runs = new Map<string, () => void>()
const ids = new Set<string>()
let listening = false

const listen = (): void => {
  if (listening) return
  listening = true
  askCarousel().onOutcome(answer => {
    if (!ids.delete(answer.id)) return
    const run = runs.get(answer.id)
    runs.delete(answer.id)
    if (answer.outcome === 'answered' && answer.actionId === TOAST_ACTION_ID) run?.()
  })
}

export function showToast(spec: ToastSpec): ToastHandle {
  listen()
  const id = `toast-${++seq}`
  ids.add(id)
  if (spec.action) runs.set(id, spec.action.run)
  const handle = askCarousel().add(noticeOfToast(id, spec), spec.front ? { front: true } : {})
  return { dismiss: () => { ids.delete(id); runs.delete(id); handle.dismiss() } }
}

/** What the e2e reads: the notice in view and its action's label. */
export function toastSnapshot(): { text: string; action?: string } | undefined {
  const item = askCarousel().snapshot().visible
  if (!item || item.kind !== 'notice') return undefined
  const action = item.actions?.[0]?.label
  return { text: item.title, ...(action ? { action } : {}) }
}
