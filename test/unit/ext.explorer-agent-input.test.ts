// The explorer's commands with an input (an agent's), over main's own create and rename in a folder of the test; without one, the
// person's box in the pad.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import { withInput } from '../../extensions/command-input.ts'
import { explorerActs } from '../../extensions/explorer/agent-acts.ts'
import { createEntry, guardPath, guardWrite, renameEntry } from '../../extensions/explorer/main.ts'
import { manifest } from '../../extensions/explorer/manifest.ts'
import { assertDeclared, failureOf, resultOf, windowOf } from './window-commands.ts'

const ACTS = ['reveal', 'open-folder', 'new-file', 'new-folder', 'rename', 'delete', 'new-pane'] as const

function setup(choice = 'keep', tree = true) {
  const base = mkdtempSync(join(tmpdir(), 'tether-xp-act-'))
  const root = join(base, 'root')
  const other = join(base, 'other')
  mkdirSync(root); mkdirSync(other)
  writeFileSync(join(root, 'a.txt'), 'a')
  writeFileSync(join(root, 'taken.txt'), 'taken')
  const w = windowOf(manifest)
  const did: unknown[][] = []
  const boxes: string[] = []
  const projects = [root]
  let roots: string[] = []
  const ipc = {
    send: (_c: string, list: string[]) => { roots = list },
    invoke: async (channel: string, a: string, b: string): Promise<unknown> => {
      if (channel === 'create') return createEntry(roots, a, b)
      if (channel === 'rename') return renameEntry(roots, a, b)
      if (channel === 'stat') { const ok = await guardPath(roots, a); return { kind: !ok || !existsSync(ok) ? 'missing' : ok.endsWith('.txt') ? 'file' : 'dir' } }
      const ok = await guardWrite(roots, a, true)
      if (!ok) return { ok: false, message: 'fora' }
      did.push(['trash', ok])
      return { ok: true }
    },
  }
  const ui = {
    workspace: { folderOf: (p: string) => { const path = projects.find(x => p.startsWith(x)); return path && { path } }, folders: () => projects.map(path => ({ path })), open: (p: string) => { projects.push(p); did.push(['open', p]) } },
    folders: { remember: (p: string) => { did.push(['remember', p]) } }, files: { didRename: (from: string, to: string) => { did.push(['didRename', from, to]) } },
    dialogs: { ask: async (d: { situation: string; remember?: unknown }) => { boxes.push(d.situation); assert.equal(d.remember, undefined); return { choice } } },
    create: { slot: async (spec: { deskId: string }) => { if (spec.deskId !== 'd1') return { error: 'Essa mesa não existe mais.' }; did.push(['slot', spec]); return { paneId: 's1', deskId: spec.deskId } } },
  } as unknown as TetherUi
  const acts = explorerActs(ui, ipc as never, path => (tree ? (did.push(['reveal', path]), Promise.resolve(existsSync(path))) : undefined))
  for (const id of ACTS) w.commands.registerCommand(`explorer.${id}`, withInput(acts[id], () => { boxes.push(id) }))
  const rootsNow = (): string[] => roots
  return { ...w, root, other, did, boxes, rootsNow }
}

test('without an input each one is the person\'s box; each declares its input and is of the house', () => {
  const s = setup()
  for (const id of ACTS) {
    assertDeclared(s.info(`explorer.${id}`), id === 'new-pane' ? { desk: 'desk' } : undefined, 'house')
    s.person(`explorer.${id}`)
  }
  assert.deepEqual([s.boxes, s.did], [[...ACTS], []])
})

test('every command of the explorer is of the house: they act on the disk and on the person\'s projects', () => {
  for (const c of manifest.contributes!.commands!) assert.equal(c.scope, 'house', c.command)
})

test('explorer.reveal: selects the file in the tree and opens nothing; what no project or no tree holds is refused', async () => {
  const s = setup()
  const path = join(s.root, 'a.txt')
  assert.deepEqual(resultOf(await s.agent('explorer.reveal', { path })), { path, project: s.root })
  assert.deepEqual([s.did, s.boxes], [[['reveal', path]], []])
  assert.match(failureOf(await s.agent('explorer.reveal', { path: join(s.other, 'x') })), /no open project/)
  assert.match(failureOf(await s.agent('explorer.reveal', { path: join(s.root, 'nope') })), /no row/)
  const closed = setup('keep', false)
  assert.match(failureOf(await closed.agent('explorer.reveal', { path: join(closed.root, 'a.txt') })), /not opened the explorer/)
  s.person('explorer.reveal', path)
  assert.deepEqual(s.boxes, ['reveal'], 'a menu names the file with a text, and goes the person\'s way')
})

test('explorer.open-folder: opens and remembers; a folder that does not exist leaves nothing open', async () => {
  const s = setup()
  assert.deepEqual(resultOf(await s.agent('explorer.open-folder', { path: s.other })), { opened: s.other })
  assert.deepEqual([s.did, s.boxes], [[['open', s.other], ['remember', s.other]], []])
  const nope = join(s.other, 'nope')
  assert.match(failureOf(await s.agent('explorer.open-folder', { path: nope })), /there is no folder/)
  assert.deepEqual([s.did.length, s.rootsNow()], [2, [s.root, s.other]])
})

test('explorer.new-file and new-folder: inside a project, never over what exists', async () => {
  const s = setup()
  const file = join(s.root, 'sub', 'b.txt')
  assert.deepEqual(resultOf(await s.agent('explorer.new-file', { path: file })), { created: file })
  resultOf(await s.agent('explorer.new-folder', { path: join(s.root, 'dir') }))
  assert.ok(existsSync(file) && existsSync(join(s.root, 'dir')))
  for (const id of ['explorer.new-file', 'explorer.new-folder']) {
    failureOf(await s.agent(id, { path: join(s.root, 'taken.txt') }))
    failureOf(await s.agent(id, { path: join(s.other, 'x') }))
  }
  assert.equal(readFileSync(join(s.root, 'taken.txt'), 'utf8'), 'taken')
  assert.equal(existsSync(join(s.other, 'x')), false)
  assert.deepEqual(s.boxes, [])
})

test('explorer.rename: in the same folder, the editors told; a taken name, a path for a name and an unknown file are refused', async () => {
  const s = setup()
  const from = join(s.root, 'a.txt'), to = join(s.root, 'c.txt')
  assert.deepEqual(resultOf(await s.agent('explorer.rename', { path: from, name: 'c.txt' })), { renamed: to, was: from })
  assert.deepEqual(s.did, [['didRename', from, to]])
  failureOf(await s.agent('explorer.rename', { path: to, name: 'taken.txt' }))
  failureOf(await s.agent('explorer.rename', { path: to, name: 'sub/c.txt' }))
  failureOf(await s.agent('explorer.rename', { path: join(s.root, 'nope.txt'), name: 'd.txt' }))
  assert.ok(existsSync(to))
  assert.deepEqual([s.did.length, s.boxes], [1, []])
})

test('explorer.delete: the system\'s trash; without `confirmed` the person is asked; an unknown file and a project are refused', async () => {
  const s = setup()
  const path = join(s.root, 'a.txt')
  assert.deepEqual(resultOf(await s.agent('explorer.delete', { path, confirmed: true })), { path, trashed: true })
  assert.deepEqual([s.did, s.boxes], [[['trash', path]], []])
  assert.deepEqual(resultOf(await s.agent('explorer.delete', { path })), { path, trashed: false })
  assert.deepEqual([s.did.length, s.boxes], [1, ['explorer.delete']])
  assert.match(failureOf(await s.agent('explorer.delete', { path: join(s.root, 'nope.txt'), confirmed: true })), /no file or folder/)
  assert.match(failureOf(await s.agent('explorer.delete', { path: s.other, confirmed: true })), /no file or folder/)
  failureOf(await s.agent('explorer.delete', { path: s.root, confirmed: true }))
  const yes = setup('trash')
  assert.deepEqual(resultOf(await yes.agent('explorer.delete', { path: join(yes.root, 'a.txt') })), { path: join(yes.root, 'a.txt'), trashed: true })
})

test('explorer.new-pane: born on the desk named; an unknown folder or desk is refused', async () => {
  const s = setup()
  assert.deepEqual(resultOf(await s.agent('explorer.new-pane', { folder: s.other, desk: 'd1', kind: 'shell', name: 'x' })), { pane: 's1', desk: 'd1', folder: s.other })
  assert.deepEqual(s.did, [['slot', { deskId: 'd1', kind: 'shell', cwd: s.other, name: 'x', call: 'c' }]])
  assert.match(failureOf(await s.agent('explorer.new-pane', { folder: join(s.other, 'nope'), desk: 'd1', kind: 'shell' })), /no folder/)
  assert.match(failureOf(await s.agent('explorer.new-pane', { folder: s.other, desk: 'd9', kind: 'shell' })), /mesa/)
  assert.deepEqual(s.boxes, [])
})
