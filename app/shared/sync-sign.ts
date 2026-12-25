// The sign of life of `tether sync --from-app`: a line on its stderr while git works, so the app (app/main/sync-runner.ts) tells a
// long cycle from a stuck one. It is never a message: whoever reads that stderr takes these lines out first.
export const SYNC_SIGN = 'tether-sync-sign'
/** At most one line per this long. */
export const SYNC_SIGN_EVERY_MS = 5_000

export const withoutSyncSigns = (stderr: string): string => stderr.split(/\r?\n/).filter((l) => l !== SYNC_SIGN).join('\n')
