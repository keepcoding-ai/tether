// What a note would lose (pane-work.ts) and when its text is safe on disk. Pure, without Monaco, for the unit tests: the
// rules get only facts about the note, never its text or its path, so neither can reach an id or a label.
import type { PendingItem } from './pane-work.ts'

export interface NoteWorkState {
  /** The file was read (or is missing): before that the editor holds nothing of the file. */
  loaded: boolean
  disposed: boolean
  /** The editor's text is not the one last known to be on disk. */
  dirty: boolean
  /** A write is in flight. */
  saving: boolean
  /** Not dirty, but the disk may hold another text of ours (a write that failed may have landed): it must be checked. */
  uncertain: boolean
  /** The file also changed outside and the person has not settled it yet. */
  conflict: boolean
  /**
   * The last write failed, or the last read of a note already open did: nothing is written until one works. A failed read
   * while opening does not count: there is nothing to save.
   */
  saveFailed: boolean
  /** Grows with every edit, every new conflict and every other version of the disk in a conflict. */
  revision: number
}

/**
 * At most one item. Nothing is movable: a rebuilt note reads the disk again. Never offered to be discarded either: it must
 * be saved first. Over a conflict a note that goes away writes nothing, so what is pending is lost unless another loaded
 * tab on the file holds it.
 */
export function notePending(s: NoteWorkState): PendingItem[] {
  if (!s.loaded || s.disposed) return []
  const item = (kind: string, label: string): PendingItem[] => [{ id: `note:${kind}:${s.revision}`, label, movable: false, mustSave: true }]
  if (s.conflict) return item('conflict', 'conflito com o arquivo no disco')
  if (s.saving) return item('saving', 'gravação em andamento')
  if (s.uncertain) return item('uncertain', 'conferindo o arquivo no disco')
  if (!s.dirty) return [] // an old error with nothing left to write, over a disk that is known, loses nothing
  return s.saveFailed ? item('error', 'texto não salvo: erro ao ler ou gravar o arquivo') : item('text', 'texto não salvo')
}

/**
 * Saves what is pending and says whether all of it is on disk. `read` gives the state at that moment; `save` also checks
 * an uncertain disk.
 */
export async function settleNote(read: () => NoteWorkState, save: () => Promise<void>): Promise<boolean> {
  const owes = (s: NoteWorkState): boolean => s.dirty || s.saving || s.uncertain
  for (let i = 0; i < 3; i++) {
    const s = read()
    if (s.conflict || !owes(s)) break
    await save()
  }
  const s = read()
  return s.disposed || (!s.conflict && !owes(s))
}
