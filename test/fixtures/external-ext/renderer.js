// The window side: a pad with one line from main (the bus) and one from tetherd (the extension's own request).
import { line } from './lib/line.js'

globalThis.__externalProbeLoaded = true

/** @param {any} ui TetherUi */
export function activate(ui) {
  return [
    ui.commands.registerCommand('external-probe.show', () => ui.pads.open('external-probe.pad')),
    ui.pads.register({
      id: 'external-probe.pad',
      create: () => {
        const element = document.createElement('div')
        element.className = 'external-probe'
        const main = element.appendChild(line('main'))
        const daemon = element.appendChild(line('daemon'))
        const ask = () => {
          ui.daemon.request('hello', { from: 'renderer' }).then(
            text => { retry.succeeded(); daemon.textContent = String(text) },
            error => { if (!retry.failed(error)) daemon.textContent = `erro: ${error.message}` },
          )
        }
        const retry = ui.daemon.retrier(ask)
        ui.ipc().invoke('hello').then(text => { main.textContent = String(text) }, error => { main.textContent = `erro: ${error.message}` })
        ask()
        return { element, focus: () => {}, dispose: () => retry.dispose() }
      },
    }),
  ]
}
