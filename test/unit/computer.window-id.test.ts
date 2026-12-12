// The window id of the computer use is `window`; journals written when it was `hwnd` still read (journal.ts).
// The request side (the alias for `hwnd`, `platform` of ComputerDisplays) is in computer.server.test.ts.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { ComputerJournal, logDirOf, logFileOf } from '../../extensions/computer/journal.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

describe('computer journal: lines written with the old `hwnd` name', () => {
  const homes: string[] = []
  after(() => { for (const h of homes) removeHome(h) })

  test('read as they are: arguments and results keep their words, nothing is rejected', async () => {
    const h = tempHome()
    homes.push(h)
    mkdirSync(logDirOf(h), { recursive: true })
    const old = { at: 1000, tool: 'ComputerKey', args: { keys: 'alt+f4', hwnd: 4242 }, ok: true, result: '{"pressed":"alt+f4","foreground":{"hwnd":4242,"title":"Notepad"}}', ms: 5, control: 'agent' }
    const now = { at: 2000, tool: 'ComputerFocus', args: { window: 4242 }, ok: true, result: '{"window":4242,"foreground":true}', ms: 4, control: 'agent' }
    writeFileSync(logFileOf(h, 'A'), `${JSON.stringify(old)}\n${JSON.stringify(now)}\n`)
    const page = await new ComputerJournal({ home: h, io: fsIo }).read('A')
    assert.equal(page.total, 2)
    assert.deepEqual(page.entries.map(e => e.at), [2000, 1000])
    assert.deepEqual(page.entries[1]!.args, { keys: 'alt+f4', hwnd: 4242 })
    assert.match(page.entries[1]!.result, /"hwnd":4242/)
  })
})
