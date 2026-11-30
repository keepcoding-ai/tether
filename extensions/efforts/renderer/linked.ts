// The channels that belong to an effort, told to the channels extension (embed.ts `provideLinked`). Read from the feed the client
// already keeps in memory (`Summary.channel`): no request of its own, none per channel. The set is rebuilt only when the feed
// changes an effort (or all of them), and listeners hear only when the set really differs.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { Summary } from '../rules.ts'
import type { Change } from './client.ts'
import type { LinkedChannels } from '../../channels/renderer/embed.ts'

export interface LinkedSource {
  list(): Summary[]
  onDidChange(listener: (c: Change) => void): IDisposable
}

export function createLinkedChannels(client: LinkedSource): LinkedChannels & { dispose(): void } {
  const listeners = new Set<() => void>()
  const build = (): Set<string> => {
    const ids = new Set<string>()
    for (const e of client.list()) if (e.channel) ids.add(e.channel)
    return ids
  }
  let ids = build()
  const sub = client.onDidChange(c => {
    if (c.kind !== 'all' && c.kind !== 'effort') return
    const next = build()
    if (next.size === ids.size && [...next].every(id => ids.has(id))) return
    ids = next
    for (const l of [...listeners]) { try { l() } catch (e) { console.error('linked channels listener', e) } }
  })
  return {
    has: id => ids.has(id),
    onDidChange(listener) {
      listeners.add(listener)
      return { dispose: () => { listeners.delete(listener) } }
    },
    dispose() { sub.dispose(); listeners.clear() },
  }
}
