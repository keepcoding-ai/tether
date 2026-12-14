// @ts-check
// The window side: a pad made of the tether's own pieces (`ui.kit`: an icon, the select, the action bar), with one line from main
// (the bus) and one from tetherd (the extension's own request). Nothing of the tether is imported: all it gives is `ui`.
import { line } from './lib/line.js'

/**
 * The types, for the editor alone. An extension in a folder of its own keeps tether-ext.d.ts beside it and writes './tether-ext'.
 * @typedef {import('../../../extensions/skills/library/tether-dev/references/api/tether-ext').TetherUi} TetherUi
 * @typedef {import('../../../extensions/skills/library/tether-dev/references/api/tether-ext').PadView} PadView
 * @typedef {import('../../../extensions/skills/library/tether-dev/references/api/tether-ext').UiIpc<{ invoke: { hello(): string } }>} Ipc
 */

Object.assign(globalThis, { __externalProbeLoaded: true })

/**
 * @param {TetherUi} ui
 * @returns {PadView}
 */
function createView(ui) {
  const element = document.createElement('div')
  element.className = 'external-probe'
  const head = element.appendChild(document.createElement('div'))
  head.className = 'external-probe-head'
  const main = element.appendChild(line('main'))
  const daemon = element.appendChild(line('daemon'))

  const ask = () => {
    ui.daemon.request('hello', { from: who.value }).then(
      text => { retry.succeeded(); daemon.textContent = String(text) },
      error => { if (!retry.failed(error)) daemon.textContent = `erro: ${error.message}` },
    )
  }
  const retry = ui.daemon.retrier(ask)
  const who = ui.kit.select({
    label: 'Quem pergunta',
    value: 'renderer',
    rows: [{ value: 'renderer', label: 'A janela' }, { value: 'pessoa', label: 'A pessoa' }],
    onChange: ask,
  })
  const bar = ui.kit.actionBar({
    menu: 'pad',
    label: 'Ações da sonda',
    entries: () => [
      { id: 'external-probe.ask', icon: 'arrow-clockwise', label: 'Perguntar de novo', pin: 'primary', run: ask },
      { id: 'external-probe.clear', icon: 'broom', label: 'Limpar a resposta', run: () => { daemon.textContent = '' } },
    ],
  })
  head.append(ui.kit.icon('puzzle-piece'), who.element, bar.element)

  /** @type {Ipc} */
  const ipc = ui.ipc()
  ipc.invoke('hello').then(text => { main.textContent = text }, error => { main.textContent = `erro: ${error.message}` })
  ask()
  return {
    element,
    focus: () => who.focus(),
    dispose: () => { retry.dispose(); bar.dispose() },
  }
}

/** @param {TetherUi} ui */
export function activate(ui) {
  return [
    ui.commands.registerCommand('external-probe.show', () => ui.pads.open('external-probe.pad')),
    ui.pads.register({ id: 'external-probe.pad', create: () => createView(ui) }),
  ]
}
