// Where "Minhas notas" is: Electron main creates the notes there, tetherd carries them to the person's other machines.
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { userDir } from './paths.ts'

/** The notes folder without a pane: the person's own, or the test home's. */
export function userNotesDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return join(userDir(env, { homedir: home }), 'notes')
}

/** The default of the setting "Pasta das minhas notas" (extensions.note.personalFolder). */
export const PERSONAL_FOLDER_DEFAULT = '~/.tether/notes'

/**
 * "Minhas notas": the folder of the setting (a leading `~` is the person's home), or, at its default or empty, the
 * person's own folder (under TETHER_HOME when it is set, so a test home never writes into the real one).
 */
export function personalNotesDir(setting: string | undefined, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const raw = (setting ?? '').trim()
  if (!raw || raw === PERSONAL_FOLDER_DEFAULT) return userNotesDir(env, home)
  return resolve(/^~(?=$|[\\/])/.test(raw) ? join(home, raw.slice(1)) : raw)
}
