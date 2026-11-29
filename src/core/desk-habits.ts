// What a new pane is suggested, from the habits of the desk it is born in: one rule every path asks (the chooser, the drawer's
// shell, the Regency, `agents open`, the "+ Novo" from afar). Pure: no state, no effect. The caller hands the habits (the desk's
// and the overall ones, as tetherd keeps them: newest first) and what it knows; the answer is the folder or the profile.
// Desk-less callers (the drawer, a pad) hand an empty desk habit: only the overall one counts.

/** Where the last new note was written: the project's notes, "Minhas notas", or `folder` ("Outro"). It stays on the machine (an "Outro" folder is absolute). */
export interface NoteDestination { id: 'project' | 'home' | 'other'; folder?: string }

export const isNoteDestination = (x: unknown): x is NoteDestination => {
  if (typeof x !== 'object' || x === null) return false
  const { id, folder } = x as { id?: unknown; folder?: unknown }
  return (id === 'project' || id === 'home' || id === 'other') && (folder === undefined || (typeof folder === 'string' && folder !== ''))
}

/** What a desk (or the whole) remembers: the folders and the launch profile ids opened lately, newest first, and the last note destination. */
export interface HabitList { folders: readonly string[]; profiles: readonly string[]; note?: NoteDestination | undefined }

/** The habits a path reads: the desk where the pane will be born, and the overall ones. */
export interface HabitSet { desk: HabitList; global: HabitList }

export const NO_HABITS: HabitSet = { desk: { folders: [], profiles: [] }, global: { folders: [], profiles: [] } }

/** The profile as the rule sees it: the id, the engine, whether it is the engine's default. */
export interface ProfileInfo { id: string; agent: string; default?: boolean }

const blank = (s: string | undefined): s is undefined => s === undefined || s.trim() === ''

/**
 * The folder a new pane starts in. In order: the one pointed at (the folder of the tab it came from, the asked `cwd`, the
 * dialog's own state) → the newest of the desk's habit → the newest of the overall habit → the profile's own folder → undefined
 * (each path then does what it did as the last resort).
 */
export function suggestFolder(input: { pointed?: string; habits: HabitSet; profileCwd?: string }): string | undefined {
  const first = [input.pointed, input.habits.desk.folders[0], input.habits.global.folders[0], input.profileCwd].find(f => !blank(f))
  return first
}

/** The folders of the "Recentes" list: the desk's first, then the overall ones, once each (ignoring case). */
export function mergeFolders(habits: HabitSet): string[] {
  return mergeUnique([...habits.desk.folders, ...habits.global.folders], true)
}

/** Where a new note starts: the desk's last destination → the overall one → undefined (the caller falls to the project's notes). */
export function suggestNoteDestination(habits: HabitSet): NoteDestination | undefined {
  return habits.desk.note ?? habits.global.note
}

/** The recent profile ids of a chooser's "Recentes" group: the desk's first, then the overall ones, once each, at most `max`. */
export function mergeProfiles(habits: HabitSet, max = 3): string[] {
  return mergeUnique([...habits.desk.profiles, ...habits.global.profiles], false).slice(0, max)
}

/**
 * The launch profile when nobody chose one: the newest of the desk's habit → the newest of the overall habit (each of the asked
 * `engine`, when there is one; a profile that no longer exists is skipped) → the engine's `default` → the engine's first profile.
 * Without an engine only the two habits speak: the caller keeps its own last resort.
 */
export function suggestProfile(input: { habits: HabitSet; profiles: readonly ProfileInfo[]; engine?: string }): string | undefined {
  const fits = (id: string): boolean => input.profiles.some(p => p.id === id && (input.engine === undefined || p.agent === input.engine))
  const recent = input.habits.desk.profiles.find(fits) ?? input.habits.global.profiles.find(fits)
  if (recent !== undefined) return recent
  if (input.engine === undefined) return undefined
  const ofEngine = input.profiles.filter(p => p.agent === input.engine)
  return (ofEngine.find(p => p.default) ?? ofEngine[0])?.id
}

function mergeUnique(list: readonly string[], fold: boolean): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    const key = fold ? item.toLowerCase() : item
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}
