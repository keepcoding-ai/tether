// "Sair deste aparelho" (remote/web/src/sign-out.ts): the house is asked to revoke this device when the session is up, and the
// record of the house and its keys leave the device whatever happens; the screen goes back to pairing.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { CLOSE, opByName, RES_STATUS } from '../../src/remote/index.ts'
import { REVOKE_SELF, signOut, SIGN_OUT_TEXT, type SignOutSession } from '../../remote/web/src/sign-out.ts'

function fakeSession(answer: 'ok' | 'refused' | 'never' | 'throws'): SignOutSession & { asked: { op: number; mutates?: boolean }[]; closed: number[]; ended: boolean } {
  const s = {
    ended: false,
    asked: [] as { op: number; mutates?: boolean }[],
    closed: [] as number[],
    request(op: number, _body?: Record<string, unknown>, o?: { mutates?: boolean }) {
      s.asked.push({ op, ...(o?.mutates !== undefined ? { mutates: o.mutates } : {}) })
      if (answer === 'never') return new Promise<{ status: number }>(() => undefined)
      if (answer === 'throws') return Promise.reject(new Error('cut'))
      return Promise.resolve({ status: answer === 'ok' ? RES_STATUS.ok : RES_STATUS.locked })
    },
    close(code: number) { s.closed.push(code); s.ended = true },
  }
  return s
}

function store(): { forgot: string[]; forget(id: string): Promise<void> } {
  const st = { forgot: [] as string[], forget: async (id: string) => { st.forgot.push(id) } }
  return st
}

describe('sign-out of this device', () => {
  test('asks the house to revoke this device (device.revoke-self), then erases the record and goes back to pairing', async () => {
    const s = fakeSession('ok')
    const st = store()
    const r = await signOut({ session: s, houseId: 'ab12', forget: st.forget })
    assert.equal(REVOKE_SELF, opByName('device.revoke-self')!.code)
    assert.deepEqual(s.asked, [{ op: REVOKE_SELF, mutates: true }])
    assert.deepEqual(s.closed, [CLOSE.normal])
    assert.deepEqual(st.forgot, ['ab12'], 'the credential leaves the device')
    assert.deepEqual(r, { remote: 'revoked', next: { s: 'pair', notice: 'signed-out' } })
  })

  test('without a session (offline) it erases only here, and says so', async () => {
    const st = store()
    const r = await signOut({ houseId: 'ab12', forget: st.forget })
    assert.deepEqual(st.forgot, ['ab12'])
    assert.equal(r.remote, 'local-only')
    assert.deepEqual(r.next, { s: 'pair', notice: 'signed-out' })
    const ended = fakeSession('ok')
    ended.ended = true
    const r2 = await signOut({ session: ended, houseId: 'cd34', forget: st.forget })
    assert.equal(ended.asked.length, 0, 'an ended session is not asked')
    assert.equal(r2.remote, 'local-only')
  })

  test('a house that refuses, fails or never answers does not keep the keys on the device', async () => {
    for (const answer of ['refused', 'throws', 'never'] as const) {
      const s = fakeSession(answer)
      const st = store()
      const r = await signOut({ session: s, houseId: 'ef56', forget: st.forget, waitMs: 20 })
      assert.deepEqual(st.forgot, ['ef56'], answer)
      assert.equal(r.remote, 'local-only', answer)
      assert.deepEqual(s.closed, [CLOSE.normal], `${answer}: the session is let go`)
    }
  })

  test('the erasure runs even when closing the session throws', async () => {
    const s = fakeSession('ok')
    s.close = () => { throw new Error('boom') }
    const st = store()
    const r = await signOut({ session: s, houseId: 'aa', forget: st.forget })
    assert.deepEqual(st.forgot, ['aa'])
    assert.equal(r.remote, 'revoked')
  })

  test('the page wires it: the strip\'s mark opens the menu, the pairing screen tells the person, the list offers it too', () => {
    const main = readFileSync(new URL('../../remote/web/src/main.ts', import.meta.url), 'utf8')
    assert.match(main, /onSignOut: \(\) => void signOutHere\(\)/)
    assert.match(main, /show\(\{ s: 'pair', notice: 'signed-out' \}\)/)
    const screens = readFileSync(new URL('../../remote/web/src/screens.ts', import.meta.url), 'utf8')
    assert.match(screens, /'signed-out': \{ tone: 'ok'/)
    const regency = readFileSync(new URL('../../remote/web/src/regency.ts', import.meta.url), 'utf8')
    assert.match(regency, /SIGN_OUT_TEXT\.action/)
    assert.match(SIGN_OUT_TEXT.lead('Máquina de casa'), /Máquina de casa/)
  })
})
