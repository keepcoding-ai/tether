import { test } from 'node:test'
import assert from 'node:assert/strict'
import { windowsBuildNumber, windowsPtyFor } from '../../app/shared/windows-pty.ts'

test('the build is the third field of os.release()', () => {
  assert.equal(windowsBuildNumber('10.0.26300'), 26300)
  assert.equal(windowsBuildNumber('10.0.19045'), 19045)
})

test('an unreadable release has no build', () => {
  for (const r of ['', '10.0', '10.0.x', '10.0.0', '10.0.-5']) assert.equal(windowsBuildNumber(r), null, r)
})

test('Windows gets conpty with the real build; other hosts get nothing', () => {
  assert.deepEqual(windowsPtyFor('win32', '10.0.26300'), { backend: 'conpty', buildNumber: 26300 })
  assert.equal(windowsPtyFor('darwin', '23.4.0'), null)
  assert.equal(windowsPtyFor('linux', '6.8.0'), null)
  assert.equal(windowsPtyFor('win32', 'garbage'), null)
})
