// The icons the Workbench draws: Phosphor's own files imported here (the core's table is closed to extensions), the core's table
// for the rest, and the label icons from the emblem catalog by name (always beside the text, never alone).
import caretDown from '@phosphor-icons/core/assets/regular/caret-down.svg'
import caretRight from '@phosphor-icons/core/assets/regular/caret-right.svg'
import desktop from '@phosphor-icons/core/assets/regular/desktop.svg'
import kanban from '@phosphor-icons/core/assets/regular/kanban.svg'
import paperclip from '@phosphor-icons/core/assets/regular/paperclip.svg'
import plus from '@phosphor-icons/core/assets/regular/plus.svg'
import rows from '@phosphor-icons/core/assets/regular/rows.svg'
import wall from '@phosphor-icons/core/assets/regular/wall.svg'
import xMark from '@phosphor-icons/core/assets/regular/x.svg'
import { EMBLEM_ICONS } from '../../../app/renderer/emblem-icons.ts'
import { icon, type IconName } from '../../../app/renderer/icons.ts'
import { svgNode } from '../../../app/renderer/svg-node.ts'

import check from '@phosphor-icons/core/assets/regular/check.svg'
import fileCode from '@phosphor-icons/core/assets/regular/file-code.svg'
import fileText from '@phosphor-icons/core/assets/regular/file-text.svg'
import uploadSimple from '@phosphor-icons/core/assets/regular/upload-simple.svg'
import funnel from '@phosphor-icons/core/assets/regular/funnel.svg'
import flag from '@phosphor-icons/core/assets/regular/flag.svg'
import question from '@phosphor-icons/core/assets/regular/question.svg'
import sidebarSimple from '@phosphor-icons/core/assets/regular/sidebar-simple.svg'
import userSwitch from '@phosphor-icons/core/assets/regular/user-switch.svg'

import arrowSquareOut from '@phosphor-icons/core/assets/regular/arrow-square-out.svg'
import arrowsClockwise from '@phosphor-icons/core/assets/regular/arrows-clockwise.svg'
import cloudSlash from '@phosphor-icons/core/assets/regular/cloud-slash.svg'
import copy from '@phosphor-icons/core/assets/regular/copy.svg'
import folderOpen from '@phosphor-icons/core/assets/regular/folder-open.svg'
import gitBranch from '@phosphor-icons/core/assets/regular/git-branch.svg'

const LOCAL = {
  'arrow-square-out': arrowSquareOut, 'arrows-clockwise': arrowsClockwise, 'cloud-slash': cloudSlash, copy, 'folder-open': folderOpen, 'git-branch': gitBranch,
  'caret-down': caretDown, 'caret-right': caretRight, desktop, kanban, paperclip, plus, rows, wall, x: xMark,
  check, funnel, 'file-code': fileCode, 'upload-simple': uploadSimple, 'file-text': fileText, flag, question, 'sidebar-simple': sidebarSimple, 'user-switch': userSwitch,
} as const
export type LocalGlyph = keyof typeof LOCAL
export type GlyphName = LocalGlyph | IconName

const isLocal = (name: string): name is LocalGlyph => Object.hasOwn(LOCAL, name)
const templates = new Map<string, SVGSVGElement>()

const finish = (el: SVGSVGElement): SVGSVGElement => {
  el.classList.add('ph')
  el.setAttribute('aria-hidden', 'true')
  el.setAttribute('focusable', 'false')
  return el
}

/** A fresh inline <svg> (class `ph`, 1em, currentColor). */
export function glyph(name: GlyphName): SVGSVGElement {
  if (!isLocal(name)) return icon(name)
  let el = templates.get(name)
  if (!el) { el = finish(svgNode(LOCAL[name])); templates.set(name, el) }
  return el.cloneNode(true) as SVGSVGElement
}

let byName: Map<string, string> | undefined
/** The icon of a label by its catalog name; undefined when the catalog has no such name. */
export function labelGlyph(name: string): SVGSVGElement | undefined {
  byName ??= new Map(EMBLEM_ICONS.map(i => [i.n, i.d]))
  const d = byName.get(name)
  if (d === undefined) return undefined
  const key = `label:${name}`
  let el = templates.get(key)
  if (!el) { el = finish(svgNode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor">${d}</svg>`)); templates.set(key, el) }
  return el.cloneNode(true) as SVGSVGElement
}
