// Subject: `panes.beginDragOf`. Hook in `window.__tether.ext['door-probe']`: `dragOfRow(options)` puts one draggable row on the
// page (`#drag-of-row`), as a list's row would be, whose dragstart asks for the drag of the pane those options open.
import type { TetherUi } from '../../../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../../../app/shared/vscode-lifecycle.ts'

type Options = Parameters<TetherUi['panes']['beginDragOf']>[0]

export function dragOf(ui: TetherUi): IDisposable[] {
  let row: HTMLElement | undefined
  ui.test.expose('dragOfRow', (options: Options) => {
    row?.remove()
    row = document.createElement('div')
    row.id = 'drag-of-row'
    row.draggable = true
    row.textContent = options.id
    Object.assign(row.style, { position: 'fixed', left: '0', bottom: '0', width: '160px', height: '20px', zIndex: '99999', background: 'gray' })
    row.addEventListener('dragstart', ev => { if (!ui.panes.beginDragOf(options, ev)) ev.preventDefault() })
    document.body.append(row)
  })
  return [{ dispose: () => { row?.remove() } }]
}
