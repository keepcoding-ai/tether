// The files an effort that arrived through the sync is made of, as text. One place for them, so the daemon's writer (through
// `io`) and the direct writer of the CLI (no daemon up) put exactly the same bytes on disk. Pure: no I/O.
import type { ConflictFile } from '../../src/core/sync/codecs/efforts.ts'
import { writeEffort } from './frontmatter.ts'
import type { ActivityEntry, Decision, Effort, Label } from './rules.ts'

/** The store's `STORE_VERSION` (daemon/store.ts); not imported to keep this file free of node modules. */
const VERSION = 1

export interface EffortFile { name: string; text: string }

/** What an effort folder holds after a sync write: EFFORT.md, decisions.json, activity.jsonl (when there is any) and the conflicting bodies. */
export function effortFiles(w: { effort: Effort; body: string; decisions: Decision[]; activity: ActivityEntry[]; conflicts?: ConflictFile[] }): EffortFile[] {
  const files: EffortFile[] = [
    { name: 'EFFORT.md', text: writeEffort(w.effort, w.body) },
    { name: 'decisions.json', text: JSON.stringify({ version: VERSION, decisions: w.decisions }, null, 1) + '\n' },
  ]
  if (w.activity.length > 0) files.push({ name: 'activity.jsonl', text: w.activity.map((e) => JSON.stringify(e)).join('\n') + '\n' })
  for (const c of w.conflicts ?? []) files.push({ name: c.name, text: c.text })
  return files
}

export const labelsText = (labels: readonly Label[]): string => JSON.stringify({ version: VERSION, labels }, null, 1) + '\n'
