// The note extension's pane types as layout.json knows them (moved from app/renderer/core-pane-layouts.ts, F9 slice 1):
// the note editor, the markdown preview and the HTML preview. Names, prefixes and params are the ones already in
// people's layout.json and never change. Pure (no DOM, no dockview at run time): the manifest declares them, so the core
// can keep a saved pane of these types in place even with the extension off.
import { NOTE_COMPONENT, NOTE_PANEL_PREFIX, NOTE_TAB, noteParams, withNote } from '../../app/shared/notes.ts'
import { HTML_PREVIEW_COMPONENT, IMAGE_PREVIEW_COMPONENT, PREVIEW_COMPONENT, PREVIEW_PANEL_PREFIX, PREVIEW_TAB, previewKindOf, previewParams, previewTitle, withPreview } from '../../app/shared/preview.ts'
import { afarFile, afarPaneParam } from '../../app/shared/afar-file.ts'
import type { PaneOptionsShape, PaneTypeContribution, SavedPaneShape } from '../types.ts'

/** The dockview options of a preview pane (markdown drawn by the app; HTML in an always-rendered webview: a running page must not restart when its pane is activated or moved). */
export function previewPaneOptions(id: string, path: string, kind: 'md' | 'html' | 'image', params: Record<string, unknown> | undefined, title?: string): PaneOptionsShape {
  const common = { id, tabComponent: PREVIEW_TAB, title: title ?? previewTitle(path), params: params ?? withPreview(undefined, { path, ...(kind === 'html' || kind === 'image' ? { kind } : {}) }) }
  if (kind === 'image') return { ...common, component: IMAGE_PREVIEW_COMPONENT }
  return kind === 'html' ? { ...common, component: HTML_PREVIEW_COMPONENT, renderer: 'always' } : { ...common, component: PREVIEW_COMPONENT }
}

/** Away from the PC the core hands the pane's id alone (app/renderer/afar.ts): the file is the pane's, under the name in its title. */
function afarParams(p: SavedPaneShape, kind: 'note' | 'md' | 'image'): Record<string, unknown> | undefined {
  const pane = afarPaneParam(p.params)
  if (pane === undefined) return undefined
  const path = afarFile(pane, (p.title ?? '').replace(/^Prévia: /, ''))
  return kind === 'note' ? withNote(undefined, { path }) : withPreview(undefined, { path, ...(kind === 'image' ? { kind } : {}) })
}

const previewOptionsOf = (p: SavedPaneShape): PaneOptionsShape => previewPaneOptions(p.id, previewParams(p.params)?.path ?? '', previewKindOf(p.params), p.params, p.title ?? undefined)

/** The file of a note's pane and of a preview's (the desk map tells tetherd, which keeps it; extensions/note/daemon.ts). */
const noteFileOf = (params: unknown): string | undefined => noteParams(params)?.path || undefined
const previewFileOf = (params: unknown): string | undefined => previewParams(params)?.path

export const noteLayout: PaneTypeContribution = {
  id: 'note', idPrefix: NOTE_PANEL_PREFIX, component: NOTE_COMPONENT, tabComponent: NOTE_TAB, remote: 'item', remoteTitle: 'Notas', remoteIcon: 'note-pencil', fileOfParams: noteFileOf,
  optionsOf: p => ({ id: p.id, component: NOTE_COMPONENT, tabComponent: NOTE_TAB, title: p.title ?? p.id, params: afarParams(p, 'note') ?? p.params ?? {} }),
}

export const mdPreviewLayout: PaneTypeContribution = {
  id: 'md-preview', idPrefix: PREVIEW_PANEL_PREFIX, component: PREVIEW_COMPONENT, tabComponent: PREVIEW_TAB, remote: 'item', remoteTitle: 'Prévias', remoteIcon: 'eye', fileOfParams: previewFileOf,
  owns: p => previewKindOf(p.params) === 'md', optionsOf: p => previewOptionsOf({ ...p, params: afarParams(p, 'md') ?? p.params }),
}

export const htmlPreviewLayout: PaneTypeContribution = {
  // Not by the pane's id: its page needs the webview of the PC, so away from it the core's stand-in shows.
  id: 'html-preview', idPrefix: PREVIEW_PANEL_PREFIX, component: HTML_PREVIEW_COMPONENT, tabComponent: PREVIEW_TAB, remote: 'item', remoteTitle: 'Prévias', remoteIcon: 'eye', fileOfParams: previewFileOf,
  owns: p => previewKindOf(p.params) === 'html', optionsOf: previewOptionsOf,
}

export const imagePreviewLayout: PaneTypeContribution = {
  id: 'image-preview', idPrefix: PREVIEW_PANEL_PREFIX, component: IMAGE_PREVIEW_COMPONENT, tabComponent: PREVIEW_TAB, remote: 'item', remoteTitle: 'Prévias', remoteIcon: 'eye', fileOfParams: previewFileOf,
  owns: p => previewKindOf(p.params) === 'image', optionsOf: p => previewOptionsOf({ ...p, params: afarParams(p, 'image') ?? p.params }),
}

/** In registration order (the html and image previews before the markdown one: the markdown layout owns whatever has no other kind). */
export const NOTE_PANE_LAYOUTS: readonly PaneTypeContribution[] = [htmlPreviewLayout, imagePreviewLayout, mdPreviewLayout, noteLayout]
