// The signed update channel (src/update/manifest.ts): signature, format and what a manifest means for the running version.
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { test } from 'node:test'
import { assess, compareVersions, ManifestError, updatePublicKeys, verifyChannel, type Manifest } from '../../src/update/manifest.ts'

const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { pub: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'), privateKey }
}
const main = pair()
const next = pair()

const bytesOf = (value: unknown): Buffer => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value, null, 2))
const signed = (value: unknown, key = main) => {
  const bytes = bytesOf(value)
  return { bytes, sig: sign(null, bytes, key.privateKey).toString('base64') }
}
const code = (expected: string) => (e: unknown) => e instanceof ManifestError && e.code === expected && e.message.length > 0

const channel = { sequence: 3, version: '0.2.0', minVersion: '0.1.5', blocked: ['0.1.7'], notes: ['Aviso de versão nova'] }

test('verifyChannel: a valid signature gives the manifest, with `rollout` and without the fields this version ignores', () => {
  const asset = { name: 'tether.exe', url: 'https://example.test/tether.exe', size: 10, sha256: 'a'.repeat(64) }
  const { bytes, sig } = signed({ ...channel, assets: [asset], rollout: 10, layers: [], hostProtocol: 2, extra: true })
  assert.deepEqual(verifyChannel(bytes, sig + '\n', [main.pub]), { ...channel, assets: [asset], rollout: 10 })
})

test('verifyChannel: one changed byte, a wrong key, no key or a broken signature are refused', () => {
  const { bytes, sig } = signed(channel)
  const tampered = Buffer.from(bytes)
  tampered[tampered.indexOf('0.2.0')] = '9'.charCodeAt(0)
  assert.throws(() => verifyChannel(tampered, sig, [main.pub]), code('signature'))
  assert.throws(() => verifyChannel(bytes, sig, [next.pub]), code('signature'))
  assert.throws(() => verifyChannel(bytes, sig, []), code('signature'))
  assert.throws(() => verifyChannel(bytes, sig, ['not a key']), code('signature'))
  assert.throws(() => verifyChannel(bytes, '', [main.pub]), code('signature'))
})

test('verifyChannel: during a rotation either of the two keys signs', () => {
  for (const key of [main, next]) {
    const { bytes, sig } = signed(channel, key)
    assert.equal(verifyChannel(bytes, sig, [main.pub, next.pub]).version, '0.2.0')
  }
})

test('verifyChannel: a signed manifest in a bad shape is a format error', () => {
  const bad: unknown[] = [
    'not json', 'null', [], { version: '0.2.0' }, { sequence: 0, version: '0.2.0' }, { sequence: 1.5, version: '0.2.0' },
    { sequence: 1, version: '0.2' }, { sequence: 1, version: '0.2.0', minVersion: 'x' }, { sequence: 1, version: '0.2.0', blocked: '0.1.0' },
    { sequence: 1, version: '0.2.0', notes: [1] }, { sequence: 1, version: '0.2.0', assets: [{ name: 'a' }] },
    { sequence: 1, version: '0.2.0', rollout: -1 }, { sequence: 1, version: '0.2.0', rollout: 101 }, { sequence: 1, version: '0.2.0', rollout: '50' },
  ]
  for (const value of bad) {
    const { bytes, sig } = signed(value)
    assert.throws(() => verifyChannel(bytes, sig, [main.pub]), code('format'), bytes.toString())
  }
})

test('compareVersions: number by number', () => {
  assert.equal(compareVersions('0.1.10', '0.1.9'), 1)
  assert.equal(compareVersions('0.1.9', '0.1.10'), -1)
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1)
  assert.equal(compareVersions('0.2.0', '0.2.0'), 0)
})

test('assess: the five outcomes', () => {
  const manifest: Manifest = channel
  const kind = (current: string, lastSequence?: number) => assess(manifest, { current, lastSequence }).kind
  assert.equal(kind('0.2.0'), 'none')
  assert.equal(kind('0.3.0'), 'none')
  assert.equal(kind('0.1.9', 3), 'available')
  assert.equal(kind('0.1.4'), 'required')
  assert.equal(kind('0.1.7'), 'blocked-current')
  assert.deepEqual(assess(manifest, { current: '0.1.4', lastSequence: 4 }), { kind: 'rollback-refused', sequence: 3, lastSequence: 4 })
})

test('updatePublicKeys: run from source, with no key built in, updates are off', () => {
  assert.deepEqual(updatePublicKeys(), [])
})
