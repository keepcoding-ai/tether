// A restored machine with tetherd up receives profiles of agents it does not have: one whose extension is off there and one
// derived in agents.json, which does not travel. The import must land whole, and the profiles must survive the exports that follow.
// Real: the sync CLI and engine, git with a local bare remote, and a tetherd in this process on a temporary home and pipe.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { cmdSync, type SyncIo } from '../../src/cli/sync.ts'
import { profilesPath, type Profile } from '../../src/core/profile.ts'
import { memoryKeyStore } from '../../src/core/sync/keystore.ts'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'
import { agentsOn, type RegistryOn } from './registry.helpers.ts'

interface Machine { home: string; user: string; out: string; err: string; io: SyncIo }

let root: string
let daemon: Daemon
let registryOn: RegistryOn
let a: Machine
let b: Machine
const keys = memoryKeyStore()
const saved = { home: process.env.TETHER_HOME, user: process.env.TETHER_USER_DIR, pipe: process.env.TETHER_PIPE }

function machine(name: string, connect: SyncIo['connect']): Machine {
  const m = { home: join(root, name, 'home'), user: join(root, name, 'user'), out: '', err: '' } as Machine
  mkdirSync(m.home, { recursive: true })
  mkdirSync(m.user, { recursive: true })
  m.io = {
    env: { TETHER_HOME: m.home, TETHER_USER_DIR: m.user } as NodeJS.ProcessEnv,
    home: m.home, homedir: m.user,
    out: (t: string) => { m.out += t },
    err: (t: string) => { m.err += t },
    connect,
    appRunning: () => false,
    keys, // one key on both machines, as after the passphrase: the args travel sealed
  }
  return m
}

async function sync(m: Machine, ...argv: string[]): Promise<void> {
  m.out = ''
  m.err = ''
  assert.equal(await cmdSync(argv, m.io), 0, m.err)
}

const profilesOf = (m: Machine): Profile[] => (JSON.parse(readFileSync(profilesPath(m.home), 'utf8')) as { profiles: Profile[] }).profiles
const profileOf = (m: Machine, id: string): Profile | undefined => profilesOf(m).find((p) => p.id === id)

const QWEN: Profile = { id: 'qwen-work', name: 'Qwen trabalho', agent: 'qwen', args: ['--model', 'x'] } // extension off on the new machine
const LUMO: Profile = { id: 'lumo', name: 'Lumo', agent: 'lumo', args: ['--fast'], default: true } // derived: agents.json stays behind
const OPUS: Profile = { id: 'claude-opus', name: 'Claude opus', agent: 'claude', args: ['--model', 'opus'] }

before(async () => {
  registryOn = agentsOn([])
  root = tempHome()
  a = machine('a', async () => undefined)
  const pipe = uniquePipe(root)
  b = machine('b', async () => await DaemonClient.open(pipe, 'test'))
  process.env.TETHER_HOME = b.home
  process.env.TETHER_USER_DIR = b.user
  process.env.TETHER_PIPE = pipe
  daemon = await startDaemon({ home: b.home, pipe })
})
after(async () => {
  await daemon.close()
  registryOn.dispose()
  for (const [key, value] of [['TETHER_HOME', saved.home], ['TETHER_USER_DIR', saved.user], ['TETHER_PIPE', saved.pipe]] as const) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await removeHome(root)
})

test('profiles of agents the new machine lacks: everything arrives, they are kept, and no later sync fails or removes them', async () => {
  const remote = join(root, 'remote.git')
  execFileSync('git', ['init', '--bare', '-b', 'main', remote], { stdio: 'ignore' })
  writeFileSync(profilesPath(a.home), JSON.stringify({ v: 1, profiles: [QWEN, LUMO, OPUS] }))
  writeFileSync(join(a.home, 'layout.json'), JSON.stringify({ v: 4, desks: [], activeDesk: '' }))
  writeFileSync(join(b.home, 'layout.json'), JSON.stringify({ v: 4, desks: [], activeDesk: '' }))
  writeFileSync(join(a.user, 'settings.json'), JSON.stringify({ theme: 'dark' }))
  await sync(a, 'connect', remote)

  await sync(b, 'connect', remote)
  assert.deepEqual(JSON.parse(readFileSync(join(b.user, 'settings.json'), 'utf8')), { theme: 'dark' }, 'what comes after the profiles arrived')
  for (const p of [QWEN, LUMO, OPUS]) assert.deepEqual(profileOf(b, p.id), p)

  // The new machine's own edit goes out; the profiles stay in the folder and on the origin.
  writeFileSync(join(b.user, 'settings.json'), JSON.stringify({ theme: 'light' }))
  await sync(b, 'now')
  await sync(b, 'now')
  for (const p of [QWEN, LUMO]) {
    assert.deepEqual(profileOf(b, p.id), p)
    assert.ok(existsSync(join(b.user, 'sync', 'profiles', `${p.id}.json`)))
  }
  await sync(a, 'now')
  assert.deepEqual(JSON.parse(readFileSync(join(a.user, 'settings.json'), 'utf8')), { theme: 'light' })
  for (const p of [QWEN, LUMO, OPUS]) assert.deepEqual(profileOf(a, p.id), p)

  // An edit of such a profile on the origin arrives too.
  writeFileSync(profilesPath(a.home), JSON.stringify({ v: 1, profiles: profilesOf(a).map((p) => p.id === 'lumo' ? { ...p, args: ['--slow'] } : p) }))
  await sync(a, 'now')
  await sync(b, 'now')
  assert.deepEqual(profileOf(b, 'lumo')?.args, ['--slow'])
})

test('a person saving a profile of an unknown agent is still refused', async () => {
  const client = await DaemonClient.open(daemon.pipe, 'test')
  try {
    await assert.rejects(client.request({ t: 'profile-save', profile: { name: 'Vim', agent: 'vim', args: [] } }), (e: DaemonError) => e.code === 'invalid-profile')
  } finally { client.close() }
})
