// The keyboard over the lines of an issue: every `[data-line]` on show under one root, in the order of the page, whatever section drew
// it. ↑ ↓ Home End walk them; → opens a folded line or goes to the next; ← folds an open one or goes to the line it hangs from
// (`data-up`, a `data-fold-item`), else to the head of its section. Enter and Space are the button's own. It acts only when the line itself
// has the keyboard (never a field, a link or a sign inside it) and nobody took the key before: the plan walks its own rows and
// leaves the key alone at its edges.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'

/** Hidden by itself or by anything around it. */
const onShow = (e: HTMLElement): boolean => e.offsetParent !== null

/** The first line on show from `from` on, `step` at a time: only the ones passed over are looked at. */
function nextLine(lines: readonly HTMLElement[], from: number, step: 1 | -1): HTMLElement | undefined {
  for (let i = from; i >= 0 && i < lines.length; i += step) if (onShow(lines[i]!)) return lines[i]
  return undefined
}

function upOf(line: HTMLElement, lines: readonly HTMLElement[]): HTMLElement | undefined {
  const { up } = line.dataset
  const parent = up === undefined ? undefined : lines.find((l) => l.dataset.foldItem === up && onShow(l))
  if (parent) return parent
  const head = line.closest<HTMLElement>('[data-sec]')?.querySelector<HTMLElement>('[data-line]') ?? undefined
  return head === line ? undefined : head
}

export function bindLineKeys(root: HTMLElement): IDisposable {
  const onKey = (ev: Event): void => {
    const e = ev as KeyboardEvent
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
    const line = e.target as HTMLElement
    if (line.dataset?.line === undefined) return
    const open = line.getAttribute('aria-expanded')
    const lines = [...root.querySelectorAll<HTMLElement>('[data-line]')]
    const at = lines.indexOf(line)
    let to: HTMLElement | undefined
    switch (e.key) {
      case 'ArrowDown': to = nextLine(lines, at + 1, 1); break
      case 'ArrowUp': to = nextLine(lines, at - 1, -1); break
      case 'Home': to = nextLine(lines, 0, 1); break
      case 'End': to = nextLine(lines, lines.length - 1, -1); break
      case 'ArrowRight':
        if (open === 'false') line.click()
        else if (open === 'true') to = nextLine(lines, at + 1, 1)
        break
      case 'ArrowLeft':
        if (open === 'true') line.click()
        else to = upOf(line, lines)
        break
      default: return
    }
    e.preventDefault()
    if (!to || to === line) return
    to.focus({ preventScroll: true })
    to.scrollIntoView({ block: 'nearest' })
  }
  root.addEventListener('keydown', onKey)
  return { dispose: () => { root.removeEventListener('keydown', onKey) } }
}
