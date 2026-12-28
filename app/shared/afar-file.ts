// A file shown on a screen away from the PC (app/renderer/afar.ts): its path never leaves the machine, so the screen names it by the
// pane that shows it on the PC, plus the name the tab carries. The address goes where a path goes on the PC (a pane's params, the
// key of an editor's text); it is never one: it has no folder, nothing opens or resolves by it, and only `shownFile` of it is shown.

const PREFIX = 'afar-pane:'

/** The params key the core hands a type that shows a file, with the pane's id: `optionsOf` answers with the file by its pane, when the type can. */
export const AFAR_PANE_PARAM = 'afarPane'

/** The address of the file of the PC's pane `paneId`, under `name` (its last segment only, whatever the title holds). */
export function afarFile(paneId: string, name: string): string {
  return `${PREFIX}${encodeURIComponent(paneId)}/${name.trim().split(/[\\/]/).at(-1) || 'arquivo'}`
}

/** The pane an address names; undefined for a path. */
export function afarFilePane(address: string): string | undefined {
  if (!address.startsWith(PREFIX)) return undefined
  const id = address.slice(PREFIX.length, address.indexOf('/'))
  try { return decodeURIComponent(id) } catch { return undefined }
}

export const isAfarFile = (address: string): boolean => address.startsWith(PREFIX)

/** What a tooltip or a dialog says of a file: its path, or afar its name alone. */
export const shownFile = (path: string): string => (isAfarFile(path) ? path.slice(path.indexOf('/') + 1) : path)

/** The pane id the core handed in the params, if it did. */
export function afarPaneParam(params: unknown): string | undefined {
  const id = params && typeof params === 'object' ? (params as Record<string, unknown>)[AFAR_PANE_PARAM] : undefined
  return typeof id === 'string' && id !== '' ? id : undefined
}
