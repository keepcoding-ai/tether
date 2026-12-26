// The window's half of "step 17 of 21": keeps in memory what the clock of the steps says (daemon/work-clock.ts) and hands it
// to the terminal tabs (TetherUi.panes.registerWorkSource). No timer: what fails waits for the next connection.
import type { Disposable, PaneWorkProgress, TetherUi } from '../../../app/renderer/ext-api.ts'
import { WORK_SIGNS_REQUEST, WORK_STEPS_EVENT, WORK_WATCH_REQUEST } from '../work-steps-names.ts'

/** Commands kept per slot: the state's work list never reaches here, so what left it is only dropped by this ceiling. */
export const COMMANDS_MAX = 100

/** The count and the look each bring their own sign; the newer one is shown. */
interface Known { done?: number; total?: number; countAt?: string; lookAt?: string }
type Commands = Map<string, Known>
type Slots = Map<string, Commands>

const fields = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? v as Record<string, unknown> : {})
const instant = (v: unknown): string | undefined => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : undefined)
const newest = (a: string | undefined, b: string | undefined): string | undefined => (a && (!b || Date.parse(a) >= Date.parse(b)) ? a : b)

function shown(id: string, k: Known): PaneWorkProgress {
  const signAt = newest(k.countAt, k.lookAt)
  return { id, ...(k.total === undefined ? {} : { done: k.done!, total: k.total }), ...(signAt ? { signAt } : {}) }
}

/** The counts of a `WorkSteps`; undefined when it is not one. A wrong item is left out. */
function counts(answer: unknown): { slot: string; id: string; known: Known }[] | undefined {
  const { items } = fields(answer)
  if (!Array.isArray(items)) return undefined
  return items.flatMap((item: unknown) => {
    const { slotId, id, done, total, signAt } = fields(item)
    if (typeof slotId !== 'string' || typeof id !== 'string') return []
    if (!Number.isSafeInteger(done) || !Number.isSafeInteger(total) || (done as number) < 0 || (total as number) < 1) return []
    const at = instant(signAt)
    return [{ slot: slotId, id, known: { done: done as number, total: total as number, ...(at ? { countAt: at } : {}) } }]
  })
}

/** A command that changed goes to the end: the front is who has not for the longest. */
function store(commands: Commands, id: string, next: Known): void {
  const old = commands.get(id)
  if (old && JSON.stringify(shown(id, old)) !== JSON.stringify(shown(id, next))) commands.delete(id)
  commands.set(id, next)
  if (commands.size > COMMANDS_MAX) commands.delete(commands.keys().next().value!)
}

/** Writes news over what is known of a command; of two looks the newer one stays. */
function put(slots: Slots, slot: string, id: string, news: Known): void {
  let commands = slots.get(slot)
  if (!commands) slots.set(slot, commands = new Map())
  const old = commands.get(id)
  const lookAt = newest(old?.lookAt, news.lookAt)
  store(commands, id, { ...old, ...news, ...(lookAt ? { lookAt } : {}) })
}

export function workSteps(ui: TetherUi): Disposable[] {
  const slots: Slots = new Map()
  const listeners = new Set<(slotId: string) => void>()
  /** The slots with a look in flight, each with the mark of the request whose answer counts. */
  const looking = new Map<string, object>()
  /** While a `work-watch` is unanswered: what was heard meanwhile (newer than its answer) and the slots that went. */
  let pending: { heard: Slots; gone: Set<string> } | undefined
  let connected = false
  let askAgain = false
  let disposed = false

  const read = (slot: string): PaneWorkProgress[] => [...slots.get(slot) ?? []].map(([id, k]) => shown(id, k))
  const picture = (slot: string): string => JSON.stringify(read(slot).map(p => JSON.stringify(p)).sort())

  /** Runs a change and tells, once each, the slots among `touched` whose answer is no longer the same. */
  const change = (touched: Iterable<string>, run: () => void): void => {
    const before = [...new Set(touched)].map(slot => [slot, picture(slot)] as const)
    run()
    for (const [slot, was] of before) {
      if (picture(slot) !== was) for (const l of [...listeners]) l(slot)
    }
  }

  const hear = (items: readonly { slot: string; id: string; known: Known }[]): void => {
    change(items.map(i => i.slot), () => {
      for (const { slot, id, known } of items) {
        put(slots, slot, id, known)
        if (!pending) continue
        pending.gone.delete(slot)
        put(pending.heard, slot, id, known)
      }
    })
  }

  /** The answer is all that is known, under what was heard while it was coming. */
  const replace = (items: readonly { slot: string; id: string; known: Known }[], { heard, gone }: NonNullable<typeof pending>): void => {
    const next: Slots = new Map()
    for (const { slot, id, known } of items) if (!gone.has(slot)) put(next, slot, id, known)
    for (const [slot, commands] of heard) for (const [id, known] of commands) put(next, slot, id, known)
    change([...slots.keys(), ...next.keys()], () => {
      for (const slot of slots.keys()) if (!next.has(slot)) slots.delete(slot)
      for (const [slot, news] of next) {
        const commands = slots.get(slot)
        if (!commands) { slots.set(slot, news); continue }
        for (const id of commands.keys()) if (!news.has(id)) commands.delete(id)
        for (const [id, known] of news) store(commands, id, known)
      }
    })
  }

  const watch = (): void => {
    const mine = pending = { heard: new Map(), gone: new Set<string>() }
    askAgain = false
    looking.clear()
    const failed = (): void => {
      if (disposed || pending !== mine) return
      pending = undefined
      if (askAgain) watch()
    }
    ui.daemon.request(WORK_WATCH_REQUEST).then(answer => {
      if (disposed || pending !== mine) return
      const items = counts(answer)
      if (!items) return failed()
      pending = undefined
      replace(items, mine)
    }).catch(failed)
  }

  const look = (slot: string): void => {
    if (disposed || looking.has(slot)) return
    const mine = {}
    looking.set(slot, mine)
    ui.daemon.request(WORK_SIGNS_REQUEST, { slot }).then(answer => {
      if (looking.get(slot) !== mine) return
      looking.delete(slot)
      const { items } = fields(answer)
      if (!Array.isArray(items)) return
      hear(items.flatMap((item: unknown) => {
        const { id, signAt } = fields(item)
        const at = instant(signAt)
        return typeof id === 'string' && at ? [{ slot, id, known: { lookAt: at } }] : []
      }))
    }).catch(() => { if (looking.get(slot) === mine) looking.delete(slot) })
  }

  const forget = (slot: string): void => {
    looking.delete(slot)
    pending?.heard.delete(slot)
    pending?.gone.add(slot)
    change([slot], () => { slots.delete(slot) })
  }

  const subs: Disposable[] = [
    ui.daemon.onEvent(WORK_STEPS_EVENT, payload => hear(counts(payload) ?? [])),
    ...(ui.daemon.onConnected ? [ui.daemon.onConnected(() => {
      // At start the first one may find the first request still on its way: it is asked again only if that one fails.
      if (!connected && pending) askAgain = true
      else watch()
      connected = true
    })] : []),
    ui.agents.onDidChange(pane => { if (!pane.alive) forget(pane.slotId) }),
    ui.panes.registerWorkSource({
      read,
      look,
      onDidChange: listener => {
        listeners.add(listener)
        return { dispose: () => { listeners.delete(listener) } }
      },
    }),
  ]
  watch()

  return [{
    dispose: () => {
      disposed = true
      listeners.clear()
      looking.clear()
      slots.clear()
      pending = undefined
      for (const s of subs) s.dispose()
    },
  }]
}
