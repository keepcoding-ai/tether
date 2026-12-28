// What a pane with a terminal shows away from the PC (app/renderer/afar-face.ts).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { faceAfar, SHELL_FACE, shellFace } from '../../app/renderer/afar-face.ts'
import type { PaneFace } from '../../app/renderer/ext-api.ts'

const view = { focus: () => {}, dispose: () => {} }
const face = (stands?: (id: string) => boolean): { face: PaneFace } => ({ face: { mount: () => view, ...(stands ? { standsForTerminal: stands } : {}) } })

test('an agent shows the face that stands for its terminal, a shell the quiet word', () => {
  const faces = new Map([[SHELL_FACE, { face: shellFace }], ['plain', face()], ['direct', face(id => id === 'agent')], ['later', face(() => true)]])
  assert.equal(faceAfar('agent', faces), 'direct')
  faces.delete('later')
  assert.equal(faceAfar('shell', faces), SHELL_FACE)
  assert.equal(faceAfar('shell', []), SHELL_FACE)
})

test('a face that breaks while asked stands for nothing', () => {
  const error = console.error
  console.error = () => {}
  try { assert.equal(faceAfar('x', [['broken', face(() => { throw new Error('no') })]]), SHELL_FACE) } finally { console.error = error }
})
