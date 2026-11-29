// The mark of a process whose record is read from afar (RR7): the daemon publishes `ProcState.afar` as `{}` while a paired
// device reads it, absent otherwise. No instant, so no countdown: the mark lights and goes out with the `proc` event.
// The word is the record's own ("visto de longe"; the pane's is "vista de longe", afar-rules.ts), and the sentence changes too,
// since a process is not a tab. Pure.
import { afarBadge, type AfarBadge } from '../../app/renderer/afar-rules.ts'

const TIP = 'O registro deste processo está sendo lido de longe, pelo seu aparelho pareado'

/** The mark a process wears now, or undefined when nobody afar reads its record. */
export function procAfarBadge(p: { afar?: object }): AfarBadge | undefined {
  const badge = p.afar ? afarBadge({}, 0) : undefined
  return badge && { ...badge, text: 'visto de longe', tip: TIP }
}
