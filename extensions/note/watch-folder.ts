// The app's watcher of "Minhas notas" while it travels (#84): any program may write there, and only the disk tells. One recursive watcher
// for the folder, whatever the number of notes, and no polling: while the folder is not there, the nearest one above it is watched for it.
import { type FSWatcher, watch } from 'node:fs'
import { dirname } from 'node:path'
import { travels } from './travel-rules.ts'

/** Changes in a row are told once, this long after the first. */
export const TELL_AFTER_MS = 1000

export class FolderWatch {
  readonly #changed: () => void
  readonly #after: number
  #dir: string | undefined
  #watcher: FSWatcher | undefined
  /** What is being watched is a folder above the one that is wanted. */
  #waiting = false
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(changed: () => void, after = TELL_AFTER_MS) { this.#changed = changed; this.#after = after }

  /** Watches `dir` from now on, or nothing. `again`: the watcher that is there may be of a folder that went away. */
  follow(dir: string | undefined, again = false): void {
    if (dir === this.#dir && !(again && !this.#waiting)) return
    this.#dir = dir
    this.#open()
  }

  #close(): void { this.#watcher?.close(); this.#watcher = undefined }

  #open(): void {
    this.#close()
    const wanted = this.#dir
    if (wanted === undefined) return
    for (let dir = wanted; ; dir = dirname(dir)) {
      const above = dir !== wanted
      try {
        const w = watch(dir, { persistent: false, recursive: !above }, (_event, name) => { this.#event(above, name === null ? undefined : String(name)) })
        w.on('error', () => { if (this.#watcher === w) { this.#close(); this.#waiting = true; this.#tell() } })
        this.#watcher = w
        this.#waiting = above
        return
      } catch (e) {
        if (dirname(dir) === dir) { console.error(`notas: não foi possível observar ${wanted}: ${(e as Error).message}`); return }
      }
    }
  }

  #event(above: boolean, name: string | undefined): void {
    if (!above && name !== undefined && !travels(name.replaceAll('\\', '/'))) return
    this.#tell()
  }

  #tell(): void {
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined
      if (this.#dir === undefined) return
      // Lost, or watched from above: the folder may be there now.
      if (this.#waiting) this.#open()
      this.#changed()
    }, this.#after)
    this.#timer.unref?.()
  }

  dispose(): void { this.#dir = undefined; this.#close(); if (this.#timer) { clearTimeout(this.#timer); this.#timer = undefined } }
}
