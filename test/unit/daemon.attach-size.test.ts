// `attach` without cols/rows: a window pane that has not measured its grid yet (mounted out of view after a reload) must
// not impose a size on a live program. Proved on a bench tetherd with a real shell in a PTY (never the person's tether):
// - an attach with cols/rows resizes the PTY to them, and the reply says the size;
// - an attach without them leaves the PTY as it is, and the reply still says the PTY's size (the pane sizes its xterm by it).
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, uniquePipe } from './daemon.helpers.ts'
import { benchHome } from './remoted.helpers.ts'

/** A command that makes the shell print the size its terminal has now, as `<tag>=<cols>x<rows>`. */
const sizeCmd = (tag: string): string => `Write-Output ('${tag}=' + $Host.UI.RawUI.WindowSize.Width + 'x' + $Host.UI.RawUI.WindowSize.Height)\r`

describe('tetherd: attach without a size', () => {
  const home = benchHome('tether-attach-size-')
  const pipe = uniquePipe(home)
  let daemon: Daemon
  let first: Recorder
  let second: Recorder
  let slotId: string

  before(async () => {
    const cwd = join(home, 'work')
    mkdirSync(cwd)
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, log: () => {} })
    first = await Recorder.connect(pipe)
    second = await Recorder.connect(pipe)
    slotId = (await first.client.request({ t: 'create', kind: 'shell', cwd, start: true })).slot!.slotId
  })
  after(async () => {
    first?.close(); second?.close()
    await daemon?.close(); await removeHome(home)
  })

  test('an attach with cols/rows sizes the PTY; one without them keeps it and is told the size', async () => {
    const sized = await first.client.request({ t: 'attach', slotId, cols: 120, rows: 30 })
    assert.deepEqual([sized.cols, sized.rows], [120, 30], 'the reply says the size the attach set')
    first.client.input(slotId, sizeCmd('s1'))
    await first.see(slotId, /s1=120x30/)

    const bare = await second.client.request({ t: 'attach', slotId })
    assert.deepEqual([bare.cols, bare.rows], [120, 30], 'the reply says the PTY size, unchanged')
    second.client.input(slotId, sizeCmd('s2'))
    await second.see(slotId, /s2=120x30/)
  })
})
