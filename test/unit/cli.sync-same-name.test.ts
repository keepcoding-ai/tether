// Two machines each made a profile with the same name and a different id. The import keeps both: the one that arrives gets
// "(2)" on that machine only, so no machine ever renames the other's profile and the cycles settle.
// Real: the sync CLI and engine, git with a local bare remote, and a tetherd in this process on a temporary home and pipe.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { cmdSync, type SyncIo } from '../../src/cli/sync.ts'
import { profilesPath, type Profile } from '../../src/core/profile.ts'
import { memoryKeyStore } from '../../src/core/sync/keystore.ts'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'
import { agentsOn, type RegistryOn } from './registry.helpers.ts'

interface Machine { home: string; user: string; err: string; io: SyncIo }

let root: string
let daemon: Daemon | undefined
let registryOn: RegistryOn
let a: Machine
let b: Machine
let round = 0
const saved = { TETHER_HOME: process.env.TETHER_HOME, TETHER_USER_DIR: process.env.TETHER_USER_DIR, TETHER_PIPE: process.env.TETHER_PIPE }

function machine(name: string, connect: SyncIo['connect'], keys: SyncIo['keys']): Machine {
  const m = { home: join(root, name, 'home'), user: join(root, name, 'user'), err: '' } as Machine
  mkdirSync(m.home, { recursive: true })
  mkdirSync(m.user, { recursive: true })
  m.io = {
    env: { TETHER_HOME: m.home, TETHER_USER_DIR: m.user } as NodeJS.ProcessEnv,
    home: m.home, homedir: m.user,
    out: () => {},
    err: (t: string) => { m.err += t },
    connect, appRunning: () => false, keys,
  }
  writeFileSync(join(m.home, 'layout.json'), JSON.stringify({ v: 4, desks: [], activeDesk: '' }))
  return m
}

async function sync(m: Machine, ...argv: string[]): Promise<void> {
  m.err = ''
  assert.equal(await cmdSync(argv, m.io), 0, m.err)
}

const claude = (id: string, name: string, ...args: string[]): Profile => ({ id, name, agent: 'claude', args })
const write = (m: Machine, ...profiles: Profile[]): void => writeFileSync(profilesPath(m.home), JSON.stringify({ v: 1, profiles }))
const profilesOf = (m: Machine): Profile[] => (JSON.parse(readFileSync(profilesPath(m.home), 'utf8')) as { profiles: Profile[] }).profiles
const names = (m: Machine): Record<string, string> => Object.fromEntries(profilesOf(m).filter((p) => p.agent === 'claude').map((p) => [p.id, p.name]))
const folderName = (m: Machine, id: string): string => (JSON.parse(readFileSync(join(m.user, 'sync', 'profiles', `${id}.json`), 'utf8')) as Profile).name
const head = (): string => execFileSync('git', ['--git-dir', join(root, `r${round}`, 'remote.git'), 'rev-parse', 'main'], { encoding: 'utf8' })
const daemonOf = async (): Promise<DaemonClient> => await DaemonClient.open(daemon!.pipe, 'test')

async function edit(profile: Profile): Promise<void> {
  const client = await daemonOf()
  try { await client.request({ t: 'profile-save', profile }) } finally { client.close() }
}

before(() => { registryOn = agentsOn([]); root = tempHome() })
beforeEach(async () => {
  await daemon?.close()
  round++
  const keys = memoryKeyStore()
  a = machine(`r${round}/a`, async () => undefined, keys)
  const pipe = uniquePipe(join(root, `r${round}`))
  b = machine(`r${round}/b`, async () => await DaemonClient.open(pipe, 'test'), keys)
  write(a, claude('work-a', 'Trabalho', '--a'), { id: 'my-codex', name: 'Codex', agent: 'codex', args: [] })
  write(b, claude('work-b', 'trabalho', '--b')) // the comparison ignores case
  Object.assign(process.env, { TETHER_HOME: b.home, TETHER_USER_DIR: b.user, TETHER_PIPE: pipe })
  daemon = await startDaemon({ home: b.home, pipe })
  const remote = join(root, `r${round}`, 'remote.git')
  execFileSync('git', ['init', '--bare', '-b', 'main', remote], { stdio: 'ignore' })
  await sync(a, 'connect', remote)
  await sync(b, 'connect', remote)
})
after(async () => {
  await daemon?.close()
  registryOn.dispose()
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await removeHome(root)
})

const ON_A = { 'work-a': 'Trabalho', 'work-b': 'trabalho (2)' }
const ON_B = { 'work-a': 'Trabalho (2)', 'work-b': 'trabalho' }

test('both stay, the arriving one as "(2)"; more syncs change nothing and send nothing', async () => {
  assert.deepEqual(names(b), ON_B)
  await sync(a, 'now')
  assert.deepEqual(names(a), ON_A)
  await sync(b, 'now')
  const settled = head()
  for (let i = 0; i < 3; i++) { await sync(a, 'now'); await sync(b, 'now') }
  assert.deepEqual(names(a), ON_A)
  assert.deepEqual(names(b), ON_B)
  assert.equal(head(), settled, 'no cycle rewrites the shared copy')
  assert.equal(folderName(b, 'work-a'), 'Trabalho')
  assert.equal(folderName(b, 'work-b'), 'trabalho')
})

test('an edit made where the profile is "(2)" travels without that name; a rename by the person does travel', async () => {
  await sync(a, 'now')
  await edit(claude('work-a', 'Trabalho (2)', '--edited'))
  await sync(b, 'now')
  await sync(a, 'now')
  assert.deepEqual(names(a), ON_A)
  assert.deepEqual(profilesOf(a).find((p) => p.id === 'work-a')?.args, ['--edited'])

  await edit(claude('work-a', 'Pessoal', '--edited'))
  await sync(b, 'now')
  await sync(a, 'now')
  assert.deepEqual(names(a), { 'work-a': 'Pessoal', 'work-b': 'trabalho' }, 'the name is free again: the suffix goes')
  await sync(b, 'now')
  assert.deepEqual(names(b), { 'work-a': 'Pessoal', 'work-b': 'trabalho' })
})

test('a third profile of the name takes the next free number, and names that swap on the origin arrive', async () => {
  write(a, ...profilesOf(a), claude('other', 'Trabalho (3)'), claude('x', 'X'), claude('y', 'Y'))
  await sync(a, 'now')
  await sync(b, 'now')
  assert.deepEqual(names(b), { ...ON_B, other: 'Trabalho (3)', x: 'X', y: 'Y' })
  write(a, ...profilesOf(a).map((p) => p.id === 'x' ? { ...p, name: 'Y' } : p.id === 'y' ? { ...p, name: 'X' } : p.id === 'other' ? { ...p, name: 'Trabalho (2)' } : p))
  await sync(a, 'now')
  await sync(b, 'now')
  // "Trabalho (2)" is now the person's own name for another profile: the local suffix gives way.
  assert.deepEqual(names(b), { 'work-b': 'trabalho', 'work-a': 'Trabalho (3)', other: 'Trabalho (2)', x: 'Y', y: 'X' })
})

test('a default profile tetherd adds only in memory gives its name to the one that arrives', async () => {
  assert.deepEqual(profilesOf(b).filter((p) => /^codex( \(|$)/i.test(p.name)).map((p) => [p.id, p.name]), [['my-codex', 'Codex']])
  await sync(a, 'now')
  await sync(b, 'now')
  assert.equal(profilesOf(b).find((p) => p.id === 'my-codex')?.name, 'Codex')
})

test('a person saving a repeated name is still refused', async () => {
  const client = await daemonOf()
  try {
    await assert.rejects(client.request({ t: 'profile-save', profile: { name: 'Trabalho', agent: 'claude', args: [] } }), (e: DaemonError) => e.code === 'invalid-profile' && /já existe um perfil chamado/.test(e.message))
  } finally { client.close() }
})
