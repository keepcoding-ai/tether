import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { showsDevChannels } from '../e2e/startup-dialogs.ts'
import { CHANNEL_DIALOG, CHANNEL_DIALOG_OTHER } from './ronda-dialog.fixture.ts'

const RENDERED = [
  '  WARNING: Loading development channels',
  '  --dangerously-load-development-channels is for local channel development only.',
  '  Channels: server:tether',
  '  ❯ 1. I am using this for local development',
  '    2. Exit',
  '  Enter to confirm · Esc to cancel',
].join('\n')

describe('e2e startup dialogs', () => {
  test('recognizes the development channels warning (rendered and raw)', () => {
    assert.equal(showsDevChannels(RENDERED), true)
    assert.equal(showsDevChannels(CHANNEL_DIALOG), true)
    assert.equal(showsDevChannels(CHANNEL_DIALOG_OTHER), true)
  })
  test('ignores other screens', () => {
    assert.equal(showsDevChannels('Do you trust this folder?'), false)
    assert.equal(showsDevChannels('❯ \n? for shortcuts'), false)
  })
})
