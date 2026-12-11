// The sync passphrase (src/core/sync/keyring.ts): the ring in the folder locked by a key derived from the passphrase, the
// four operations (set, unlock, change, forgot), the per-sync reconcile that keeps the folder's ring and each machine's
// together, the pre-commit that refuses a key in clear, and that no message carries the passphrase or a key.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { decodeRing, encodeRing, memoryKeyStore, type KeyStore } from '../../src/core/sync/keystore.ts'
import {
  changePassphrase, checkKeyFiles, DEFAULT_KDF, forgotPassphrase, guardFiles, KEYRING_FILE, KEYRING_MESSAGES, KeyringError,
  lockRingText, parseKeyring, reconcileKeyring, setPassphrase, unlockPassphrase, deriveLock, kdfAllowed,
} from '../../src/core/sync/keyring.ts'
import { createGitProvider } from '../../src/core/sync/providers/git.ts'
import { SyncError } from '../../src/core/sync/provider.ts'
import { encodeKey, guardMessage, newKey, openText, sealText, type KdfParams, type KeyRing, type SyncKey } from '../../src/core/sync/seal.ts'

let root: string
let seq = 0
before(() => { root = mkdtempSync(join(tmpdir(), 'tether-sync-keyring-')) })
after(() => { rmSync(root, { recursive: true, force: true }) })

/** Cheap scrypt for the tests (the default cost is checked on its own). */
const FAST: KdfParams = { N: 2 ** 10, r: 8, p: 1 }
const PASS = 'cavalo correto bateria grampo'
const OTHER = 'outra senha bem comprida'
const URL = 'https://mail.example.test/login?token=magic-0123456789'

const folder = (): string => { const d = join(root, `f${++seq}`); mkdirSync(d, { recursive: true }); return d }
const fileText = (dir: string): string => readFileSync(join(dir, KEYRING_FILE), 'utf8')

/** Every text form a key (or a kek) could leak as. */
function forms(bytes: Buffer): string[] {
  return [bytes.toString('hex'), bytes.toString('base64'), bytes.toString('base64url')]
}
function keyForms(keys: readonly SyncKey[]): string[] {
  return keys.flatMap((k) => [encodeKey(k), ...forms(k.bytes)])
}
function assertClean(text: string, secrets: readonly string[], what: string): void {
  for (const s of secrets) assert.ok(!text.includes(s), `${what} carries a secret`)
}

async function refusal(p: Promise<unknown>): Promise<KeyringError> {
  try { await p } catch (e) { assert.ok(e instanceof KeyringError, `a KeyringError, got ${String(e)}`); return e }
  assert.fail('expected a refusal')
}

/** A machine with its own key from M1 (it sealed with it before the passphrase existed). */
const m1Machine = (): { store: ReturnType<typeof memoryKeyStore>; key: SyncKey } => { const key = newKey(); return { store: memoryKeyStore({ keys: [key] }), key } }

describe('keyring: the file', () => {
  test('setting the passphrase writes keyring.json locked: format, cost, kids; no key, kek or passphrase in it', async () => {
    const dir = folder()
    const { store, key } = m1Machine()
    const r = await setPassphrase({ dir, keys: store, kdf: FAST }, PASS)
    assert.deepEqual(r, { gained: 0, sent: 1 })
    const text = fileText(dir)
    const doc = JSON.parse(text)
    assert.equal(doc.format, 'tether-sync-keyring')
    assert.equal(doc.v, 1)
    assert.equal(doc.cipher, 'aes-256-gcm')
    assert.deepEqual({ name: doc.kdf.name, N: doc.kdf.N, r: doc.kdf.r, p: doc.kdf.p }, { name: 'scrypt', ...FAST })
    assert.ok(Buffer.from(doc.kdf.salt, 'base64url').length >= 16)
    assert.deepEqual(doc.kids, [key.kid])
    const ring = (await store.load())!
    assert.ok(ring.lock, 'the lock is kept on this machine')
    assertClean(text, [...keyForms([key]), ...forms(ring.lock.kek), PASS], 'keyring.json')
    assert.deepEqual(checkKeyFiles([{ file: KEYRING_FILE, text }]), [], 'the guard accepts the locked file')
    assert.ok(!text.includes('tsk1:'))
  })

  test('the default cost is scrypt N 2^17, r 8, p 1 and a fresh salt each time; a file asking for more than 256 MiB is refused', async () => {
    assert.deepEqual(DEFAULT_KDF, { N: 131072, r: 8, p: 1 })
    const a = await deriveLock(PASS)
    const b = await deriveLock(PASS)
    assert.deepEqual(a.kdf, DEFAULT_KDF)
    assert.ok(!a.salt.equals(b.salt))
    assert.ok(!a.kek.equals(b.kek))
    const same = await deriveLock(PASS, a.kdf, a.salt)
    assert.ok(same.kek.equals(a.kek), 'same passphrase, salt and cost: same key')
    assert.ok(!kdfAllowed({ N: 2 ** 21, r: 8, p: 1 }))
    assert.ok(!kdfAllowed({ N: 2 ** 20, r: 8, p: 1 }), '1 GiB')
    assert.ok(!kdfAllowed({ N: 1000, r: 8, p: 1 }), 'not a power of two')
    const text = lockRingText([newKey()], await deriveLock(PASS, FAST)).replace(`"N": ${FAST.N}`, `"N": ${2 ** 24}`)
    assert.equal((await refusal(Promise.resolve().then(() => parseKeyring(text)))).code, 'damaged')
  })

  test('a passphrase typed in another Unicode form (macOS NFD) opens the same ring', async () => {
    const dir = folder()
    await setPassphrase({ dir, keys: memoryKeyStore(), kdf: FAST }, 'ação é coração'.normalize('NFC'))
    const r = await unlockPassphrase({ dir, keys: memoryKeyStore() }, 'ação é coração'.normalize('NFD'))
    assert.equal(r.gained, 1)
  })

  test('a changed cost, kid list or box fails the check (the AAD binds them)', async () => {
    const lock = await deriveLock(PASS, FAST)
    const keys = [newKey(), newKey()]
    const text = lockRingText(keys, lock)
    const doc = JSON.parse(text)
    const swapped = JSON.stringify({ ...doc, kids: [doc.kids[1], doc.kids[0]] })
    const dir = folder()
    writeFileSync(join(dir, KEYRING_FILE), swapped)
    assert.equal((await refusal(unlockPassphrase({ dir, keys: memoryKeyStore() }, PASS))).code, 'wrong-passphrase')
    const cost = JSON.stringify({ ...doc, kdf: { ...doc.kdf, r: 9 } })
    writeFileSync(join(dir, KEYRING_FILE), cost)
    assert.equal((await refusal(unlockPassphrase({ dir, keys: memoryKeyStore() }, PASS))).code, 'wrong-passphrase')
  })

  test('the store keeps the lock (header v2) and still reads a ring of M1 (v1)', () => {
    const key = newKey()
    const v1 = encodeRing({ keys: [key] })
    assert.ok(v1.startsWith('tether-sync-ring:v1'))
    assert.deepEqual(decodeRing(v1).keys.map((k) => k.kid), [key.kid])
    const lock = { salt: Buffer.alloc(16, 7), kdf: FAST, kek: Buffer.alloc(32, 9) }
    const v2 = encodeRing({ keys: [key], lock })
    assert.ok(v2.startsWith('tether-sync-ring:v2'))
    const back = decodeRing(v2)
    assert.ok(back.lock && back.lock.kek.equals(lock.kek) && back.lock.salt.equals(lock.salt))
    assert.deepEqual(back.lock.kdf, FAST)
    assert.throws(() => decodeRing(`${v1}\nlock:xx`), /ilegível/)
  })
})

describe('keyring: a new machine', () => {
  test('the right passphrase opens the whole ring: what any key sealed opens there, and the lock stays (no second ask)', async () => {
    const dir = folder()
    const a = m1Machine()
    await setPassphrase({ dir, keys: a.store, kdf: FAST }, PASS)
    const sealed = sealText(URL, 'browser.url', a.key)
    const fresh = memoryKeyStore()
    const r = await unlockPassphrase({ dir, keys: fresh }, PASS)
    assert.deepEqual(r, { gained: 1, sent: 0 })
    const ring = (await fresh.load())!
    assert.deepEqual(openText(sealed, 'browser.url', ring), { ok: true, value: URL })
    assert.ok(ring.lock)
    const before = fileText(dir)
    assert.deepEqual(await reconcileKeyring(dir, fresh), { state: 'open', gained: 0, sent: 0 }, 'every sync after: open, without the passphrase')
    assert.equal(fileText(dir), before, 'nothing to add: the file is not rewritten')
  })

  test('a wrong passphrase is refused and changes nothing: the file, the store; the message says what to do, never the passphrase', async () => {
    const dir = folder()
    await setPassphrase({ dir, keys: memoryKeyStore(), kdf: FAST }, PASS)
    const before = fileText(dir)
    const own = newKey()
    const store = memoryKeyStore({ keys: [own] })
    const e = await refusal(unlockPassphrase({ dir, keys: store }, 'senha errada demais'))
    assert.equal(e.code, 'wrong-passphrase')
    assert.equal(e.message, KEYRING_MESSAGES['wrong-passphrase'])
    assert.match(e.message, /Esqueci a senha/)
    assert.ok(!e.message.includes('senha errada demais'))
    assert.equal(fileText(dir), before)
    assert.equal(store.saves, 0)
    assert.deepEqual((await store.load())!.keys.map((k) => k.kid), [own.kid])
    // and again, right this time
    assert.equal((await unlockPassphrase({ dir, keys: store }, PASS)).gained, 1)
  })

  test('typing the passphrase where the repo has none, or setting one where it has: refused with the way out', async () => {
    const dir = folder()
    assert.equal((await refusal(unlockPassphrase({ dir, keys: memoryKeyStore() }, PASS))).code, 'no-keyring')
    await setPassphrase({ dir, keys: memoryKeyStore(), kdf: FAST }, PASS)
    const e = await refusal(setPassphrase({ dir, keys: memoryKeyStore(), kdf: FAST }, OTHER))
    assert.equal(e.code, 'exists')
    assert.match(e.message, /Digitar a senha|Esqueci a senha/)
    assert.equal((await refusal(setPassphrase({ dir: folder(), keys: memoryKeyStore(), kdf: FAST }, 'curta'))).code, 'weak')
  })

  test('a store that refuses (no system vault working): set leaves the folder without a ring, and says so', async () => {
    const dir = folder()
    const broken: KeyStore = { where: 'cofre quebrado', load: async () => undefined, save: async () => { throw new Error('o DPAPI recusou') }, warning: () => undefined }
    const e = await refusal(setPassphrase({ dir, keys: broken, kdf: FAST }, PASS))
    assert.equal(e.code, 'store')
    assert.match(e.message, /nada foi alterado no repositório/)
    assert.ok(!existsSync(join(dir, KEYRING_FILE)))
  })
})

describe('keyring: machines of M1 and the passphrase', () => {
  test('two machines that each sealed with a key of their own: after the passphrase, both keys are in the ring and a third machine opens both', async () => {
    const dir = folder()
    const a = m1Machine()
    const b = m1Machine()
    const byA = sealText('https://a.test/x', 'browser.url', a.key)
    const byB = sealText('https://b.test/y', 'browser.url', b.key)
    await setPassphrase({ dir, keys: a.store, kdf: FAST }, PASS)
    const rb = await unlockPassphrase({ dir, keys: b.store }, PASS)
    assert.deepEqual(rb, { gained: 1, sent: 1 }, 'B got A\'s key and gave its own')
    assert.deepEqual(parseKeyring(fileText(dir)).kids, [a.key.kid, b.key.kid])
    assert.equal((await b.store.load())!.keys[0]!.kid, b.key.kid, 'B still seals with its own key')
    // A's next sync takes B's key, without the passphrase
    assert.deepEqual(await reconcileKeyring(dir, a.store), { state: 'open', gained: 1, sent: 0 })
    assert.deepEqual(openText(byB, 'browser.url', await a.store.load()), { ok: true, value: 'https://b.test/y' })
    const c = memoryKeyStore()
    await unlockPassphrase({ dir, keys: c }, PASS)
    const ring = await c.load()
    assert.deepEqual(openText(byA, 'browser.url', ring), { ok: true, value: 'https://a.test/x' })
    assert.deepEqual(openText(byB, 'browser.url', ring), { ok: true, value: 'https://b.test/y' })
  })

  test('a key paired in later (or a pull that lost the ring\'s last change) joins the folder\'s ring at the next sync', async () => {
    const dir = folder()
    const a = m1Machine()
    await setPassphrase({ dir, keys: a.store, kdf: FAST }, PASS)
    const extra = newKey()
    const ring = (await a.store.load())!
    await a.store.save({ keys: [...ring.keys, extra], lock: ring.lock! })
    assert.deepEqual(await reconcileKeyring(dir, a.store), { state: 'open', gained: 0, sent: 1 })
    assert.deepEqual(parseKeyring(fileText(dir)).kids, [a.key.kid, extra.kid])
  })

  test('the states a sync reports: none, needs-passphrase, damaged; none of them writes', async () => {
    const dir = folder()
    const a = m1Machine()
    assert.deepEqual(await reconcileKeyring(dir, a.store), { state: 'none', gained: 0, sent: 0 })
    await setPassphrase({ dir, keys: memoryKeyStore(), kdf: FAST }, PASS)
    const before = fileText(dir)
    assert.deepEqual(await reconcileKeyring(dir, a.store), { state: 'needs-passphrase', gained: 0, sent: 0 })
    writeFileSync(join(dir, KEYRING_FILE), '{"keys": []}')
    const d = await reconcileKeyring(dir, a.store)
    assert.equal(d.state, 'damaged')
    writeFileSync(join(dir, KEYRING_FILE), before)
    const unreadable: KeyStore = { where: 'x', load: async () => { throw new Error('o Keychain está bloqueado') }, save: async () => undefined, warning: () => undefined }
    assert.equal((await reconcileKeyring(dir, unreadable)).state, 'unavailable')
    assert.equal(fileText(dir), before)
  })
})

describe('keyring: change and forgot', () => {
  test('changing needs the current passphrase; after it, the new one opens, the old one does not; another machine is told it changed', async () => {
    const dir = folder()
    const a = m1Machine()
    const b = m1Machine()
    await setPassphrase({ dir, keys: a.store, kdf: FAST }, PASS)
    await unlockPassphrase({ dir, keys: b.store }, PASS)
    const before = fileText(dir)
    assert.equal((await refusal(changePassphrase({ dir, keys: a.store, kdf: FAST }, 'não é esta', OTHER))).code, 'wrong-passphrase')
    assert.equal(fileText(dir), before)
    await changePassphrase({ dir, keys: a.store, kdf: FAST }, PASS, OTHER)
    assert.deepEqual(parseKeyring(fileText(dir)).kids, [a.key.kid, b.key.kid], 'the same keys')
    assert.equal((await refusal(unlockPassphrase({ dir, keys: memoryKeyStore() }, PASS))).code, 'wrong-passphrase')
    assert.equal((await unlockPassphrase({ dir, keys: memoryKeyStore() }, OTHER)).gained, 2)
    assert.deepEqual(await reconcileKeyring(dir, b.store), { state: 'needs-passphrase', changed: true, gained: 0, sent: 0 })
    assert.equal((await reconcileKeyring(dir, a.store)).state, 'open')
    const ring = (await a.store.load())!
    assertClean(fileText(dir), [...keyForms(ring.keys), ...forms(ring.lock!.kek), PASS, OTHER], 'keyring.json')
  })

  test('forgot: a new key that seals from now on joins the ring under the new passphrase; what only the old keys sealed stays "cifrado"; a machine that still has them gives them back', async () => {
    const dir = folder()
    const a = m1Machine()
    await setPassphrase({ dir, keys: a.store, kdf: FAST }, PASS)
    const old = sealText(URL, 'browser.url', a.key)
    // A new machine that does not remember the passphrase
    const c = memoryKeyStore()
    const r = await forgotPassphrase({ dir, keys: c, kdf: FAST }, OTHER)
    assert.deepEqual(r, { gained: 1, sent: 1, lost: 1 })
    const ringC = (await c.load())!
    assert.equal(ringC.keys.length, 1)
    assert.deepEqual(parseKeyring(fileText(dir)).kids, [ringC.keys[0]!.kid])
    assert.deepEqual(openText(old, 'browser.url', ringC), { ok: false, reason: 'no-key' }, 'the old field stays closed here')
    const fresh = sealText('https://novo.test', 'browser.url', ringC.keys[0]!)
    // A still has the old key: it is told the passphrase changed, types the new one, and its key goes back to the ring
    assert.deepEqual(await reconcileKeyring(dir, a.store), { state: 'needs-passphrase', changed: true, gained: 0, sent: 0 })
    assert.deepEqual(await unlockPassphrase({ dir, keys: a.store }, OTHER), { gained: 1, sent: 1 })
    assert.deepEqual(openText(fresh, 'browser.url', await a.store.load()), { ok: true, value: 'https://novo.test' })
    assert.deepEqual(await reconcileKeyring(dir, c), { state: 'open', gained: 1, sent: 0 })
    assert.deepEqual(openText(old, 'browser.url', await c.load()), { ok: true, value: URL }, 'the old field opens again')
  })

  test('forgot over a damaged file replaces it', async () => {
    const dir = folder()
    writeFileSync(join(dir, KEYRING_FILE), 'lixo')
    const r = await forgotPassphrase({ dir, keys: memoryKeyStore(), kdf: FAST }, OTHER)
    assert.equal(r.lost, 0)
    assert.equal(parseKeyring(fileText(dir)).kids.length, 1)
  })
})

describe('keyring: nothing secret in messages', () => {
  test('no refusal of any operation carries the passphrase, a key or the kek', async () => {
    const dir = folder()
    const a = m1Machine()
    await setPassphrase({ dir, keys: a.store, kdf: FAST }, PASS)
    const ring = (await a.store.load())!
    const secrets = [...keyForms(ring.keys), ...forms(ring.lock!.kek), PASS, 'tentativa-secreta-1']
    const errors = [
      await refusal(unlockPassphrase({ dir, keys: memoryKeyStore() }, 'tentativa-secreta-1')),
      await refusal(changePassphrase({ dir, keys: a.store, kdf: FAST }, 'tentativa-secreta-1', OTHER)),
      await refusal(setPassphrase({ dir, keys: a.store, kdf: FAST }, PASS)),
      await refusal(setPassphrase({ dir: folder(), keys: a.store, kdf: FAST }, 'curta')),
    ]
    for (const e of errors) { assertClean(e.message, secrets, `the message "${e.code}"`); assertClean(String(e.stack), secrets, 'the stack') }
    for (const m of Object.values(KEYRING_MESSAGES)) assertClean(m, secrets, 'a message')
  })
})

describe('keyring: the pre-commit refuses a key in clear', () => {
  test('a key as text in any file, the store\'s ring, or a keyring.json that is not locked', async () => {
    const key = newKey()
    const ring: KeyRing = { keys: [key] }
    const f = checkKeyFiles([
      { file: 'notes.txt', text: `minha chave ${encodeKey(key)}` },
      { file: 'settings/settings.json', text: JSON.stringify({ x: encodeRing(ring) }) },
      { file: KEYRING_FILE, text: JSON.stringify({ format: 'tether-sync-keyring', v: 1, keys: [key.bytes.toString('base64url')] }) },
      { file: 'desks/d1.json', text: '{"ok":true}' },
    ])
    assert.deepEqual(f.map((x) => [x.file, x.kind]), [['notes.txt', 'key'], ['settings/settings.json', 'key'], [KEYRING_FILE, 'key']])
    const msg = guardMessage(f)
    assert.match(msg, /chave da sincronização iria em claro/)
    assertClean(msg, keyForms([key]), 'the guard message')
    // A locked file with an extra field is refused too (nothing rides next to the box).
    const locked = JSON.parse(lockRingText([key], await deriveLock(PASS, FAST)))
    assert.equal(guardFiles([{ file: KEYRING_FILE, text: JSON.stringify({ ...locked, extra: 1 }) }]).length, 1)
    assert.equal(guardFiles([{ file: KEYRING_FILE, text: JSON.stringify(locked) }]).length, 0)
  })

  test('git: a commit carrying a key in clear is refused before it is made, and nothing reaches the remote', async () => {
    const base = folder()
    const remote = join(base, 'remote.git')
    execFileSync('git', ['init', '--bare', '-q', '-b', 'main', remote])
    const dir = join(base, 'sync')
    const p = createGitProvider({ dir, url: remote, trashDir: join(base, 'trash'), machine: 'm' })
    await p.connect()
    const key = newKey()
    writeFileSync(join(dir, KEYRING_FILE), JSON.stringify({ keys: [encodeKey(key)] }))
    let err: unknown
    try { await p.push() } catch (e) { err = e }
    assert.ok(err instanceof SyncError && err.code === 'guard', 'refused by the guard')
    assert.match(err.message, /keyring\.json/)
    assertClean(err.message, keyForms([key]), 'the refusal')
    assert.equal(execFileSync('git', ['-C', remote, 'rev-list', '--all', '--count']).toString().trim(), '0')
    // locked, it goes
    writeFileSync(join(dir, KEYRING_FILE), lockRingText([key], await deriveLock(PASS, FAST)))
    assert.deepEqual(await p.push(), { pushed: true })
  })
})
