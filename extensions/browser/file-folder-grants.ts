// The "Sempre para este perfil" answers of the folder question (file-folder-rules.ts), as pure rules on the main side: per profile
// key ('' for an agent with no profile), the real folders its agents open without asking. A folder is kept only when it could
// ever be opened (local-page/path-rules.ts `rootRefusal`: no drive root, network path or device), compared as the system does.
import { pathsOf, rootRefusal, type Platform } from '../../app/main/local-page/path-rules.ts'

export const FILE_FOLDERS_FILE = 'file-folders.json'
/** Per profile: past this many "always" answers the oldest are dropped. */
export const FOLDER_GRANTS_PER_PROFILE_MAX = 200
const PATH_MAX = 1024
/** The "always" answers: per profile key ('' for an agent with no profile), the real folders its agents open without asking. */
export interface FileFolderGrants { profiles: Record<string, string[]> }

const fold = (path: string, platform: Platform): string => (platform === 'win32' || platform === 'darwin' ? path.toLowerCase() : path)

/** Whether `path` may be kept as a grant: an absolute local folder that could ever be opened (no root, no network path...). */
export function grantablePath(path: unknown, platform: Platform = process.platform): path is string {
  return typeof path === 'string' && path.length > 0 && path.length <= PATH_MAX && pathsOf(platform).isAbsolute(path) && rootRefusal(path, [], platform) === undefined
}

/** The file's content, validated: anything that is not a list of folders is dropped. */
export function folderGrantsOf(raw: unknown, platform: Platform = process.platform): FileFolderGrants {
  const out: FileFolderGrants = { profiles: {} }
  const profiles = (raw as { profiles?: unknown } | null)?.profiles
  if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles)) return out
  for (const [key, list] of Object.entries(profiles)) {
    if (key.length > 200 || !Array.isArray(list)) continue
    const seen = new Set<string>()
    const kept: string[] = []
    for (const p of list) {
      if (!grantablePath(p, platform) || seen.has(fold(p, platform))) continue
      seen.add(fold(p, platform))
      kept.push(p)
    }
    if (kept.length) out.profiles[key] = kept.slice(-FOLDER_GRANTS_PER_PROFILE_MAX)
  }
  return out
}

export function hasFolderGrant(grants: FileFolderGrants, profileKey: string, folder: string, platform: Platform = process.platform): boolean {
  if (!Object.hasOwn(grants.profiles, profileKey)) return false
  const f = fold(folder, platform)
  return grants.profiles[profileKey]!.some(p => fold(p, platform) === f)
}

/** The grants with `folder` added for the profile (newest last, the oldest dropped past the cap). */
export function withFolderGrant(grants: FileFolderGrants, profileKey: string, folder: string, platform: Platform = process.platform): FileFolderGrants {
  const prev = Object.hasOwn(grants.profiles, profileKey) ? grants.profiles[profileKey]! : []
  const f = fold(folder, platform)
  const list = [...prev.filter(p => fold(p, platform) !== f), folder].slice(-FOLDER_GRANTS_PER_PROFILE_MAX)
  return { profiles: { ...grants.profiles, [profileKey]: list } }
}

