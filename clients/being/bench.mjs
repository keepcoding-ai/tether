// A lab bench: the app (window hidden) and a tetherd of this tree, on a home, a preferences folder and a pipe of their own under
// --root, with the asked beings registered. One foreground command that stays up until it is stopped:
//   node clients/being/bench.mjs --root <dir> --being <Name> [--being <Name>] [--total <Name>]
// --being registers an isolated being; --total, one that reaches every desk and the tether itself, also when it exists already.
// It stops only what is its own: the processes it started, found by their pid files and by executables inside its home. When it
// is killed with no signal, the next start on the same root stops what was left.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, userInfo } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'

const tree = resolve(import.meta.dirname, '..', '..')
const WINDOWS = process.platform === 'win32'
const START_LIMIT_MS = 120_000

function fail(message) {
  console.error(`bancada: ${message}`)
  process.exit(1)
}

const { values } = parseArgs({ options: { root: { type: 'string' }, being: { type: 'string', multiple: true }, total: { type: 'string', multiple: true } } })
if (!values.root) fail('uso: node clients/being/bench.mjs --root <pasta> --being <Nome> [--being <Nome>] [--total <Nome>]')
const root = resolve(values.root)
const home = join(root, 'home')
const userDir = join(root, 'user')
const rootHash = createHash('sha256').update(WINDOWS ? root.toLowerCase() : root).digest('hex').slice(0, 12)
const pipe = WINDOWS ? `\\\\.\\pipe\\tether-bench-${rootHash}` : join(home, 'tetherd.sock')
const pidsFile = join(root, 'bench.pids.json')
const benchLog = join(root, 'bench.log')
const endpointFile = join(home, 'beings', 'endpoint.json')

const norm = (p) => (WINDOWS ? resolve(p).toLowerCase() : resolve(p))
const within = (path, dir) => norm(path) === norm(dir) || norm(path).startsWith(norm(dir) + sep)

// Nothing of the tether or of the agent that started this command goes down to the bench.
const inherited = { home: process.env.TETHER_HOME, userDir: process.env.TETHER_USER_DIR, pipe: process.env.TETHER_PIPE }
for (const name of Object.keys(process.env)) {
  if (/^(TETHER_|CLAUDE|ELECTRON_)/i.test(name) || name === 'NODE_TEST_CONTEXT') delete process.env[name]
}
const paths = await import('../../src/core/paths.ts')
const defaultHome = paths.defaultTetherHome(process.env)
const defaultPipe = WINDOWS ? `\\\\.\\pipe\\tether-${userInfo().username}` : join(defaultHome, 'tetherd.sock')
for (const [what, mine, others] of [
  ['a casa', home, [defaultHome, inherited.home]],
  ['a pasta de preferências', userDir, [join(homedir(), '.tether'), defaultHome, inherited.userDir]],
]) {
  if (others.some((o) => o && within(mine, o))) fail(`${what} (${mine}) cai na pasta de um tether desta máquina: escolha outra --root`)
}
if ([defaultPipe, inherited.pipe].some((o) => o && o.toLowerCase() === pipe.toLowerCase())) fail('o canal é o de um tether desta máquina: escolha outra --root')
Object.assign(process.env, { TETHER_HOME: home, TETHER_USER_DIR: userDir, TETHER_PIPE: pipe, TETHER_E2E_HIDDEN: '1' })

// ---- the processes ------------------------------------------------------------------------------

function processes() {
  if (!WINDOWS) {
    return execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 1 << 24 }).split('\n').flatMap((line) => {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line)
      return m ? [{ pid: Number(m[1]), cmd: m[2], exe: m[2].split(' ')[0] }] : []
    })
  }
  const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    '@(Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine,ExecutablePath) | ConvertTo-Json -Compress'],
  { encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true })
  return JSON.parse(out).map((p) => ({ pid: p.ProcessId, cmd: p.CommandLine ?? '', exe: p.ExecutablePath ?? '' }))
}

/** The command line names this root, and not another folder that only starts like it. */
function namesRoot(cmd) {
  const flat = (s) => (WINDOWS ? s.toLowerCase().replaceAll('/', '\\') : s)
  const escaped = flat(root).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`${escaped}(?=$|["'\\s\\\\/])`).test(flat(cmd))
}

function readPid(path) {
  try { return Number.parseInt(readFileSync(path, 'utf8'), 10) || undefined } catch { return undefined }
}

function recorded() {
  try { return JSON.parse(readFileSync(pidsFile, 'utf8')) } catch { return {} }
}

/** The running processes that are this bench's: a recorded pid whose command line names the root, or an executable of its home. */
function ours() {
  const { app, tetherd } = recorded()
  const pids = new Set([app, tetherd, readPid(join(home, 'tetherd.pid')), readPid(join(home, 'tether-ptyd.pid'))])
  return processes().filter((p) => p.pid !== process.pid && ((pids.has(p.pid) && namesRoot(p.cmd)) || (p.exe && within(p.exe, home))))
}

function kill(pid) {
  try {
    if (WINDOWS) execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    else process.kill(pid, 'SIGKILL')
  } catch { /* already gone */ }
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true } catch { return false }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Stops what is ours, the app first so that it does not start another daemon. Returns the pids still running. */
async function stopOurs() {
  const { app } = recorded()
  for (let attempt = 0; attempt < 3; attempt++) {
    const found = ours()
    if (found.length === 0) break
    for (const p of found.sort((a, b) => Number(b.pid === app) - Number(a.pid === app))) kill(p.pid)
    await sleep(1000)
  }
  // With no daemon there is no address: a client must not send its key to whoever takes the port.
  rmSync(endpointFile, { force: true })
  return ours().map((p) => p.pid)
}

// ---- the start ----------------------------------------------------------------------------------

mkdirSync(home, { recursive: true })
mkdirSync(userDir, { recursive: true })
const previous = recorded().bench
if (previous && previous !== process.pid && processes().some((p) => p.pid === previous && p.cmd.includes('bench.mjs') && namesRoot(p.cmd))) {
  fail(`já há uma bancada nesta pasta (pid ${previous})`)
}
const leftovers = ours()
if (leftovers.length > 0) console.log(`sobras de uma bancada anterior, a parar: ${leftovers.map((p) => p.pid).join(', ')}`)
const stuck = await stopOurs()
if (stuck.length > 0) fail(`não consegui parar as sobras: ${stuck.join(', ')}`)

const { BeingRegistry, beingKeyPath } = await import('../../src/daemon/beings/registry.ts')
const registry = new BeingRegistry(home, (msg) => console.error(msg))
await registry.ready
const ISOLATED = { desks: 'own', house: 'no' }
for (const name of values.being ?? []) {
  if (!registry.list().some((b) => b.name === name.trim())) await registry.add(name, ISOLATED)
}
const TOTAL = { desks: 'all', house: 'yes' }
for (const name of values.total ?? []) {
  const known = registry.list().find((b) => b.name === name.trim())
  await (known ? registry.setReach(known.id, TOTAL) : registry.add(name, TOTAL))
}
const beings = registry.list()
if (beings.length === 0) fail('nenhum ser registrado: passe --being <Nome> ou --total <Nome>')

const main = join(tree, 'app', 'dist', 'main.cjs')
if (!existsSync(main)) fail(`falta ${main}: rode npm run app:build nesta árvore`)
const electron = createRequire(join(tree, 'package.json'))('electron')
const logFd = openSync(benchLog, 'a')
// The extra argument puts the root on the app's command line, which is how a later start knows the process as its own.
const app = spawn(electron, [main, `--bench-root=${root}`], { cwd: root, env: process.env, stdio: ['ignore', logFd, logFd], windowsHide: true })
closeSync(logFd)
const record = (tetherd) => writeFileSync(pidsFile, JSON.stringify({ bench: process.pid, app: app.pid, tetherd }) + '\n')
record()

let stopping
function stop(code, why) {
  stopping ??= (async () => {
    if (why) console.error(`bancada: ${why}`)
    const left = await stopOurs()
    if (left.length === 0) rmSync(pidsFile, { force: true })
    console.log(left.length === 0 ? 'bancada parada, nada dela ficou rodando' : `bancada parada, ainda rodando: ${left.join(', ')}`)
    process.exit(left.length === 0 ? code : 1)
  })()
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, () => stop(0))
app.on('error', (e) => stop(1, `o app não abriu (${e.code})`))
// A moment's wait: a signal that reaches the app and this process at once is a stop, not a death.
app.on('exit', (code) => setTimeout(() => stop(1, `o app morreu (código ${code}); ver ${benchLog}`), 500))

/** Any HTTP answer will do: with no key, the route says 401. */
async function routeAnswers() {
  try {
    const { url } = JSON.parse(readFileSync(endpointFile, 'utf8'))
    await (await fetch(`${url}/mcp/${beings[0].id}`, { method: 'POST', signal: AbortSignal.timeout(2000) })).arrayBuffer()
    return true
  } catch {
    return false
  }
}

let tetherd
for (const end = Date.now() + START_LIMIT_MS; !stopping; await sleep(500)) {
  tetherd = readPid(join(home, 'tetherd.pid'))
  if (tetherd && alive(tetherd) && await routeAnswers()) break
  if (Date.now() > end) stop(1, `o tether não respondeu em ${START_LIMIT_MS / 1000} s; ver ${benchLog} e ${join(home, 'tetherd.log')}`)
}
if (!stopping) {
  record(tetherd)
  console.log([
    'bancada no ar (Ctrl+C para parar)',
    `casa:      ${home}`,
    `endereço:  ${endpointFile}`,
    ...beings.map((b) => `chave:     ${beingKeyPath(home, b.id)}  (${b.id}, mesas: ${b.reach.desks === 'all' ? 'todas' : 'as dele'}, casa: ${b.reach.house === 'yes' ? 'sim' : 'não'})`),
    `log:       ${benchLog}`,
    `log tetherd: ${join(home, 'tetherd.log')}`,
    `pids:      bancada ${process.pid}, app ${app.pid}, tetherd ${tetherd}`,
  ].join('\n'))
  setInterval(() => { if (!alive(tetherd)) stop(1, `o tetherd (pid ${tetherd}) morreu; ver ${join(home, 'tetherd.log')}`) }, 2000)
}
