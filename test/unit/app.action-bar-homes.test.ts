// A bar's pin drawn elsewhere in its header (ActionBarOptions.homes): same rows, same marks, another place. The fake DOM has no
// layout, so what is proven is where each button is built, what a press runs and that a refresh leaves one button, not two.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { doc, FNode } from './issues-pane-rig.ts'
import type { ContextMenuEntry } from '../../app/renderer/ext-api.ts'

Object.assign(globalThis, { HTMLElement: FNode, window: { tether: { onUi: () => {}, getUi: () => new Promise(() => {}) } } })
const { createActionBar } = await import('../../app/renderer/action-bar.ts')

const ids = (e: FNode): (string | undefined)[] => e.querySelectorAll('button').map((b) => b.dataset.id).filter((x) => x !== undefined)

test('a pin with a home is built there, in no other place, and takes the focus back after a refresh', () => {
  const ran: string[] = []
  let pinned = true
  const rows = (): ContextMenuEntry[] => [
    { id: 't.link', icon: 'link-simple', label: 'Copiar link', ...(pinned ? { pin: 'icon' as const } : {}), run: () => { ran.push('link') } },
    { id: 't.peek', icon: 'eye', label: 'Espiar', pin: 'icon', run: () => { ran.push('peek') } },
  ]
  const home = new FNode('span')
  const bar = createActionBar({ entries: rows, label: 'Teste', surface: 'test-homes', homes: { 't.link': home as never }, openMenu: () => {} })
  const el = bar.element as unknown as FNode
  assert.deepEqual(ids(home), ['t.link'])
  assert.deepEqual(ids(el), ['t.peek'], 'the bar itself does not repeat it')
  home.querySelector('button')!.fire('click', { stopPropagation: () => {} })
  assert.deepEqual(ran, ['link'])

  home.querySelector('button')!.focus()
  bar.refresh()
  assert.deepEqual(ids(home), ['t.link'])
  assert.ok(doc.activeElement === home.querySelector('button'), 'the new button has the focus the old one had')

  pinned = false
  bar.refresh()
  assert.deepEqual(ids(home), [], 'unpinned, it leaves the home')
  bar.dispose()
})
