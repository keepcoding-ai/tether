// The Start Menu self-heal decision (app/shared/shortcut-heal.ts): pure, never touches the real Start Menu.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { isDevElectron, parseScan, planShortcutHeal, type StartMenuLink } from '../../app/shared/shortcut-heal.ts'
import { BRAND } from '../../app/shared/brand.ts'

const P = 'C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\'
const DEV = 'C:\\atrium\\workspace\\tether\\node_modules\\electron\\dist\\electron.exe'
const link = (name: string, target: string, aumid: string | null): StartMenuLink => ({ path: P + name, target, arguments: '', aumid })
const RUNTIME = 'C:\\Users\\u\\AppData\\Local\\tether\\runtime\\electron-45.1.0-cookiefuse\\tether.exe'

describe('planShortcutHeal', () => {
  test('a healthy Start Menu needs nothing', () => {
    const plan = planShortcutHeal({ aumid: BRAND.appId, links: [link('tether.lnk', DEV, BRAND.appId), link('Discord.lnk', 'C:\\d.exe', 'com.squirrel.Discord')] })
    assert.deepEqual(plan.actions, [])
    assert.deepEqual(plan.notes, [])
  })
  test('tether.lnk without the id (or with another one) gets main\'s id back', () => {
    for (const had of [null, 'dev.keepcoding.tether']) {
      const plan = planShortcutHeal({ aumid: BRAND.appId, links: [link('tether.lnk', RUNTIME, had)] })
      assert.deepEqual(plan.actions, [{ kind: 'set', path: P + 'tether.lnk' }])
    }
  })
  test('the id compares case-insensitively', () => {
    assert.deepEqual(planShortcutHeal({ aumid: 'studio.codr.tether', links: [link('tether.lnk', RUNTIME, 'Studio.Codr.Tether')] }).actions, [])
  })
  test('no tether.lnk: nothing is created, only noted', () => {
    const plan = planShortcutHeal({ aumid: BRAND.appId, links: [link('Discord.lnk', 'C:\\d.exe', null)] })
    assert.deepEqual(plan.actions, [])
    assert.equal(plan.notes.length, 1)
  })
  test('Electron.lnk -> node_modules electron.exe with our id: the id is released, never the file', () => {
    const plan = planShortcutHeal({ aumid: BRAND.appId, links: [link('tether.lnk', RUNTIME, BRAND.appId), link('Electron.lnk', DEV, BRAND.appId)] })
    assert.deepEqual(plan.actions, [{ kind: 'release', path: P + 'Electron.lnk', was: BRAND.appId }])
    assert.ok(plan.actions.every(a => a.kind !== ('delete' as string)))
  })
  test('a claimant that is not a dev Electron is only reported', () => {
    const plan = planShortcutHeal({ aumid: BRAND.appId, links: [link('tether.lnk', RUNTIME, BRAND.appId), link('Outro.lnk', 'C:\\Program Files\\Outro\\outro.exe', BRAND.appId)] })
    assert.deepEqual(plan.actions, [])
    assert.equal(plan.notes.length, 1)
  })
  test('a dev Electron shortcut with a different id is left alone', () => {
    assert.deepEqual(planShortcutHeal({ aumid: BRAND.appId, links: [link('tether.lnk', RUNTIME, BRAND.appId), link('Electron.lnk', DEV, 'other')] }).actions, [])
  })
})

describe('isDevElectron', () => {
  test('only node_modules\\electron\\dist\\electron.exe, any slash and case', () => {
    assert.equal(isDevElectron(DEV), true)
    assert.equal(isDevElectron(DEV.replace(/\\/g, '/').toUpperCase()), true)
    assert.equal(isDevElectron(RUNTIME), false)
    assert.equal(isDevElectron('C:\\Program Files\\electron\\electron.exe'), false)
  })
})

describe('parseScan', () => {
  test('reads the scan JSON, skips bad entries, never throws', () => {
    const text = JSON.stringify([{ path: 'a.lnk', target: 't', arguments: '', aumid: 'x' }, { nope: 1 }, null, { path: 'b.lnk' }])
    assert.deepEqual(parseScan(text), [{ path: 'a.lnk', target: 't', arguments: '', aumid: 'x' }, { path: 'b.lnk', target: '', arguments: '', aumid: null }])
    assert.deepEqual(parseScan('not json'), [])
    assert.deepEqual(parseScan('{}'), [])
  })
})
