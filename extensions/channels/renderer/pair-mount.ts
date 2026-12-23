// The channel's view of a conversation of two, mounted where its owner wants it (the Direto's face on the PC, the phone's screen):
// one pairHost and one set of views per place, made on the first mount, so the reading place and the draft of a conversation
// outlive its screen (the views keep them by the source's id, as a channel's).
import { createChannelViews, type PaneSnapshot } from './channel-pane.ts'
import { pairHost, type PairHostOptions, type PairPlace } from './pair-host.ts'
import type { PairSource } from './pair.ts'
import type { PaneWork } from '../../../app/renderer/pane-work.ts'

export interface MountedPair {
  readonly element: HTMLElement
  /** The keyboard in the speaking box. */
  focus(): void
  /** What this view would lose, for an owner that is a pane (pane-work.ts). */
  readonly work: PaneWork
  /** What the view shows now (the tests). */
  snapshot(): PaneSnapshot | undefined
  /** Takes the view out and closes the conversation (the source). */
  dispose(): void
}

export interface PairMount {
  mount(where: HTMLElement, source: PairSource): MountedPair
  dispose(): void
}

export function createPairMount(place: PairPlace, opts: PairHostOptions = {}): PairMount {
  const pair = pairHost(place, opts)
  let views: ReturnType<typeof createChannelViews> | undefined
  return {
    mount: (where, source) => {
      const added = pair.add(source)
      views ??= createChannelViews(pair.host)
      const v = views
      const embedded = v.mountEmbed(where, source.id)
      let gone = false
      return {
        element: embedded.element,
        work: embedded.work,
        // The person opened the conversation to write in it: the box takes the keyboard as soon as it is drawn.
        focus: () => { v.embedOf(source.id)?.focusBox({ asked: true }) },
        snapshot: () => v.embedOf(source.id)?.snapshot(),
        dispose: () => {
          if (gone) return
          gone = true
          embedded.dispose()
          added.dispose()
        },
      }
    },
    dispose: () => { for (const d of views?.disposables ?? []) d.dispose(); views = undefined },
  }
}
