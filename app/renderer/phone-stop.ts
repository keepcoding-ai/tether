// "Parar agentes" on the phone: the funnel over the agents at work, "Parar todos" over it, and how far a stop got as a second
// view of the same drawer. What is asked, told and counted is phone-stop-rules.ts; the look is phone-funnel.css. The interrupts on
// their way and what is known of the batch's stops outlive the drawer; nothing else does: closed, it has no listener and no timer.
import type { PauseBatch } from '../../src/daemon/pause.ts'
import type { DialogAnswer, DialogSpec } from '../shared/dialog.ts'
import { icon } from './icons.ts'
import { isNarrow } from './narrow.ts'
import { phoneDrawer } from './phone-drawer.ts'
import { button, el, type FunnelHost, liveView, openStopFunnel, redraw } from './phone-funnel.ts'
import {
  type Ask, busyAgents, endAgent, hastenLabel, hastenStop, interruptAgent, LATE_STEP, memoryFor, NOBODY_BUSY, noteInterrupt, ORDERED_NOTE, rememberStops, type Said, SOFTENED, startStop, stopAllDialog,
  stopAllLabel, stopFacets, stopItems, type StopMemory, stopProgress, type StopProgress,
} from './phone-stop-rules.ts'
import { hasBatch } from './pause-rules.ts'

/** What the drawer says while it is open (phoneDrawer.key). */
export const STOP_KEY = 'stop'

export interface StopHost {
  /** Its `watch` tells the pause's changes too. */
  funnel: FunnelHost
  request: Ask
  ask(spec: DialogSpec): Promise<DialogAnswer>
  toast(spec: { text: string; action?: { label: string; run(): void } }): void
  /** The pause as the house told it last; another object each time it tells. */
  pause(): PauseBatch | null
  nameOf(id: string): string
  /** When its turn began, epoch ms. */
  busySince(id: string): number | undefined
}

/** The agents with an interrupt on its way: a second tap asks nothing. */
const going = new Set<string>()
/** "Parar todos": from the tap to the house's answer. `sending`: the request is on its way. */
let asking = false
let sending = false
let resuming = false
/** "Parar já os N que faltam" is on its way. */
let hastening = false
/** The pause as it was when the request went: until another is told, how far it got is not known. */
let waiting: { before: PauseBatch | null } | undefined
/** The batch that was asked to stop now and took the house's deadline: its id, once it is told. */
let softened: { id?: string } | undefined
/** Who is known to have stopped, of the batch that is on. */
let memory: StopMemory | undefined
let progressOpen = false

/** The last thing said, for the foot of the open views: the corner card is hidden while a drawer is open. */
interface Line extends Said { endId?: string; name?: string }
let said: Line | undefined
const feet = new Set<() => void>()
const changes = new Set<() => void>()
const changed = (): void => { for (const fn of [...changes]) fn() }
const setSaid = (line: Line | undefined): void => { said = line; for (const fn of [...feet]) fn() }

function say(host: StopHost, line: Line): void {
  if (phoneDrawer.key === STOP_KEY) { setSaid(line); return }
  const { endId, name } = line
  host.toast({ text: line.text, ...(line.end && endId !== undefined ? { action: { label: 'Encerrar', run: () => { void end(host, endId, name ?? '') } } } : {}) })
}

async function end(host: StopHost, id: string, name: string): Promise<void> { say(host, await endAgent(host.request, id, name)) }

/** Interrupts one agent, with no question; what came of it is said in the open drawer, or in the corner. */
export async function stopAgent(host: StopHost, id: string, name: string): Promise<void> {
  if (going.has(id)) return
  going.add(id)
  changed()
  const since = host.busySince(id)
  const { seen, ...line } = await interruptAgent(host.request, id, name)
  progressNow(host, 0) // what the house told until now is older than this answer
  going.delete(id)
  if (memory && seen !== undefined) noteInterrupt(memory, id, seen, since)
  changed()
  say(host, { ...line, endId: id, name })
}

/** The foot's line: under the list, so that no row moves when something is said. */
function foot(host: StopHost): { element: HTMLElement; dispose(): void } {
  const element = el('div', 'fun-said')
  element.setAttribute('role', 'status')
  const paint = (): void => {
    const line = said
    element.hidden = line === undefined
    element.replaceChildren(...(line ? [el('span', '', line.text)] : []))
    if (line?.end && line.endId !== undefined) {
      const { endId, name = '' } = line
      const b = button('fun-act', 'end', () => { setSaid(undefined); void end(host, endId, name) }, 'Encerrar')
      b.setAttribute('aria-label', `Encerrar ${name}`)
      element.append(b)
    }
  }
  feet.add(paint)
  paint()
  return { element, dispose: () => { feet.delete(paint) } }
}

const watchOf = (host: StopHost): FunnelHost['watch'] => fn => {
  changes.add(fn)
  const house = host.funnel.watch(fn)
  return { dispose: () => { changes.delete(fn); house.dispose() } }
}

function progressNow(host: StopHost, limit: number): StopProgress {
  const batch = host.pause()
  if (waiting && waiting.before !== batch) waiting = undefined
  if (softened && !waiting && batch) softened.id ??= batch.id
  const now = Date.now()
  const busy = new Map(busyAgents(host.funnel.agents()).map(a => { const since = host.busySince(a.id); return [a.id, { name: a.name, ...(since !== undefined ? { since } : {}) }] as const }))
  memory = memoryFor(memory, batch)
  if (memory && batch) rememberStops(memory, { batch, busy, going, now })
  return stopProgress({
    batch, waiting: waiting !== undefined, softened: softened !== undefined && softened.id === batch?.id,
    busy, confirmed: memory?.confirmed ?? new Set(), nameOf: id => host.nameOf(id), going, now, limit,
  })
}

async function stopAll(host: StopHost): Promise<void> {
  const n = busyAgents(host.funnel.agents()).length
  if (asking || n === 0) return
  asking = true
  try {
    const { choice } = await host.ask(stopAllDialog(n))
    if (choice !== 'now' && choice !== 'gently') return
    sending = true
    changed()
    const before = host.pause()
    const r = await startStop(host.request, choice === 'now')
    if (r.state === 'failed') { say(host, { text: r.text }); return }
    if (r.state === 'sent') {
      waiting = { before }
      softened = r.softened ? {} : undefined
    }
    if (phoneDrawer.key === STOP_KEY) openProgress(host)
    else host.toast({ text: r.state === 'sent' ? (r.softened ? SOFTENED : 'Pedido de parar enviado.') : 'Já há uma parada em andamento.', ...(isNarrow() ? { action: { label: 'Ver andamento', run: () => { openStopAgents(host); openProgress(host) } } } : {}) })
  } finally {
    asking = false
    sending = false
    changed()
  }
}

async function resumeAll(host: StopHost): Promise<void> {
  if (resuming) return
  resuming = true
  changed()
  let text: string | undefined
  try {
    const r = await host.request({ t: 'pause-resume' })
    if (r.t === 'error') text = r.message
  } catch { text = 'O computador não respondeu. Não sei se o pedido de retomar chegou.' }
  resuming = false
  changed()
  if (text !== undefined) say(host, { text })
}

/** Hurries the pause that is on; asked with no question, the person already said to stop them all. */
async function hasten(host: StopHost, n: number): Promise<void> {
  if (hastening) return
  hastening = true
  changed()
  const r = await hastenStop(host.request, n)
  hastening = false
  if (r.ok) softened = undefined // the house's own deadline no longer holds
  changed()
  say(host, { text: r.text })
}

/** How far the stop got, over the list. */
function openProgress(host: StopHost): void {
  if (!isNarrow() || progressOpen) return
  progressOpen = true
  const body = el('div', 'fun')
  const line = foot(host)
  let limit = LATE_STEP
  let drawn = ''
  const heading = (text: string): HTMLElement => el('p', 'fun-head', text)
  const names = (title: string, count: number, shown: string[], note?: string): HTMLElement[] => count === 0 ? [] : [
    heading(`${title} · ${count}`), ...(note !== undefined ? [heading(note)] : []), ...shown.map(name => el('p', 'fun-gone', name)),
    ...(count > shown.length ? [heading(`E mais ${count - shown.length}.`)] : []),
  ]
  const draw = (): void => {
    const p = progressNow(host, limit)
    const now = JSON.stringify([p, resuming, hastening])
    if (now === drawn) return
    drawn = now
    const title = el('p', 'fun-far', p.title)
    title.setAttribute('role', 'status')
    const resume = button('fun-resume', 'resume', () => { void resumeAll(host) }, resuming ? 'Enviando o pedido…' : 'Retomar todos')
    resume.disabled = resuming
    const all = button('fun-stop', 'late-all', () => { void hasten(host, p.lateCount) }, icon('stop-circle'), hastening ? 'Enviando o pedido…' : hastenLabel(p.lateCount))
    all.disabled = hastening
    redraw(body, [
      title,
      ...(p.note !== undefined ? [heading(p.note)] : []),
      ...(p.hasten ? [all] : []),
      ...(p.resume ? [resume] : []),
      ...(p.lateCount > 0 ? [heading(`Ainda não pararam · ${p.lateCount}`)] : []),
      ...p.late.map(x => {
        const b = button('fun-act', `late:${x.id}`, () => { void stopAgent(host, x.id, x.name) }, 'Parar já')
        b.setAttribute('aria-label', `Parar já ${x.name}`)
        // Not `disabled`: it would lose the keyboard's focus while the interrupt goes.
        if (going.has(x.id)) b.setAttribute('aria-disabled', 'true')
        return el('div', 'fun-row', el('span', 'fun-text', el('span', 'fun-name', x.name), el('span', 'fun-sub', x.why)), b)
      }),
      ...(p.more > 0 ? [button('fun-link', 'more', () => { limit += LATE_STEP; draw() }, `Mostrar mais ${Math.min(LATE_STEP, p.more)}`)] : []),
      ...names('Receberam a ordem de parar', p.orderedCount, p.ordered, ORDERED_NOTE),
      ...names('Confirmaram que pararam', p.confirmedCount, p.confirmed),
    ])
  }
  const live = liveView(body, watchOf(host), draw)
  draw()
  phoneDrawer.push({ title: 'Andamento', body, foot: line.element, tall: true, onClose: () => { progressOpen = false; live.dispose(); line.dispose() } })
}

/** "Parar agentes": a tap interrupts that agent and the list stays. */
export function openStopAgents(host: StopHost): void {
  if (!isNarrow()) return
  setSaid(undefined)
  const { funnel } = host
  const order = new Map<string, number>()
  const line = foot(host)
  openStopFunnel({ ...funnel, watch: watchOf(host) }, {
    key: STOP_KEY, foot: line.element,
    read: () => {
      const labels = funnel.labels()
      return { items: stopItems(funnel.agents(), labels, funnel.visited(), Date.now(), order, going), facets: stopFacets(labels) }
    },
    tap: x => { void stopAgent(host, x.ref, x.name) },
    head: items => {
      const n = items.length
      const far = hasBatch(host.pause()) || waiting ? progressNow(host, 0).title : undefined
      return {
        state: JSON.stringify([n, far, sending]),
        rows: () => {
          const all = button('fun-stop', 'all', () => { void stopAll(host) }, icon('stop-circle'), sending ? 'Enviando o pedido…' : stopAllLabel(n))
          all.disabled = sending
          return [
            n > 0 ? all : el('p', 'fun-none', NOBODY_BUSY),
            ...(far !== undefined ? [button('fun-row', 'progress', () => { openProgress(host) }, el('span', 'fun-lead', icon('pause-circle')), el('span', 'fun-text', el('span', 'fun-name', 'Ver andamento'), el('span', 'fun-sub', far)), icon('caret-right'))] : []),
          ]
        },
      }
    },
    closed: () => { line.dispose(); said = undefined },
  })
}
