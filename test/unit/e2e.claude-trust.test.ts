// The e2e of the Claude conductor expects the trust dialog only where Claude will show it: Claude inherits trust from the
// ancestors of a folder (a `C:/` accepted once by someone silences the dialog for every folder under it, 09/12).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trustedAbove } from '../e2e/claude-trust.ts'

const cfg = (projects: Record<string, boolean>) => ({ projects: Object.fromEntries(Object.entries(projects).map(([k, v]) => [k, { hasTrustDialogAccepted: v }])) })

test('trustedAbove: a trusted ancestor silences the dialog, with slashes of either kind and any letter case on Windows', () => {
  assert.equal(trustedAbove(cfg({ 'C:/': true }), 'C:\\Users\\x\\AppData\\Local\\Temp\\bench'), 'C:/')
  assert.equal(trustedAbove(cfg({ 'C:/Users/x': true }), 'c:/users/x/AppData/Temp/bench'), 'C:/Users/x')
  assert.equal(trustedAbove(cfg({ '/home/u': true }), '/home/u/tmp/bench'), '/home/u')
})

test('trustedAbove: nothing trusted above, a false flag, a sibling or a longer name leave the dialog expected', () => {
  assert.equal(trustedAbove(cfg({ 'C:/': false, 'C:/Users/x': false }), 'C:/Users/x/bench'), undefined)
  assert.equal(trustedAbove(cfg({ 'C:/Users/x/bench2': true, 'C:/Users/x/ben': true }), 'C:/Users/x/bench'), undefined)
  assert.equal(trustedAbove({}, 'C:/Users/x/bench'), undefined)
  assert.equal(trustedAbove(undefined, 'C:/Users/x/bench'), undefined)
})

test('trustedAbove: the folder itself trusted counts', () => {
  assert.equal(trustedAbove(cfg({ 'C:/Users/x/bench': true }), 'C:/Users/x/bench'), 'C:/Users/x/bench')
})
