// Between an operation and what it gives back (a refused text, what was written meanwhile) there must be no microtask in which
// `pending()` is empty: the core reads it right before it removes the pane. `LeaveRig` (blur-rig.ts) is the real `PaneLeave`.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { readPending } from '../../../app/renderer/pane-work.ts'
import { LeaveRig } from './blur-rig.ts'
import { settle } from './effort-dom.ts'

/** Far more microtasks than any answer takes to reach what waits for it. */
const BEFORE = 20
const AFTER = 80
/** How far from the answer the core comes, in microtasks. */
const LATEST = 25

const isEmpty = (pane: object): boolean => {
  const pending = readPending('content', pane)
  return pending !== 'unknown' && pending.length === 0
}

/**
 * Reads what is pending at each microtask: from when the operation is on its way (it was just started) until long after
 * `answer` ends it. Nothing runs between two reads but one turn of the microtasks, so no gap passes unseen.
 */
export async function noGap(pane: object, answer: () => void, what = ''): Promise<void> {
  const empty: string[] = []
  const read = async (from: string, times: number): Promise<void> => {
    for (let i = 0; i < times; i++) {
      if (isEmpty(pane)) empty.push(`${from}+${i}`)
      await undefined
    }
  }
  await read('start', BEFORE)
  answer()
  await read('answer', AFTER)
  await settle()
  if (isEmpty(pane)) empty.push('at the end')
  assert.deepEqual(empty, [], `nothing pending ${what} at microtasks: ${empty.join(', ')}`)
}

/** A pane with an operation on its way that will give something back. */
export interface Sending<P extends object> { pane: P; answer(): void }

/**
 * The real `PaneLeave` at every moment around the answer: it begins to close (`close`), or the person has already accepted to
 * lose the operation and its last check comes then (`confirm`). Never may the pane go with nothing pending: what came back
 * was not in any question.
 */
export async function neverLost<P extends object>(start: () => Promise<Sending<P>>, gone: (pane: P) => void): Promise<void> {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const lost: string[] = []
    for (const when of ['close', 'confirm'] as const) {
      // Before the answer too: the last check comes some microtasks after the closing began. (A confirmed one acts at once.)
      for (let late = when === 'close' ? -LATEST : 0; late < LATEST; late++) {
        const { pane, answer } = await start()
        const rig = new LeaveRig(pane, p => {
          if (isEmpty(p)) lost.push(`${when}${late < 0 ? '' : '+'}${late}`)
          gone(p)
        })
        if (when === 'confirm') await rig.close()
        const act = (): Promise<void> => (when === 'confirm' ? rig.answer(true) : rig.close())
        let acting: Promise<void> | undefined
        if (late < 0) acting = act()
        else answer()
        for (let i = 0; i < Math.abs(late); i++) await undefined
        if (late < 0) answer()
        await (acting ?? act())
        await settle()
        if (rig.pane) {
          await rig.answer(false)
          gone(pane)
        }
      }
    }
    assert.deepEqual(lost, [], `closed over what came back: ${lost.join(', ')}`)
  } finally { mock.timers.reset() }
}
