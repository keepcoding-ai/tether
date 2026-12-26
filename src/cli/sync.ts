// `tether sync`: the person's profile (desks, profiles, agents' slots, preferences, shortcuts) kept in a git repo.
//   sync connect <url>      links this machine to the repo and runs the first sync
//   sync status [--json]    what is linked, what is pending, how the last sync went (no network)
//   sync now [--json]       one sync: send what changed here, bring what changed there
//   sync disconnect         unlinks (the files stay)
//   sync folder <slot> <dir> the folder of this machine a waiting pane lives in: its place gets it and the pane's slot is created
//                           (no network; the next sync sends what changed). Only the app or a terminal with the app closed.
//   sync passphrase <op>    the sync passphrase (src/core/sync/keyring.ts): set, unlock (a new machine), change, forgot.
//                           Typed hidden on a terminal, or as JSON on stdin with --stdin ({"passphrase", "next"}): never
//                           in argv or env. With --json it prints the outcome and stops (the app runs the cycle after);
//                           without, a sync follows so the ring reaches the remote.
// The engine runs in THIS process (the app's main and tetherd must stay free of synchronous fs). The desk arrangement
// (layout.json) belongs to the renderer while the app is open, so with the app open and no `--from-app` the command does
// not run the engine: it hands `tether://sync/now` to the app and waits for the report the app's own run leaves in
// <home>/sync-last.json. The app calls `tether sync now --from-app --json` itself, after making sure the renderer will not
// overwrite the arrangement, and reloads the window afterwards.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { SYNC_SIGN, SYNC_SIGN_EVERY_MS } from '../../app/shared/sync-sign.ts'
import { pidExists } from '../core/liveness.ts'
import { samePath, tetherHome, userDir } from '../core/paths.ts'
import { readProfiles } from '../core/profile-sync.ts'
import { storageRoots, SYNC_TRASH_DIR } from '../core/storage/areas.ts'
import { parseSyncConfig, type SyncConfig } from '../core/sync-config.ts'
import { createDiskPorts } from '../core/sync/disk-ports.ts'
import { createSyncEngine, FolderRefused, requestImport, type SyncEngine, type SyncReport } from '../core/sync/engine.ts'
import { systemKeyStore, type KeyStore } from '../core/sync/keystore.ts'
import { changePassphrase, forgotPassphrase, KeyringError, MIN_PASSPHRASE, setPassphrase, unlockPassphrase, type KeyringOpResult } from '../core/sync/keyring.ts'
import type { KdfParams } from '../core/sync/seal.ts'
import { SyncError, type SyncProvider } from '../core/sync/provider.ts'
import { createGitProvider, maskUrl, type GitProviderOpts } from '../core/sync/providers/git.ts'
import { askerFrom } from '../daemon/asker.ts'
import type { DaemonClient } from '../daemon/client.ts'
import { writeAtomicSync } from '../exec/atomic-write.ts'
import { removeBusy } from '../exec/atomic-write-async.ts'
import { parseArgs, UsageError } from './args.ts'
import { openTetherUrl } from './focus.ts'
import { actsAsPerson } from './own-slot.ts'

export const SYNC_USAGE = 'uso: tether sync connect <url> [--machine <rótulo>] | status [--json] | now [--json] | disconnect | folder <guia> <pasta> [--json] | passphrase <set|unlock|change|forgot> [--stdin] [--json]'
export const PASSPHRASE_USAGE = 'uso: tether sync passphrase <set|unlock|change|forgot> [--stdin] [--json]'
export const PASSPHRASE_OPS = ['set', 'unlock', 'change', 'forgot'] as const
export type PassphraseOp = typeof PASSPHRASE_OPS[number]

export const SYNC_LINK = 'tether://sync/now'
/** How long a command that handed the work to the app waits for its report. */
export const DELEGATE_WAIT_MS = 120_000
/** And the longest, while a sync is seen running (its lock). */
export const DELEGATE_MAX_MS = 11 * 60_000
/**
 * With the app open, one cycle sends for this long and leaves the rest to the next, which the app starts at once: it holds the
 * window's saves while the cycle runs.
 */
export const APP_PUSH_BUDGET_MS = 45_000

export interface SyncLast {
  at: string
  ok: boolean
  error?: { code: string; message: string }
  report: SyncReport | null
}

export interface SyncIo {
  out: (text: string) => void
  err: (text: string) => void
  env: NodeJS.ProcessEnv
  /** A connected tetherd, or undefined. Asked only when a run is about to start. */
  connect: () => Promise<DaemonClient | undefined>
  /** Writes the sign of life for the app that started this (app/shared/sync-sign.ts). Default: none. */
  sign?: (line: string) => void
  /** Defaults to tetherHome(env). */
  home?: string
  /** The person's home folder for the places that travel as "home"; default: the OS's (tests set their own). */
  homedir?: string
  /** Is the Electron app of this home open? Default: appIsOpen. */
  appRunning?: (home: string) => boolean
  /** Hands a tether:// link to the OS (the app). Default: openTetherUrl. */
  openLink?: (url: string) => Promise<void>
  createProvider?: (opts: GitProviderOpts) => SyncProvider
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** How long to wait for the app's report. */
  delegateWaitMs?: number
  pollMs?: number
  /** Where the sync key lives (default: the system's store for the home, keystore.ts). */
  keys?: KeyStore
  /** The scrypt cost of a new passphrase lock (tests use a cheap one). */
  kdf?: KdfParams
  /** All of stdin, for --stdin. Default: process.stdin. */
  readStdin?: () => Promise<string>
  /** Asks one secret without showing it. Default: the terminal in raw mode (refused without one). */
  promptSecret?: (label: string) => Promise<string>
}

// ---- files of the home -----------------------------------------------------------------------------------------------

const configPath = (home: string): string => join(home, 'sync.json')
const lastPath = (home: string): string => join(home, 'sync-last.json')
const lockPath = (home: string): string => join(home, 'sync.lock')
const trashDir = (home: string): string => join(home, SYNC_TRASH_DIR)

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined }
}

function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(join(file, '..'), { recursive: true })
  // tetherd, the app and an antivirus read these files too, and Windows refuses the rename meanwhile.
  writeAtomicSync(`${file}.${process.pid}.tmp`, file, JSON.stringify(value, null, 2) + '\n')
}

export function readSyncConfig(home: string): SyncConfig | undefined {
  return parseSyncConfig(readJson(configPath(home)))
}

export function readSyncLast(home: string): SyncLast | undefined {
  const doc = readJson(lastPath(home))
  if (!isObject(doc) || typeof doc.at !== 'string' || typeof doc.ok !== 'boolean') return undefined
  return doc as unknown as SyncLast
}

/** A short label for this machine, made once (hostname, lower case, letters digits and dashes). */
export function machineLabel(host: string = hostname()): string {
  const label = host.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32)
  return label || 'maquina'
}

// ---- one run at a time ------------------------------------------------------------------------------------------------

class SyncBusy extends Error {}

/** `<home>/sync.lock`: exclusive create holding our pid; the lock of a dead process is taken over. Returns the release. */
export function acquireSyncLock(home: string, pid: number = process.pid): () => void {
  const file = lockPath(home)
  mkdirSync(home, { recursive: true })
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFileSync(file, String(pid), { flag: 'wx' })
      return () => { try { if (readFileSync(file, 'utf8').trim() === String(pid)) rmSync(file, { force: true }) } catch { /* gone */ } }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    let owner = NaN
    try { owner = Number.parseInt(readFileSync(file, 'utf8').trim(), 10) } catch { /* vanished: try again */ }
    if (Number.isInteger(owner) && owner > 0 && pidExists(owner)) throw new SyncBusy(`outra sincronização está em andamento (processo ${owner}); espere ela terminar`)
    rmSync(file, { force: true }) // stale: its process is gone
  }
  throw new SyncBusy('não consegui reservar a sincronização (outra execução disputou a vez); tente de novo')
}

// ---- is the app open? ---------------------------------------------------------------------------------------------------

/**
 * Whether the Electron app of this home is running, read from Chromium's single-instance lock in `<home>/electron`
 * (the app's userData): on Windows the `lockfile` is held open by the app (and its helpers) so opening it for writing
 * fails with EBUSY; on macOS/Linux `SingletonLock` is a symlink to `<host>-<pid>`.
 */
export function appIsOpen(home: string, platform: NodeJS.Platform = process.platform): boolean {
  const dir = join(home, 'electron')
  if (platform === 'win32') {
    try {
      closeSync(openSync(join(dir, 'lockfile'), 'r+'))
      return false
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
    }
  }
  try {
    const pid = Number.parseInt(readlinkSync(join(dir, 'SingletonLock')).split('-').pop() ?? '', 10)
    return pidExists(pid)
  } catch { return false }
}

// ---- words ---------------------------------------------------------------------------------------------------------------

function clock(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** A one-line message for what a person does about the failure; credentials in any URL are masked. */
export function describeSyncError(e: unknown): { code: string; message: string } {
  if (e instanceof SyncError) {
    switch (e.code) {
      case 'git-missing': return { code: e.code, message: 'o git não está instalado (ou não está no PATH): instale o git e tente de novo' }
      case 'auth': return { code: e.code, message: 'o remoto recusou o acesso: entre no git desta máquina (credencial ou chave SSH) e tente de novo' }
      case 'timeout': return { code: e.code, message: e.message }
      case 'network': return { code: e.code, message: 'não consegui falar com o remoto: confira a URL e a conexão e tente de novo' }
      default: return { code: e.code, message: maskUrl(e.message) }
    }
  }
  return { code: 'error', message: maskUrl(e instanceof Error ? e.message : String(e)) }
}

export function describeReport(r: SyncReport, home: string, profileNames: ReadonlyMap<string, string> = new Map()): string {
  const lines: string[] = []
  if (r.connect) lines.push(r.connect.remoteEmpty ? 'Conectado. O remoto estava vazio: o seu perfil foi enviado.' : 'Conectado ao remoto.')
  const got: string[] = []
  if (r.applied.profiles) got.push('perfis')
  if (r.applied.layout) got.push(`mesas${r.arrivedDesks.length ? ` (${plural(r.arrivedDesks.length, 'nova', 'novas')})` : ''}`)
  if (r.applied.slots) got.push('terminais')
  if (r.applied.settings) got.push('preferências')
  if (r.applied.keybindings) got.push('atalhos')
  if (r.applied.habits) got.push('hábitos das mesas')
  lines.push(got.length ? `Chegou: ${got.join(', ')}.` : 'Nada novo chegou.')
  const sent = r.written.length + r.removed.length
  lines.push(r.pushed ? `Enviado: ${plural(sent, 'item', 'itens')}.` : sent > 0 ? 'Nada foi enviado ainda (veja acima).' : 'Nada a enviar.')
  for (const c of r.conflicts) lines.push(`Conflito em ${c.path}: valeu a versão do remoto${c.trashed ? `; a sua ficou na lixeira (${trashDir(home)})` : ''}.`)
  if (r.tooBig?.length) lines.push(`Grande demais para sincronizar (o limite é 95 MB por arquivo), só nesta máquina: ${r.tooBig.join(', ')}.`)
  if (r.pending.length) lines.push(`Aguardam uma pasta nesta máquina: ${r.pending.map((p) => `${p.slotId} (${p.place})`).join(', ')}.`)
  if (r.unmappedPlaces.length) lines.push(`Lugares sem pasta nesta máquina: ${r.unmappedPlaces.join(', ')}.`)
  for (const [id, names] of Object.entries(r.missingEnv)) {
    if (names.length) lines.push(`O perfil "${profileNames.get(id) ?? id}" precisa das variáveis de ambiente: ${names.join(', ')}.`)
  }
  if (r.behind) lines.push('O remoto continuou mudando durante o envio; rode de novo.')
  if (r.skipped.includes('layout')) lines.push('As mesas não foram sincronizadas: esta máquina ainda não tem um arranjo salvo (abra o app uma vez).')
  const others = r.skipped.filter((s) => s !== 'layout')
  if (others.length) lines.push(`Ignorados: ${others.join(', ')}.`)
  if (r.localHabits?.length) lines.push('Algumas pastas recentes de mesa não são caminhos absolutos e ficaram só nesta máquina.')
  if (r.leaks.length) lines.push(`Atenção: caminhos desta máquina apareceram em ${plural(r.leaks.length, 'lugar', 'lugares')} enviados.`)
  lines.push(...keyringLines(r))
  return lines.join('\n') + '\n'
}

/** What the report says about the sync passphrase and the fields that stayed sealed (never a key). */
export function keyringLines(r: Pick<SyncReport, 'keyring' | 'locked' | 'connect'>): string[] {
  const lines: string[] = []
  const k = r.keyring
  const locked = r.locked?.length ?? 0
  if (k?.state === 'none' && r.connect) lines.push('Sem senha da sincronização: endereço e título das abas não voltam numa máquina nova. Crie uma: tether sync passphrase set.')
  if (k?.state === 'needs-passphrase') {
    lines.push(k.changed
      ? 'A senha da sincronização foi trocada em outra máquina: digite a nova uma vez (tether sync passphrase unlock).'
      : 'Este repositório tem senha da sincronização: digite-a uma vez para abrir endereço e título das abas (tether sync passphrase unlock).')
  }
  if (k?.state === 'damaged' || k?.state === 'unavailable') lines.push(`Senha da sincronização: ${k.message ?? 'indisponível agora'}.`.replace(/\.\.$/, '.'))
  if (k?.gained) lines.push(`Chegaram ${plural(k.gained, 'chave', 'chaves')} da sincronização de outra máquina: o que estava cifrado com ${k.gained === 1 ? 'ela' : 'elas'} abriu.`)
  if (locked) lines.push(`${plural(locked, 'campo cifrado continua fechado', 'campos cifrados continuam fechados')} nesta máquina (aparece${locked === 1 ? '' : 'm'} como "cifrado").`)
  return lines
}

// ---- the command -----------------------------------------------------------------------------------------------------------

export async function cmdSync(argv: string[], io: SyncIo): Promise<number> {
  const a = parseArgs(argv, { valued: ['machine'], flags: ['json', 'from-app', 'stdin'] })
  const sub = a.positional[0]
  if (!sub) throw new UsageError(SYNC_USAGE)
  const home = io.home ?? tetherHome(io.env)
  const json = a.flags.has('json')
  const fromApp = a.flags.has('from-app')
  if (a.options.machine !== undefined && sub !== 'connect') throw new UsageError('--machine só vale com connect')
  if (fromApp && sub !== 'now' && sub !== 'connect' && sub !== 'passphrase' && sub !== 'folder') throw new UsageError('--from-app só vale com now')
  if (a.flags.has('stdin') && sub !== 'passphrase') throw new UsageError('--stdin só vale com passphrase')
  if ((sub === 'now' || sub === 'connect' || sub === 'passphrase' || sub === 'folder') && !(await personAsks(io, home))) {
    io.err('tether: a sincronização mexe nas mesas, nos perfis e nas guias da pessoa, e só ela a faz: nada foi feito. Peça a ela que sincronize pelo app ou por um terminal dela\n')
    return 1
  }
  switch (sub) {
    case 'connect': {
      if (a.positional.length !== 2 || !a.positional[1]!.trim()) throw new UsageError(SYNC_USAGE)
      const url = a.positional[1]!.trim()
      const existing = readSyncConfig(home)
      if (existing && existing.url !== url) {
        io.err(`tether: esta máquina já está conectada a ${maskUrl(existing.url)}; rode "tether sync disconnect" antes de trocar\n`)
        return 1
      }
      const machine = a.options.machine?.trim() ? machineLabel(a.options.machine) : existing?.machine ?? machineLabel()
      if (existing && wrongDir(io, existing)) return 1
      if (!existing) writeJsonAtomic(configPath(home), { provider: 'git', url, machine, pending: true, dir: storageRoots(io.env).sync } satisfies SyncConfig)
      return await runNow(io, home, json, fromApp)
    }
    case 'now':
      return await runNow(io, home, json, fromApp)
    case 'status':
      return await cmdStatus(io, home, json)
    case 'disconnect':
      return await cmdDisconnect(io, home)
    case 'folder': {
      const [, slotId, folder] = a.positional
      if (a.positional.length !== 3 || !slotId || !folder) throw new UsageError(SYNC_USAGE)
      return await cmdFolder(io, home, slotId, folder, json, fromApp)
    }
    case 'passphrase':
      return await cmdPassphrase(a.positional, a.flags.has('stdin'), io, home, json, fromApp)
    default:
      throw new UsageError(`subcomando desconhecido: ${sub}. ${SYNC_USAGE}`)
  }
}

/**
 * A run applies what came from the other machines through requests tetherd refuses to an agent (renames, habits), so it would
 * stop midway: known only after the merge, hence an agent's terminal is refused before anything is written.
 */
async function personAsks(io: SyncIo, home: string): Promise<boolean> {
  if (askerFrom(io.env, home) === undefined) return true
  const daemon = await io.connect()
  try { return actsAsPerson(home, io.env, daemon?.hello.acts) } finally { daemon?.close() }
}

/** A connection made from one sync folder never syncs from another (a second folder would overwrite the person's data). */
function wrongDir(io: SyncIo, cfg: SyncConfig): boolean {
  const dir = storageRoots(io.env).sync
  if (!cfg.dir || samePath(cfg.dir, dir)) return false
  io.err(`tether: a sincronização desta máquina usa a pasta ${cfg.dir}, mas este processo resolveu ${dir}; nada foi sincronizado\n`)
  return true
}

function providerFor(io: SyncIo, home: string, cfg: SyncConfig, app?: { continues: boolean }): SyncProvider {
  const make = io.createProvider ?? createGitProvider
  let signed = -Infinity
  const onSign = (): void => {
    const at = performance.now()
    if (at - signed < SYNC_SIGN_EVERY_MS) return
    signed = at
    io.sign?.(`${SYNC_SIGN}\n`)
  }
  return make({
    dir: storageRoots(io.env).sync, url: cfg.url, trashDir: trashDir(home), machine: cfg.machine,
    ...(app ? { onSign } : {}), ...(app?.continues ? { pushBudgetMs: APP_PUSH_BUDGET_MS } : {}),
  })
}

function show(io: SyncIo, home: string, last: SyncLast, json: boolean): number {
  if (json) io.out(maskUrl(JSON.stringify(last, null, 2)) + '\n')
  else if (last.ok && last.report) {
    const names = new Map(readProfiles(home).profiles.map((p) => [p.id, p.name]))
    io.out(maskUrl(describeReport(last.report, home, names)))
  } else io.err(`tether: a sincronização falhou: ${maskUrl(last.error?.message ?? 'erro desconhecido')}\n`)
  return last.ok ? 0 : 1
}

function engineFor(io: SyncIo, home: string, provider: SyncProvider, daemon: DaemonClient | undefined): SyncEngine {
  return createSyncEngine({
    dir: storageRoots(io.env).sync,
    home,
    provider,
    ports: createDiskPorts({ home, userDir: userDir(io.env), daemon }),
    ...(io.homedir ? { opts: { homedir: io.homedir } } : {}),
    ...(io.keys ? { keys: io.keys } : {}),
    // With no tetherd it stays in the engine's state for a next sync. Dropping it there would lose nothing either: an extension
    // reads its whole folder when it starts, and it only starts with tetherd.
    onArrived: async (extensions) => {
      if (!daemon) throw new Error('tetherd is not running')
      await daemon.request({ t: 'synced-arrived', extensions })
    },
  })
}

/** Not a sync: <home>/sync-last.json stays as it was, and a refusal is told only to who asked. */
async function cmdFolder(io: SyncIo, home: string, slotId: string, folder: string, json: boolean, fromApp: boolean): Promise<number> {
  const cfg = readSyncConfig(home)
  if (!cfg) { io.err('tether: a sincronização não está configurada; rode "tether sync connect <url>"\n'); return 1 }
  if (wrongDir(io, cfg)) return 1
  if (!fromApp && (io.appRunning ?? appIsOpen)(home)) { io.err('tether: o app está aberto: escolha a pasta no cartão da própria guia\n'); return 1 }
  let release: () => void
  try { release = acquireSyncLock(home) } catch (e) {
    if (e instanceof SyncBusy) { io.err(`tether: ${e.message}\n`); return 1 }
    throw e
  }
  const daemon = await io.connect()
  const at = new Date((io.now ?? Date.now)()).toISOString()
  try {
    const report = await engineFor(io, home, providerFor(io, home, cfg), daemon).giveFolder(slotId, folder)
    io.out(json ? maskUrl(JSON.stringify({ at, ok: true, report }, null, 2)) + '\n' : `Pasta escolhida: ${report.born.length === 1 ? 'a guia nasceu' : `${report.born.length} guias nasceram`} nesta máquina.\n`)
    return 0
  } catch (e) {
    const error = e instanceof FolderRefused ? { code: e.code, message: e.message } : describeSyncError(e)
    if (json) io.out(JSON.stringify({ at, ok: false, error, report: null }, null, 2) + '\n')
    else io.err(`tether: ${error.message}\n`)
    return 1
  } finally {
    daemon?.close()
    release()
  }
}

async function runNow(io: SyncIo, home: string, json: boolean, fromApp: boolean): Promise<number> {
  const cfg = readSyncConfig(home)
  if (!cfg) { io.err('tether: a sincronização não está configurada; rode "tether sync connect <url>"\n'); return 1 }
  if (wrongDir(io, cfg)) return 1
  if (!fromApp && (io.appRunning ?? appIsOpen)(home)) return await delegateToApp(io, home, json)
  let release: () => void
  try { release = acquireSyncLock(home) } catch (e) {
    if (e instanceof SyncBusy) { io.err(`tether: ${e.message}\n`); return 1 }
    throw e
  }
  const daemon = await io.connect()
  const now = io.now ?? Date.now
  try {
    // The push at the app's exit (no --json) has nobody to go on with the rest: it sends everything.
    const provider = providerFor(io, home, cfg, fromApp ? { continues: json } : undefined)
    const engine = engineFor(io, home, provider, daemon)
    let last: SyncLast
    try {
      // Connected = a repo with an origin; the first run, a vanished folder or a released origin go through connect.
      const linked = existsSync(join(storageRoots(io.env).sync, '.git')) && (await provider.status()).connected
      const report = linked ? await engine.sync() : await engine.connect()
      last = { at: new Date(now()).toISOString(), ok: true, report }
      // What the folder had is in the remote: the extensions that wait for it may look (synced.onDidSend). Missed, they look by themselves.
      if (!report.behind && !report.more) await daemon?.request({ t: 'synced-sent' }).catch(() => undefined)
      // The first success fixes the folder: an old sync.json without `dir` gains it here.
      if (cfg.pending || !cfg.dir) writeJsonAtomic(configPath(home), { provider: 'git', url: cfg.url, machine: cfg.machine, dir: cfg.dir ?? storageRoots(io.env).sync } satisfies SyncConfig)
    } catch (e) {
      const error = describeSyncError(e)
      // One that git left halfway keeps the link: the next sync goes on from there.
      if (cfg.pending && !(e instanceof SyncError && e.resumable)) {
        // A first connection that failed leaves no link: drop origin (the files stay) and sync.json.
        try { await engine.disconnect() } catch { /* nothing to unlink */ }
        await removeBusy(configPath(home))
        error.message = `${error.message.replace(/[.\s]+$/, "")}. Nada ficou conectado.`
      }
      last = { at: new Date(now()).toISOString(), ok: false, error, report: null }
    }
    writeJsonAtomic(lastPath(home), last)
    return show(io, home, last, json)
  } finally {
    daemon?.close()
    release()
  }
}

/** Whether a sync of this home is running (its lock, held by a living process). */
function syncRuns(home: string): boolean {
  try { return pidExists(Number.parseInt(readFileSync(lockPath(home), 'utf8').trim(), 10)) } catch { return false }
}

/** The app owns the arrangement: ask it to run the sync (it calls us back with --from-app) and print what it reports. */
async function delegateToApp(io: SyncIo, home: string, json: boolean): Promise<number> {
  const now = io.now ?? Date.now
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const started = now()
  const deadline = started + (io.delegateWaitMs ?? DELEGATE_WAIT_MS)
  try { await (io.openLink ?? openTetherUrl)(SYNC_LINK) } catch (e) {
    io.err(`tether: não consegui pedir ao app para sincronizar: ${(e as Error).message}\n`)
    return 1
  }
  for (;;) {
    const last = readSyncLast(home)
    if (last && Date.parse(last.at) >= started) return show(io, home, last, json)
    if (now() >= deadline && !(syncRuns(home) && now() < started + DELEGATE_MAX_MS)) {
      io.err(`tether: o app está aberto mas não respondeu em ${Math.round((io.delegateWaitMs ?? DELEGATE_WAIT_MS) / 1000)} s; confira se ele terminou de abrir e tente de novo\n`)
      return 1
    }
    await sleep(io.pollMs ?? 500)
  }
}

async function cmdStatus(io: SyncIo, home: string, json: boolean): Promise<number> {
  const cfg = readSyncConfig(home)
  const last = readSyncLast(home)
  if (!cfg) {
    io.out(json ? JSON.stringify({ connected: false }, null, 2) + '\n' : 'A sincronização não está configurada. Use: tether sync connect <url>\n')
    return 0
  }
  let st: { connected: boolean; dirty: number; ahead: number; behind: number } | undefined
  try { st = await providerFor(io, home, cfg).status() } catch { st = undefined }
  const url = maskUrl(cfg.url)
  if (json) {
    io.out(maskUrl(JSON.stringify({ connected: st?.connected ?? false, url, machine: cfg.machine, dirty: st?.dirty ?? 0, ahead: st?.ahead ?? 0, behind: st?.behind ?? 0, last: last ?? null }, null, 2)) + '\n')
    return 0
  }
  const lines = [
    `Sincronização: ${st?.connected ? 'conectada' : 'configurada, mas a pasta ainda não está ligada ao remoto (rode: tether sync now)'}`,
    `Remoto: ${url}`,
    `Máquina: ${cfg.machine}`,
  ]
  if (st) {
    lines.push(`Pendências locais: ${plural(st.dirty, 'arquivo', 'arquivos')}`)
    lines.push(`À frente do remoto: ${st.ahead} · atrás: ${st.behind}`)
  } else lines.push('Estado do repositório: indisponível agora.')
  if (last) lines.push(`Última sincronização: ${clock(last.at)} — ${last.ok ? 'deu certo' : `falhou: ${last.error?.message ?? 'erro desconhecido'}`}`)
  else lines.push('Última sincronização: nenhuma ainda.')
  io.out(maskUrl(lines.join('\n')) + '\n')
  return 0
}

async function cmdDisconnect(io: SyncIo, home: string): Promise<number> {
  const cfg = readSyncConfig(home)
  if (!cfg) { io.out('A sincronização já estava desconectada.\n'); return 0 }
  let release: () => void
  try { release = acquireSyncLock(home) } catch (e) {
    if (e instanceof SyncBusy) { io.err(`tether: ${e.message}\n`); return 1 }
    throw e
  }
  try {
    const engine = createSyncEngine({
      dir: storageRoots(io.env).sync,
      home,
      provider: providerFor(io, home, cfg),
      ports: createDiskPorts({ home, userDir: userDir(io.env) }),
    })
    await engine.disconnect()
    await removeBusy(configPath(home))
    io.out('Desconectado. Os seus arquivos e a pasta de sincronização ficaram como estão.\n')
    return 0
  } catch (e) {
    io.err(`tether: não consegui desconectar: ${describeSyncError(e).message}\n`)
    return 1
  } finally { release() }
}

// ---- the sync passphrase ---------------------------------------------------------------------------------------------------

interface PassInput { passphrase?: string; next?: string }

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(typeof c === 'string' ? Buffer.from(c) : c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

/** One line typed on the terminal without echo (raw mode); Ctrl+C cancels. */
function promptHidden(label: string): Promise<string> {
  const stdin = process.stdin
  if (!stdin.isTTY) return Promise.reject(new UsageError('não há terminal para digitar a senha sem mostrá-la: rode num terminal, ou passe {"passphrase": …} em JSON com --stdin'))
  process.stderr.write(label)
  stdin.setRawMode(true)
  stdin.setEncoding('utf8')
  stdin.resume()
  return new Promise((resolve, reject) => {
    let typed = ''
    const done = (): void => { stdin.off('data', onData); stdin.setRawMode(false); stdin.pause(); process.stderr.write('\n') }
    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') { done(); resolve(typed); return }
        if (ch === '\u0003') { done(); reject(new UsageError('cancelado')); return }
        if (ch === '\u007f' || ch === '\b') typed = [...typed].slice(0, -1).join('')
        else typed += ch
      }
    }
    stdin.on('data', onData)
  })
}

/** The secrets an op needs: from --stdin's JSON, or typed hidden (a new passphrase twice). Undefined: already reported. */
async function passInput(op: PassphraseOp, stdin: boolean, io: SyncIo): Promise<PassInput | undefined> {
  const needCurrent = op === 'unlock' || op === 'change'
  const needNext = op !== 'unlock'
  if (stdin) {
    let doc: unknown
    try { doc = JSON.parse(await (io.readStdin ?? readAllStdin)()) } catch { doc = undefined }
    if (!isObject(doc) || (needCurrent && typeof doc.passphrase !== 'string') || (needNext && typeof doc.next !== 'string')) {
      io.err(`tether: --stdin espera um JSON com ${[needCurrent ? '"passphrase"' : '', needNext ? '"next"' : ''].filter(Boolean).join(' e ')} (texto); nada foi alterado\n`)
      return undefined
    }
    return { ...(needCurrent ? { passphrase: doc.passphrase as string } : {}), ...(needNext ? { next: doc.next as string } : {}) }
  }
  const ask = io.promptSecret ?? promptHidden
  const out: PassInput = {}
  if (needCurrent) out.passphrase = await ask(op === 'change' ? 'Senha atual da sincronização: ' : 'Senha da sincronização: ')
  if (needNext) {
    io.err(op === 'set' || op === 'forgot'
      ? `Escolha a senha da sincronização (pelo menos ${MIN_PASSPHRASE} caracteres). Sem ela, endereço e título das abas não voltam numa máquina nova.\n`
      : `Escolha a senha nova (pelo menos ${MIN_PASSPHRASE} caracteres).\n`)
    const next = await ask('Senha nova: ')
    const again = await ask('Repita a senha nova: ')
    if (next !== again) { io.err('tether: as duas senhas não são iguais; nada foi alterado\n'); return undefined }
    out.next = next
  }
  return out
}

export function passphraseMessage(op: PassphraseOp, r: KeyringOpResult): string {
  switch (op) {
    case 'set': return 'Senha da sincronização criada. As chaves desta máquina vão para o repositório trancadas por ela: numa máquina nova, digite esta senha uma vez.'
    case 'unlock': return `Senha certa. Esta máquina abriu as chaves do repositório${r.gained ? ` (${plural(r.gained, 'chave nova', 'chaves novas')})` : ''} e não vai pedir a senha de novo.`
    case 'change': return 'Senha da sincronização trocada. As outras máquinas continuam funcionando; cada uma pede a senha nova uma vez para receber chaves novas.'
    case 'forgot': return `Senha nova criada${r.lost ? `. O que foi cifrado só com a senha antiga (${plural(r.lost, 'chave', 'chaves')}) continua ilegível aqui e aparece como "cifrado"; numa máquina que ainda tenha a senha antiga aberta, digite a senha nova para devolver essas chaves` : ''}. Daqui em diante vale a senha nova.`
  }
}

async function cmdPassphrase(positional: string[], stdin: boolean, io: SyncIo, home: string, json: boolean, fromApp: boolean): Promise<number> {
  const op = positional[1] as PassphraseOp | undefined
  if (positional.length !== 2 || !op || !PASSPHRASE_OPS.includes(op)) throw new UsageError(PASSPHRASE_USAGE)
  const cfg = readSyncConfig(home)
  if (!cfg) { io.err('tether: a sincronização não está configurada; rode "tether sync connect <url>" antes de criar a senha\n'); return 1 }
  if (wrongDir(io, cfg)) return 1
  const input = await passInput(op, stdin, io)
  if (!input) {
    if (json) io.out(JSON.stringify({ ok: false, op, error: { code: 'input', message: 'a senha não chegou como esperado; nada foi alterado' } }, null, 2) + '\n')
    return 1
  }
  let release: () => void
  try { release = acquireSyncLock(home) } catch (e) {
    if (e instanceof SyncBusy) { io.err(`tether: ${e.message}\n`); return 1 }
    throw e
  }
  let result: KeyringOpResult
  try {
    const d = { dir: storageRoots(io.env).sync, keys: io.keys ?? systemKeyStore(home), ...(io.kdf ? { kdf: io.kdf } : {}) }
    result = op === 'set' ? await setPassphrase(d, input.next!)
      : op === 'unlock' ? await unlockPassphrase(d, input.passphrase!)
      : op === 'change' ? await changePassphrase(d, input.passphrase!, input.next!)
      : await forgotPassphrase(d, input.next!)
    if (result.gained > 0) requestImport(home) // the keys that arrived open what the folder has sealed
  } catch (e) {
    // A KeyringError says the cause and the next step; anything else is reported by its kind only (it never carries a secret,
    // but an unexpected message is not repeated either).
    const error = e instanceof KeyringError ? { code: e.code, message: e.message } : { code: 'error', message: `a operação da senha falhou (${e instanceof Error ? e.name : 'erro'}); nada foi enviado ao remoto` }
    if (json) io.out(JSON.stringify({ ok: false, op, error }, null, 2) + '\n')
    else io.err(`tether: ${error.message}\n`)
    return 1
  } finally {
    input.passphrase = undefined
    input.next = undefined
    release()
  }
  const message = passphraseMessage(op, result)
  if (json) { io.out(JSON.stringify({ ok: true, op, gained: result.gained, sent: result.sent, ...(result.lost !== undefined ? { lost: result.lost } : {}), message }, null, 2) + '\n'); return 0 }
  io.out(message + '\n')
  if (fromApp) return 0
  return await runNow(io, home, false, false)
}
