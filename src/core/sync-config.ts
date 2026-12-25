// <home>/sync.json: the link of this home to its remote, as `tether sync connect` writes it (src/cli/sync.ts). Pure: who reads the
// file hands the parsed document.

export interface SyncConfig {
  provider: 'git'
  url: string
  machine: string
  /** Set by a first `connect` until its first run succeeds: a failure before that leaves no link behind. */
  pending?: true
  /** The sync folder this connection uses (userDir/sync when it was made). A command that resolves another folder refuses. */
  dir?: string
}

/** The document when it is a link; undefined: not connected. */
export function parseSyncConfig(raw: unknown): SyncConfig | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const doc = raw as Record<string, unknown>
  if (doc.provider !== 'git' || typeof doc.url !== 'string' || !doc.url || typeof doc.machine !== 'string' || !doc.machine) return undefined
  return {
    provider: 'git', url: doc.url, machine: doc.machine,
    ...(doc.pending === true ? { pending: true as const } : {}),
    ...(typeof doc.dir === 'string' && doc.dir ? { dir: doc.dir } : {}),
  }
}
