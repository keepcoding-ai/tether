// Start Menu self-heal (Windows): Windows resolves a toast's AppUserModelID to the Start Menu shortcut that carries it, so
// tether.lnk must carry main's id (BRAND.appId, the one app.setAppUserModelId gets) and no dev leftover may claim it
// (e.g. Electron.lnk -> node_modules\electron\dist\electron.exe: a click on a notification opened Electron's default app).
// This file is the decision only: pure, no fs, no Electron. app/main/shortcut-heal-main.ts reads the shortcuts
// (app/shortcut.ps1 scan) and applies the plan (ensure / release).

/** One .lnk under the user's Start Menu Programs, as `shortcut.ps1 -Action scan` prints it. */
export interface StartMenuLink {
  path: string
  target: string
  arguments: string
  /** The AppUserModelID in the property store; null when none (or `<vt N>` for a non-string value). */
  aumid: string | null
}

export type HealAction =
  /** Our own shortcut lacks the id: write it back (every other field untouched). */
  | { kind: 'set', path: string }
  /** Someone else's shortcut claims our id from a dev Electron: clear its id, keep the file. */
  | { kind: 'release', path: string, was: string }

export interface HealPlan {
  actions: HealAction[]
  /** What to write to the app log, in order: what was found and what is left alone. */
  notes: string[]
}

/** The shortcut app/install.mjs writes: `<name>.lnk` (shortcut.ps1 -Name default). */
export const OWN_SHORTCUT_NAME = 'tether.lnk'

const norm = (p: string): string => p.replace(/\//g, '\\').toLowerCase()
const base = (p: string): string => norm(p).split('\\').pop() ?? ''

/** True for `...\node_modules\electron\dist\electron.exe`: the dev Electron that no end-user shortcut should point at. */
export function isDevElectron(target: string): boolean {
  const t = norm(target)
  return base(t) === 'electron.exe' && t.includes('\\node_modules\\electron\\dist\\')
}

/**
 * What to do with the Start Menu so a toast of `aumid` reaches tether:
 *  - tether.lnk present without the id: set it. Absent: nothing (the shortcut is `npm run app:install`'s to create).
 *  - another shortcut with the same id aimed at node_modules' electron.exe: release it (clear the id, file stays).
 *    Anything else claiming the id is not ours to touch: it is only reported.
 */
export function planShortcutHeal(input: { aumid: string, links: readonly StartMenuLink[] }): HealPlan {
  const want = input.aumid.toLowerCase()
  const actions: HealAction[] = []
  const notes: string[] = []
  const own = input.links.filter(l => base(l.path) === OWN_SHORTCUT_NAME)
  if (own.length === 0) notes.push(`atalho: ${OWN_SHORTCUT_NAME} não existe no Menu Iniciar; nada a corrigir (npm run app:install cria)`)
  for (const l of own) {
    if (l.aumid?.toLowerCase() === want) continue
    actions.push({ kind: 'set', path: l.path })
    notes.push(`atalho: ${l.path} estava sem o AppUserModelID ${input.aumid} (tinha ${l.aumid ?? 'nenhum'}); regravado`)
  }
  for (const l of input.links) {
    if (base(l.path) === OWN_SHORTCUT_NAME || l.aumid?.toLowerCase() !== want) continue
    if (isDevElectron(l.target)) {
      actions.push({ kind: 'release', path: l.path, was: l.aumid ?? input.aumid })
      notes.push(`atalho: ${l.path} (-> ${l.target}) reivindicava o AppUserModelID ${input.aumid}; id retirado, o arquivo ficou`)
    } else {
      notes.push(`atalho: ${l.path} (-> ${l.target}) também reivindica o AppUserModelID ${input.aumid}; não é um Electron de node_modules, deixado como está`)
    }
  }
  return { actions, notes }
}

/** Parses `shortcut.ps1 -Action scan`: tolerant of a bad entry, never throws. */
export function parseScan(text: string): StartMenuLink[] {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return [] }
  if (!Array.isArray(raw)) return []
  const out: StartMenuLink[] = []
  for (const e of raw) {
    if (!e || typeof e !== 'object') continue
    const o = e as Record<string, unknown>
    if (typeof o.path !== 'string') continue
    out.push({ path: o.path, target: typeof o.target === 'string' ? o.target : '', arguments: typeof o.arguments === 'string' ? o.arguments : '', aumid: typeof o.aumid === 'string' ? o.aumid : null })
  }
  return out
}
