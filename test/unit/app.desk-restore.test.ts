// Desk (app/renderer/desk.ts) while a saved layout is being restored: the gridview registers every frame before it
// initializes the first one, so a pane restored in one frame can look itself up while a later frame has no dockview yet.
// desk.ts pulls the icons (.svg), so it is bundled in memory with the app build's loader. No DOM: the real methods run
// over a Desk that skips its constructor and has stand-in frames.
import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

type FakeFrame = { dock?: { getPanel(id: string): { id: string } | undefined } }
type DeskLike = { getPanel(id: string): { id: string } | undefined }

let proto: object

before(async () => {
  const out = await build({
    entryPoints: [fileURLToPath(new URL('../../app/renderer/desk.ts', import.meta.url))],
    bundle: true, write: false, platform: 'browser', format: 'esm', loader: { '.svg': 'text' }, logLevel: 'silent',
  })
  const url = `data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.contents).toString('base64')}`
  proto = ((await import(url)) as { Desk: { prototype: object } }).Desk.prototype
})

const deskWith = (frames: Record<string, FakeFrame>): DeskLike =>
  Object.assign(Object.create(proto) as DeskLike, { frames: new Map(Object.entries(frames)) })
const frameWith = (...ids: string[]): FakeFrame => ({ dock: { getPanel: id => (ids.includes(id) ? { id } : undefined) } })

describe('Desk.getPanel during a restore', () => {
  test('a pane not added yet, with a later frame still without its dockview: not found, no throw', () => {
    assert.equal(deskWith({ 'frame-1': frameWith('a'), 'frame-2': {} }).getPanel('b'), undefined)
  })

  test('a frame without its dockview does not hide a pane of another frame, before or after it', () => {
    assert.equal(deskWith({ 'frame-1': {}, 'frame-2': frameWith('a') }).getPanel('a')?.id, 'a')
    assert.equal(deskWith({ 'frame-1': frameWith('a'), 'frame-2': {} }).getPanel('a')?.id, 'a')
  })
})
