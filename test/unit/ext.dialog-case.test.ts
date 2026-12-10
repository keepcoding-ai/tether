// Claude 2.1.341 writes its dialog footers in lower case ("enter to confirm · esc to cancel"): every fragment match of a dialog ignores case.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { hasAll as hasAllClaude, TRUST_DIALOG as TRUST_CLAUDE } from '../../extensions/conductor-claude/screen.ts'
import { hasAll as hasAllSoul, readSoulScreen, TRUST_DIALOG as TRUST_SOUL } from '../../extensions/conductor-soul/screen.ts'

const TRUST_LOWER = [
  'quick safety check',
  '',
  '❯ yes, i trust this folder',
  '  no, exit',
  '',
  'enter to confirm · esc to cancel',
]

describe('dialogs do Claude sem diferenciar maiúsculas', () => {
  test('conductor-claude: o diálogo de confiança em minúsculas é reconhecido', () => {
    assert.equal(hasAllClaude(TRUST_LOWER, TRUST_CLAUDE), true)
    assert.equal(hasAllClaude(['enter to confirm'], TRUST_CLAUDE), false)
  })
  test('conductor-soul: o diálogo de confiança em minúsculas é reconhecido', () => {
    assert.equal(hasAllSoul(TRUST_LOWER, TRUST_SOUL), true)
    const s = readSoulScreen(TRUST_LOWER)
    assert.equal(s.kind, 'dialog')
  })
})
