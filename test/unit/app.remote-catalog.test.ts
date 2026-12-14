import assert from 'node:assert/strict'
import { test } from 'node:test'
import { remoteCatalog } from '../../app/shared/remote-catalog.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import type { ExtensionManifest, PaneTypeContribution } from '../../extensions/types.ts'

const pane = (id: string, remote: PaneTypeContribution['remote']): PaneTypeContribution =>
  ({ id, idPrefix: `${id}:`, component: id, tabComponent: `${id}-tab`, remote, optionsOf: p => ({ id: p.id, component: id }) })

const B: ExtensionManifest = {
  id: 'b', version: '1.0.0', displayName: 'B', hosts: ['renderer'],
  contributes: { remote: [{ id: 'room', use: 'chat', title: 'Sala', icon: 'chats-circle' }], paneTypes: [pane('z', 'item'), pane('a', 'pc-only')] },
}
const A: ExtensionManifest = { id: 'a', version: '1.0.0', displayName: 'A', hosts: ['daemon'], contributes: { remote: [{ id: 'a', use: 'direct', title: 'A' }] } }
const NONE: ExtensionManifest = { id: 'c', version: '1.0.0', displayName: 'C', hosts: ['main'] }

test('remoteCatalog lists pane types and features, by extension, pane types first, then id', () => {
  assert.deepEqual(remoteCatalog([B, NONE, A]), [
    { extension: 'a', kind: 'feature', id: 'a', use: 'direct', title: 'A' },
    { extension: 'b', kind: 'paneType', id: 'a', use: 'pc-only' },
    { extension: 'b', kind: 'paneType', id: 'z', use: 'item' },
    { extension: 'b', kind: 'feature', id: 'room', use: 'chat', title: 'Sala', icon: 'chats-circle' },
  ])
})

test('remoteCatalog does not depend on the order of the manifests', () => {
  assert.deepEqual(remoteCatalog([A, B, NONE]), remoteCatalog([NONE, B, A]))
  assert.deepEqual(remoteCatalog([]), [])
})

test("the real catalog: engines are 'direct', rooms 'chat'", () => {
  const all = remoteCatalog(manifests)
  const use = (extension: string, id: string): string | undefined => all.find(e => e.extension === extension && e.id === id)?.use
  assert.equal(use('claude', 'claude'), 'direct')
  assert.equal(use('channels', 'broadcast'), 'chat')
  assert.equal(use('note', 'note'), 'item')
  assert.equal(use('browser', 'web'), 'pc-only')
  // The replace preview of a search is a transient tool of the PC: it never reaches "Itens".
  assert.equal(use('search', 'search.replace-preview'), 'pc-only')
})

test('a pane type that reaches the remote app carries its remote title and icon into the catalog', () => {
  const fake: ExtensionManifest = {
    id: 'fake', version: '1.0.0', displayName: 'Fake', hosts: ['renderer'],
    contributes: { paneTypes: [{ ...pane('thing', 'item'), remoteTitle: 'Coisas', remoteIcon: 'cube' }] },
  }
  assert.deepEqual(remoteCatalog([fake]), [{ extension: 'fake', kind: 'paneType', id: 'thing', use: 'item', title: 'Coisas', icon: 'cube' }])
})

test("the real catalog: every 'item' and 'chat' pane type has a title and an icon", () => {
  const all = remoteCatalog(manifests).filter(e => e.kind === 'paneType' && (e.use === 'item' || e.use === 'chat'))
  assert.ok(all.length > 0)
  for (const e of all) assert.ok(e.title && e.icon, `${e.extension}/${e.id} sem título ou ícone`)
  const of = (extension: string, id: string) => all.find(e => e.extension === extension && e.id === id)
  assert.deepEqual([of('issues', 'issues-issue')?.title, of('issues', 'issues-issue')?.icon], ['Issues', 'clipboard-text'])
  assert.deepEqual([of('efforts', 'efforts-workbench')?.title, of('channels', 'channel')?.use], ['Painel de frentes', 'chat'])
})
