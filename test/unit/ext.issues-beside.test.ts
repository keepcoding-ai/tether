import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openChannelBeside, type BesideDoors } from '../../extensions/issues/renderer/beside.ts'

function fake(panes: string[], channels: Array<{ id: string; name: string; closed?: boolean }>) {
  const revealed: string[] = []
  const opened: Array<{ pane: { id: string; title: string; channelId: string }; from: string }> = []
  const doors: BesideDoors = {
    find: (id) => panes.includes(id),
    reveal: (id) => { revealed.push(id) },
    open: (pane, from) => { opened.push({ pane, from }); panes.push(pane.id) },
    channels: () => channels,
    paneId: (c) => `channel:${c}`,
  }
  return { doors, revealed, opened }
}

const rooms = [{ id: 'c1', name: 'geral' }, { id: 'c2', name: 'velho', closed: true }]

test('channel already open (other pane or other desk): revealed, nothing opens, twice', () => {
  const t = fake(['issue:1', 'channel:c1'], rooms)
  openChannelBeside(t.doors, 'c1', 'issue:1')
  openChannelBeside(t.doors, 'c1', 'issue:1')
  assert.deepEqual(t.revealed, ['channel:c1', 'channel:c1'])
  assert.equal(t.opened.length, 0)
})

test('channel on another desk: find sees it, so it is revealed', () => {
  const t = fake(['channel:c1'], rooms)
  openChannelBeside(t.doors, 'c1', 'issue:1')
  assert.deepEqual(t.revealed, ['channel:c1'])
  assert.equal(t.opened.length, 0)
})

test('channel not open: opens one pane beside the issue', () => {
  const t = fake(['issue:1'], rooms)
  openChannelBeside(t.doors, 'c1', 'issue:1')
  openChannelBeside(t.doors, 'c1', 'issue:1')
  assert.equal(t.revealed.length, 1)
  assert.deepEqual(t.opened, [{ pane: { id: 'channel:c1', title: '#geral', channelId: 'c1' }, from: 'issue:1' }])
})

test('missing channel, closed channel, closed issue tab: nothing happens', () => {
  const t = fake(['issue:1'], rooms)
  openChannelBeside(t.doors, 'zzz', 'issue:1')
  openChannelBeside(t.doors, 'c2', 'issue:1')
  openChannelBeside(t.doors, 'c1', 'issue:gone')
  assert.equal(t.revealed.length, 0)
  assert.equal(t.opened.length, 0)
})
