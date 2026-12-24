// The issue's description, read: the markdown the app already renders for reading (app/shared/markdown-render.ts, the preview
// tab's own renderer and theme) in a script-less sandboxed frame that grows to its content. Read only; the editor comes later.
// Loaded only when the person opens the description (it brings the code colouring with it), so a tab that never opens it pays nothing.
import { renderMarkdown } from '../../../app/shared/markdown-render.ts'
import { colorizeCode, tokenColorsCss } from '../../../app/renderer/monaco.ts'
import { previewShell, readPreviewTokens, tokensCss } from '../../../app/renderer/preview-style.ts'
import type { ColorScheme } from '../../../app/shared/theme.ts'
import type { MarkdownReader } from './issue-pane.ts'

const schemeNow = (): ColorScheme => (getComputedStyle(document.documentElement).colorScheme.includes('light') ? 'light' : 'dark')
// The preview's sheet is a document's; here the text takes the drawing's size (13px, its table's cells tighter).
const FIT_CSS = 'html,body{background:transparent!important;overflow:hidden}body{font-size:13px;line-height:1.65;padding:0 2px!important;min-height:0!important}table{font-size:.95em;line-height:1.45}th,td{padding:5px 10px}#root>:first-child{margin-top:0!important}#root>:last-child{margin-bottom:0!important}'

/** The app's theme signals (`ui.theme`): the frame is painted with the theme of the moment, so it must be painted again when it changes. */
export interface ThemeSignals { onChange(listener: () => void): { dispose(): void }; onAppearance(listener: () => void): { dispose(): void } }

/** `onPress`: told when the person presses the text itself (not a link, not the end of a selection): the text is then written in place. */
export function createMarkdownReader(theme?: ThemeSignals, onPress?: () => void): MarkdownReader {
  const frame = document.createElement('iframe')
  frame.className = 'is-md'
  frame.title = 'Descrição da issue'
  frame.setAttribute('sandbox', 'allow-same-origin')
  let version = 0
  let ready = false
  let html: string | undefined
  let observer: ResizeObserver | undefined
  let disposed = false
  const doc = (): Document | null => frame.contentDocument

  const fit = (): void => {
    const root = doc()?.getElementById('root')
    if (root) frame.style.height = `${Math.ceil(root.getBoundingClientRect().height)}px`
  }
  const paint = (): void => {
    const d = doc()
    if (!d || !ready) return
    const set = (id: string, css: string): void => { const n = d.getElementById(id); if (n && n.textContent !== css) n.textContent = css }
    set('tokens', tokensCss(readPreviewTokens(), schemeNow(), getComputedStyle(document.documentElement).getPropertyValue('--mono') || 'monospace'))
    set('syntax', tokenColorsCss())
    const root = d.getElementById('root')
    if (root && html !== undefined && root.innerHTML !== html) root.innerHTML = html
    fit()
  }
  frame.addEventListener('load', () => {
    const d = doc()
    if (!d || disposed) return
    ready = true
    const fitStyle = d.createElement('style')
    fitStyle.textContent = FIT_CSS
    d.head.append(fitStyle)
    // A link of the text never navigates the frame: an address goes to the system's browser, the rest does nothing.
    d.addEventListener('click', (ev) => {
      const a = (ev.target as Element | null)?.closest('a')
      if (!a) {
        if (onPress && d.getSelection()?.isCollapsed !== false) onPress()
        return
      }
      ev.preventDefault()
      const href = a.getAttribute('href') ?? ''
      if (/^https?:\/\//i.test(href)) window.tether.openExternal(href)
    })
    observer?.disconnect()
    observer = new ResizeObserver(() => { fit() })
    const root = d.getElementById('root')
    if (root) observer.observe(root)
    paint()
  })
  frame.srcdoc = previewShell()
  // The code colours come from Monaco's current theme, which another extension switches in its own listener: repaint after every
  // listener of this change ran (a microtask), so the order of the extensions does not matter. A hidden frame is painted too, so it is right on reopening.
  const repaint = (): void => { queueMicrotask(() => { if (!disposed) paint() }) }
  const subs = theme ? [theme.onChange(repaint), theme.onAppearance(repaint)] : []

  return {
    element: frame,
    set(text) {
      const mine = ++version
      void renderMarkdown(text, { noteDir: '', highlight: colorizeCode }).then((out) => {
        if (mine !== version || disposed) return
        html = out
        paint()
      }, () => {
        if (mine !== version || disposed) return
        html = ''
        paint()
      })
    },
    dispose() { disposed = true; for (const s of subs) s.dispose(); observer?.disconnect(); frame.srcdoc = '' },
  }
}
