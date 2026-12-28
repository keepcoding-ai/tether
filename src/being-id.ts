// A being's id: `being-<slug>`. It names files, so the shape admits only what is safe as a file name on Windows; the fixed
// prefix keeps any slug clear of the reserved device names.
// It lives outside the daemon because the screens use it too, the remote web among them.

export const BEING_ID_PREFIX = 'being-'
export const BEING_SLUG_MAX = 40

const ID_RE = /^being-[a-z0-9]+(?:-[a-z0-9]+)*$/

export function isBeingId(id: string): boolean {
  return id.length <= BEING_ID_PREFIX.length + BEING_SLUG_MAX && ID_RE.test(id)
}
