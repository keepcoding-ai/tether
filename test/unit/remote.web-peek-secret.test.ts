// "Senha" typing straight into the terminal of afar (a physical keyboard, P-2): the keys stay on the device until Enter
// and go in one request; and the hint that the screen reads as a password prompt.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { looksLikeSecretPrompt, PEEK_TEXT, SecretKeys, typeStraightIn } from '../../remote/web/src/peek-rules.ts'

/** A run that records each `type` (one request each, batching aside) and answers `ok`. */
function typist(ok = true): { sent: string[]; type: (b: string) => boolean } {
  const sent: string[] = []
  return { sent, type: b => { sent.push(b); return ok } }
}

describe('"Senha" typing straight in: held until Enter, then one request', () => {
  test('`abc` then Enter, key by key: nothing before the Enter, then ONE send with `abc\\r`; the switch turns off', () => {
    const t = typist()
    const held = new SecretKeys()
    let secret = true
    for (const k of ['a', 'b', 'c']) {
      secret = typeStraightIn(k, secret, held, t.type)
      assert.equal(secret, true)
      assert.deepEqual(t.sent, [], 'no key goes before the Enter')
    }
    secret = typeStraightIn('\r', secret, held, t.type)
    assert.deepEqual(t.sent, ['abc\r'])
    assert.equal(secret, false, 'one send ends "Senha", as the line does')
    // Off again: the next keys go as they come.
    secret = typeStraightIn('l', secret, held, t.type)
    assert.deepEqual(t.sent, ['abc\r', 'l'])
  })

  test('Backspace drops the last character (DEL and BS, a character of two code units whole)', () => {
    const t = typist()
    const held = new SecretKeys()
    let secret = true
    for (const k of ['a', 'b', 'x', '\x7f', 'c', '😀', '\b', '\r']) secret = typeStraightIn(k, secret, held, t.type)
    assert.deepEqual(t.sent, ['abc\r'])
    assert.equal(secret, false)
  })

  test('Esc drops it all, nothing sent; the switch turns off and the next Enter is a plain Enter', () => {
    const t = typist()
    const held = new SecretKeys()
    let secret = true
    for (const k of ['h', 'u', 'n']) secret = typeStraightIn(k, secret, held, t.type)
    secret = typeStraightIn('\x1b', secret, held, t.type)
    assert.equal(secret, false)
    assert.deepEqual(t.sent, [])
    secret = typeStraightIn('\r', secret, held, t.type)
    assert.deepEqual(t.sent, ['\r'], 'what was held is gone')
  })

  test('turning "Senha" off (or typing ending) drops what was held: the view clears it, and nothing of it ever goes', () => {
    const t = typist()
    const held = new SecretKeys()
    let secret = typeStraightIn('abc', true, held, t.type)
    assert.equal(secret, true)
    held.clear()
    secret = true // on again
    secret = typeStraightIn('z\r', secret, held, t.type)
    assert.deepEqual(t.sent, ['z\r'])
  })

  test('Ctrl+C drops the secret and goes on to the terminal; arrows are ignored; a paste adds its text; keys after the Enter go as usual', () => {
    let t = typist()
    let held = new SecretKeys()
    assert.equal(typeStraightIn('ab\x03', true, held, t.type), false)
    assert.deepEqual(t.sent, ['\x03'])
    t = typist()
    held = new SecretKeys()
    assert.equal(typeStraightIn('a\x1b[A\x1bOBb\x1b[200~c\r\nd\x1b[201~\rls', true, held, t.type), false)
    assert.deepEqual(t.sent, ['abcd\r', 'ls'])
  })

  test('a refused send keeps the switch and the secret for another Enter; what came after it does not go', () => {
    const held = new SecretKeys()
    const no = typist(false)
    assert.equal(typeStraightIn('pw\rls', true, held, no.type), true)
    assert.deepEqual(no.sent, ['pw\r'])
    const yes = typist()
    assert.equal(typeStraightIn('\r', true, held, yes.type), false)
    assert.deepEqual(yes.sent, ['pw\r'])
  })

  test('without "Senha", typing straight in goes as it comes (the residue: the rhythm of the keys shows)', () => {
    const t = typist()
    const held = new SecretKeys()
    assert.equal(typeStraightIn('a', false, held, t.type), false)
    assert.equal(typeStraightIn('b', false, held, t.type), false)
    assert.deepEqual(t.sent, ['a', 'b'])
  })
})

describe('the held secret is never seen', () => {
  test('the holder shows nothing of it: no own property, no JSON, no string', () => {
    const held = new SecretKeys()
    held.feed('hunter2')
    assert.deepEqual(Object.keys(held), [])
    assert.deepEqual(Object.getOwnPropertyNames(held), [])
    assert.doesNotMatch(JSON.stringify(held), /hunter/)
    assert.doesNotMatch(String(held), /hunter/)
  })

  test('the band says one sentence with no length and no dot per character', () => {
    assert.equal(PEEK_TEXT.secretHolding, 'Digitando a senha… Enter envia, Esc desiste.')
    assert.doesNotMatch(PEEK_TEXT.secretHolding, /\d|•|\*/)
  })

  test('the view hands the holder only to `typeStraightIn` and `clear`: nothing of it reaches the DOM, a log or storage', () => {
    const src = readFileSync(new URL('../../remote/web/src/peek-view.ts', import.meta.url), 'utf8')
    assert.match(src, /private readonly held = new SecretKeys\(\)\r?\n/)
    const uses = src.match(/this\.held\b[^\r\n]*/g) ?? []
    assert.ok(uses.length >= 3)
    for (const u of uses) assert.match(u, /^this\.held\.clear\(\)$|^this\.held, k => this\.run\?\.type\(k\) === true\)$/, u)
    assert.doesNotMatch(src, /\.feed\(/)
    assert.doesNotMatch(src, /console\.|localStorage|sessionStorage|indexedDB/)
    const rules = readFileSync(new URL('../../remote/web/src/peek-rules.ts', import.meta.url), 'utf8')
    const body = rules.slice(rules.indexOf('export class SecretKeys'), rules.indexOf('export function typeStraightIn'))
    assert.doesNotMatch(body, /console\.|localStorage|sessionStorage|document|setAttribute|textContent|dataset/)
  })
})

describe('the screen reads as a password prompt: "Senha" stands out (a hint only)', () => {
  test('prompts of sudo, ssh, git, gpg, a PIN and Portuguese, in any case, with or without a space after the colon', () => {
    for (const line of [
      '[sudo] password for guga:', '[sudo] senha para guga: ', 'Password:', 'password: ', "guga@host's password:",
      "Enter passphrase for key '/home/g/.ssh/id_ed25519':", "Password for 'https://guga@github.com':",
      'Enter PIN:', 'Senha:', 'SENHA: ', 'Nova senha (de novo):', 'Enter passphrase: ',
    ]) assert.equal(looksLikeSecretPrompt(line), true, line)
  })

  test('a shell prompt, a line ending in `:` without the word, or the word without the colon at the end does not light', () => {
    for (const line of [
      'guga@host:~$ ', 'C:\\Users\\guga>', 'Choose an option:', 'Files changed:', 'Starting up: ', 'spinning:',
      'password reset done', 'the password: is set.', '', 'Proceed? [y/N]',
    ]) assert.equal(looksLikeSecretPrompt(line), false, line)
  })
})
