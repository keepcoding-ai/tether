// Feed R: what another extension (the effort's pane) reads of the Regency's tree of desks, to paint one desk with the same
// `paintTree` and the same rows. Pure: no DOM at runtime, no import of the renderer host. The Regency publishes its model and its
// context here in `activate`; with the Regency off the feed is inactive: `desk()` gives undefined. Same pattern as channelEmbeds.
import type { RegencyModel, Target } from '../model.ts'
import type { ColumnsContext } from './columns.ts'

/** What the Regency gives the feed while it is on. */
export interface RegencyDeskSource {
  /** The Regency's model with the tree narrowed to this desk (nothing else); undefined when the desk is unknown. */
  desk(deskId: string): RegencyModel | undefined
  /** The context the rows are drawn with (identities, the seal's lines). */
  context(): Pick<ColumnsContext, 'identity' | 'lines' | 'afar'>
  /** Goes to a row's target (a pane or an agent: its tab). */
  go(target: Target): void
}

export interface RegencyDeskFeed extends RegencyDeskSource {
  readonly active: boolean
  /** The feed turned on or off (the world's changes come by the reader's own world event). */
  onDidChange(listener: () => void): { dispose(): void }
}

export interface RegencyDeskPublisher extends RegencyDeskFeed {
  publish(source: RegencyDeskSource): { dispose(): void }
}

export function createRegencyDesks(): RegencyDeskPublisher {
  const listeners = new Set<() => void>()
  let source: RegencyDeskSource | undefined
  const notify = (): void => { for (const l of [...listeners]) { try { l() } catch (e) { console.error('regency desks listener', e) } } }
  return {
    get active() { return source !== undefined },
    desk: id => source?.desk(id),
    context: () => source?.context() ?? { identity: () => undefined, lines: () => undefined },
    go: t => { source?.go(t) },
    onDidChange(listener) {
      listeners.add(listener)
      return { dispose: () => { listeners.delete(listener) } }
    },
    publish(next) {
      source = next
      notify()
      let live = true
      return {
        dispose: () => {
          if (!live) return
          live = false
          if (source !== next) return
          source = undefined
          notify()
        },
      }
    },
  }
}

/** The one of the process: the Regency feeds it, the effort's pane reads it. */
export const regencyDesks: RegencyDeskPublisher = createRegencyDesks()
