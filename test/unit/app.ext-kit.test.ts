// `TetherUi.kit` (app/renderer/ext-kit.ts): the very pieces the app uses, the bar tied to the extension that asks for it; and the
// example extension from outside (test/fixtures/external-ext) drawing its pad with them. The fake DOM has no layout.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { FNode } from './issues-pane-rig.ts'
import type { ContextMenuEntry, ContextMenuRow, ContextMenuSurface, PadView, TetherUi } from '../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'

Object.assign(FNode.prototype, { appendChild(this: FNode, n: FNode) { this.append(n); return n } })
Object.assign(globalThis, { HTMLElement: FNode, window: { tether: { onUi: () => {}, getUi: () => new Promise(() => {}) } } })
const { createKit } = await import('../../app/renderer/ext-kit.ts')
const icons = await import('../../app/renderer/icons.ts')
const { createSelect } = await import('../../app/renderer/select-button.ts')
const { sumWork } = await import('../../app/renderer/pane-work.ts')

const fake = (e: unknown): FNode => e as FNode
const pinned = (bar: { element: HTMLElement }): (string | undefined)[] => fake(bar.element).querySelectorAll('button').map(b => b.dataset.id).filter(Boolean)

function rig() {
  const opened: { rows: readonly ContextMenuRow[]; menu: ContextMenuSurface | undefined }[] = []
  const owned: IDisposable[] = []
  const kit = createKit({ id: 'sonda', name: 'Sonda' }, (_x, _y, rows, _opener, menu) => { opened.push({ rows, menu }) }, d => { owned.push(d); return d })
  return { kit, opened, owned }
}

describe('the kit', () => {
  test('its pieces are the app\'s own functions, not copies', () => {
    const { kit } = rig()
    assert.equal(kit.icon, icons.icon)
    assert.equal(kit.setIcon, icons.setIcon)
    assert.equal(kit.select, createSelect)
    assert.equal(kit.sumWork, sumWork)
    let undone = 0
    const d = kit.disposable(() => { undone++ })
    d.dispose(); d.dispose()
    assert.equal(undone, 1)
  })

  test('a bar shows the rows with a pin, and its "⋮" opens all of them on the extension\'s own surface', () => {
    const { kit, opened, owned } = rig()
    const ran: string[] = []
    const rows = (): ContextMenuEntry[] => [
      { id: 'sonda.start', icon: 'play', label: 'Começar', pin: 'primary', run: () => { ran.push('start') } },
      { id: 'sonda.clear', icon: 'broom', label: 'Limpar', run: () => {} },
    ]
    const bar = kit.actionBar({ menu: 'card', label: 'Ações', entries: rows })
    assert.deepEqual(pinned(bar), ['sonda.start'])
    const buttons = fake(bar.element).querySelectorAll('button')
    buttons[0]!.fire('click', { stopPropagation: () => {} })
    buttons.at(-1)!.fire('click', { stopPropagation: () => {} })
    assert.deepEqual(ran, ['start'])
    assert.deepEqual(opened.map(o => [o.rows.length, o.menu]), [[2, { menu: 'card', label: 'Sonda: menu', strip: false, preset: true }]])
    assert.equal(owned.length, 1, 'the bar goes with the extension')
    bar.dispose()
    assert.throws(() => kit.actionBar({ label: 'Ações', entries: rows } as never), /falta o nome da barra/)
  })

  test('a row without an id has the same one in the bar and in the menu', () => {
    const { kit, opened } = rig()
    const bar = kit.actionBar({ menu: 'card', menuLabel: 'Sonda: cartão', label: 'Ações', entries: () => [{ icon: 'play', label: 'Começar já', pin: 'icon', run: () => {} }] })
    assert.deepEqual(pinned(bar), ['sonda.comecar-ja'])
    fake(bar.element).querySelectorAll('button').at(-1)!.fire('click', { stopPropagation: () => {} })
    assert.equal((opened[0]!.rows[0] as { id?: string }).id, 'sonda.comecar-ja')
    assert.equal(opened[0]!.menu!.label, 'Sonda: cartão')
    bar.dispose()
  })
})

test('the example from outside draws its pad with the kit and asks both its halves', async () => {
  const asked: unknown[] = []
  const pads: { id: string; create(): PadView }[] = []
  const { kit } = rig()
  const none = { dispose: () => {} }
  const ui = {
    kit,
    commands: { registerCommand: () => none },
    pads: { register: (p: never) => { pads.push(p); return none }, open: () => {} },
    ipc: () => ({ invoke: async () => 'olá do app' }),
    daemon: {
      request: async (name: string, args: { from: string }) => { asked.push([name, args]); return `olá do tetherd para ${args.from}` },
      retrier: () => ({ failed: () => false, succeeded: () => {}, dispose: () => {} }),
    },
  } as unknown as TetherUi
  const { activate } = await import(new URL('../fixtures/external-ext/renderer.js', import.meta.url).href) as { activate(ui: TetherUi): IDisposable[] }
  assert.equal(activate(ui).length, 2)
  const view = pads[0]!.create()
  await new Promise(r => setImmediate(r))
  const element = fake(view.element)
  assert.deepEqual(element.querySelectorAll('p').map(p => p.textContent), ['olá do app', 'olá do tetherd para renderer'])
  assert.equal(element.querySelectorAll('.tsel').length, 1)
  element.querySelectorAll('button').find(b => b.dataset.id === 'external-probe.ask')!.fire('click', { stopPropagation: () => {} })
  assert.deepEqual(asked, [['hello', { from: 'renderer' }], ['hello', { from: 'renderer' }]])
  view.dispose()
})
