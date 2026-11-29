// The efforts extension's main side: what the attachments need of the system (the file picker, a file's size, a thumbnail of an
// image attached). The copy into an effort is the daemon's, on `attach`, with its own checks: nothing here decides what an effort
// accepts. Nothing runs at load; `activate` registers the handlers.
import { stat } from 'node:fs/promises'
import { basename, isAbsolute, resolve, sep } from 'node:path'
import { dialog, nativeImage } from 'electron'
import type { TetherMain } from '../../app/main/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { kindOf } from '../channels/attachments.ts'
import { LOOK_MAX, ROW_THUMB_PX, type AttachmentLook, type EffortsIpc, type PickedFile } from './ipc.ts'

export { manifest } from './manifest.ts'

/** The most files one picker or inspect call reports. */
const INSPECT_MAX = 64
/** An image above this is not decoded for a thumbnail. */
const THUMB_MAX_BYTES = 20 * 1024 * 1024

const isPathList = (v: unknown): v is string[] => Array.isArray(v) && v.every((p) => typeof p === 'string' && p !== '' && isAbsolute(p))

async function inspectOne(path: string): Promise<PickedFile> {
  try {
    const s = await stat(path)
    return { path, name: basename(path), size: s.size, isDirectory: !s.isFile(), missing: false }
  } catch {
    return { path, name: basename(path), size: 0, isDirectory: false, missing: true }
  }
}

async function thumbOf(path: string): Promise<string | undefined> {
  try {
    const img = await nativeImage.createThumbnailFromPath(path, { width: ROW_THUMB_PX, height: ROW_THUMB_PX })
    if (!img.isEmpty()) return img.toDataURL()
  } catch { /* not every system makes thumbnails: the file is read below */ }
  try {
    const img = nativeImage.createFromPath(path)
    if (img.isEmpty()) return undefined
    const { width, height } = img.getSize()
    return (width >= height ? img.resize({ width: Math.min(ROW_THUMB_PX, width) }) : img.resize({ height: Math.min(ROW_THUMB_PX, height) })).toDataURL()
  } catch {
    return undefined
  }
}

export function activate(main: TetherMain): IDisposable[] {
  const root = resolve(main.home, 'efforts').toLowerCase()
  /** <home>/efforts/<id>/attachments/<name>: the only files `look` opens. */
  const inAttachments = (p: string): boolean => {
    const rel = resolve(p).toLowerCase()
    if (!rel.startsWith(`${root}${sep}`)) return false
    const parts = rel.slice(root.length + 1).split(sep)
    return parts.length === 3 && parts[1] === 'attachments' && !parts[2]!.startsWith('.')
  }
  const ipc = main.ipc<EffortsIpc>()
  return [
    ipc.handle('pick', async () => {
      const win = main.window.current()
      const options = { title: 'Anexar arquivo', properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'> }
      const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      if (r.canceled) return []
      return Promise.all(r.filePaths.slice(0, INSPECT_MAX).map((p) => inspectOne(p)))
    }),
    ipc.handle('inspect', async (paths) => {
      if (!isPathList(paths)) return []
      return Promise.all(paths.slice(0, INSPECT_MAX).map((p) => inspectOne(p)))
    }),
    ipc.handle('look', async (paths) => {
      if (!isPathList(paths)) return []
      return Promise.all(paths.slice(0, LOOK_MAX).map(async (p): Promise<AttachmentLook> => {
        if (!inAttachments(p)) return { path: p, missing: true }
        try {
          const s = await stat(p)
          if (!s.isFile()) return { path: p, missing: true }
          if (kindOf(basename(p)) !== 'image' || s.size > THUMB_MAX_BYTES) return { path: p, missing: false }
          const thumb = await thumbOf(p)
          return { path: p, missing: false, ...(thumb ? { thumb } : {}) }
        } catch {
          return { path: p, missing: true }
        }
      }))
    }),
  ]
}
