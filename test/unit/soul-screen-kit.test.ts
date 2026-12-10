// The Soul's screens (sonda of 2026-12-09, e4s run 21-51) through the matchers the Soul e2e tests wait on. No Electron, no daemon, no Soul.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { compactedShown, entryNoticeShown, nothingToCompactShown } from '../e2e/soul-screen-kit.ts'

const BOX = ['╭' + '─'.repeat(118) + '╮', '│ ❯' + ' '.repeat(115) + '│', '╰' + '─'.repeat(118) + '╯']
const channelScreen = (from: string): string => ['', ` ▌ Channel tether · room bancada · from ${from}`, '', '   ∴ Thinking (ctrl+o to expand)', '', ' ● channels_say', ' ▪ connected', ...BOX].join('\n')

describe('entryNoticeShown', () => {
  test('the Soul draws the channel notice as a line without the body: found', () => {
    assert.equal(entryNoticeShown(channelScreen('tether'), 'bancada'), true)
  })
  test('the line of another room, or of a colleague, is not the entry notice', () => {
    assert.equal(entryNoticeShown(channelScreen('tether').replace('room bancada', 'room outra'), 'bancada'), false)
    assert.equal(entryNoticeShown(channelScreen('claude · conferente'), 'bancada'), false)
  })
  test('the terminal road types the words of the notice, wrapped by the width: found', () => {
    const typed = ' ▌ você entrou em #banc\nada como «soul · bancada» · members: x'
    assert.equal(entryNoticeShown(typed, 'bancada'), true)
  })
  test('a plain idle screen has no notice', () => {
    assert.equal(entryNoticeShown([' ▌ soul v0.1.188', ' ▪ connected', ...BOX].join('\n'), 'bancada'), false)
  })
})

describe('compactedShown', () => {
  test('the Soul line after /compact', () => assert.equal(compactedShown(' ✻ Conversation compacted (ctrl+o for history)'), true))
  test('the engine line', () => assert.equal(compactedShown(' Compacted (ctrl+o to see full summary)'), true))
  test('an idle screen is not a compaction', () => assert.equal(compactedShown(' ● OK-UM\n ▪ connected'), false))
})

describe('nothingToCompactShown', () => {
  test('the refusal of a short conversation', () => assert.equal(nothingToCompactShown(' Error: Nothing to compact: the whole conversation fits in the raw part preserve-raw keeps, so nothing was summarized.'), true))
  test('wrapped by the width', () => assert.equal(nothingToCompactShown(' Error: Nothing to\n  compact: the whole'), true))
  test('a finished compaction is not it', () => assert.equal(nothingToCompactShown(' Compacted (ctrl+o to see full summary)'), false))
})
