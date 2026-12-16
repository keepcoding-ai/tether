import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MIN_NODE_MAJOR, pathWithBundledNode } from '../../app/main/bundled-node.ts'
import { MIN_NODE_MAJOR as DOCTOR_MIN } from '../../src/doctor.ts'

const DIR = 'C:\\app\\resources\\node'
const PATH = 'C:\\Windows;C:\\nodejs'
const run = (path: string, version: string | undefined): string => pathWithBundledNode(path, DIR, version, ';')

test('a Node 24 or newer on PATH keeps the PATH as it is', () => {
  assert.equal(run(PATH, 'v24.0.0\n'), PATH)
  assert.equal(run(PATH, 'v26.1.0'), PATH)
})

test('no node, an old one or one that did not answer: the bundled folder goes in front', () => {
  for (const version of [undefined, 'v22.19.0', '', 'garbage']) assert.equal(run(PATH, version), `${DIR};${PATH}`)
  assert.equal(run('', undefined), DIR)
})

test('the bundled folder already on PATH moves to the front, once', () => {
  assert.equal(run(`C:\\old;${DIR}`, 'v18.0.0'), `${DIR};C:\\old`)
})

test('the minimum is the one the doctor requires', () => assert.equal(MIN_NODE_MAJOR, DOCTOR_MIN))
