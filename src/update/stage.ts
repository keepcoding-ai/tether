// Turns a manifest's zip asset into <root>/versions/<v>/: free disk, download, unpack into staging/<v>.tmp, check the tree
// against the zip's own listing, rename. An app layer holds only resources/: the rest of the tree is copied from the version
// that runs, when its Electron is the one the layer needs; else, or when the layer does not serve, the full zip. One update at
// a time (update.lock). Whatever is interrupted is resumed (the .part) or set aside (the .tmp) by the next call; the disk
// says where things stand, state.json only reports it. current.json is not touched: switching to the version is the apply step.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as nodeFs from 'node:fs'
import { mkdir, open, readdir, readFile, rename, stat, statfs, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { uptime } from 'node:os'
import { join, parse, relative } from 'node:path'
import { crc32 } from 'node:zlib'
import { system32 } from '../core/private-dir-core.ts'
import { BUSY_CODES, errorCode, removeBusy, writeAtomic } from '../exec/atomic-write-async.ts'
import { downloadAsset, DownloadError, sizeOf, type DownloadOptions } from './download.ts'
import { appExe } from './launch-command.ts'
import { isDir, lockPath, moveAside, partPath, readCurrent, stagingDir, trashDir, unpackDir, versionDir, versionsDir } from './layout.ts'
import type { AppLayer } from './manifest.ts'
import { updateUpdateState, type UpdateStaging } from './state.ts'

/** Unpacked bytes per packed byte, rounded up, for the check made before the zip can be read (measured: 2.6). */
export const UNPACK_FACTOR = 3
export const DISK_MARGIN = 200 * 1024 * 1024
/** An unreadable lock this young is one being written. */
const LOCK_WRITING_MS = 10_000
/** An antivirus scanning the fresh executables holds the folder for a while: about 25 s of tries. */
const RENAME_PAUSES_MS = [100, 200, 400, 800, 1600, 3200, 6400, 12_800]

export type StageErrorCode = 'locked' | 'disk' | 'unpack' | 'bad'

export class StageError extends Error {
  readonly code: StageErrorCode
  /** With `disk`: how many MB are missing. */
  readonly missingMB?: number
  constructor(code: StageErrorCode, message: string, missingMB?: number) {
    super(message)
    this.name = 'StageError'
    this.code = code
    if (missingMB !== undefined) this.missingMB = missingMB
  }
}

export interface StageOptions extends DownloadOptions {
  /** <TETHER_HOME>/update/state.json (state.ts updateStatePath). */
  statePath: string
  freeBytes?: (folder: string) => Promise<number>
  /** Unpacks `zip` into the empty folder `into`. */
  extract?: (zip: string, into: string) => Promise<void>
  now?: () => Date
  log?: (message: string) => void
  /** The smaller download, and the folder of the version whose runtime it goes over. */
  layer?: { asset: AppLayer; base: string }
}

// ---- the lock ---------------------------------------------------------------------------------------------------------

interface Holder { pid: number; token: string; at: number }

async function readHolder(path: string): Promise<Holder | undefined> {
  try {
    const text = await readFile(path, 'utf8')
    try {
      const h = JSON.parse(text) as Holder
      if (Number.isInteger(h.pid) && h.pid > 0 && typeof h.token === 'string' && /^[\w-]+$/.test(h.token)) return h
    } catch { /* half written */ }
    const at = Math.trunc((await stat(path)).mtimeMs)
    return { pid: 0, token: `unread-${at}`, at }
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return undefined
    throw e
  }
}

/** Whether the holder may still be working: its process exists and the machine did not restart since it took the lock. */
function alive({ pid, at }: Holder): boolean {
  if (pid === 0) return Date.now() - at < LOCK_WRITING_MS
  if (at < Date.now() - uptime() * 1000 - 60_000) return false // the pid is another process' by now
  try { process.kill(pid, 0); return true } catch (e) { return errorCode(e) === 'EPERM' }
}

const busy = (): StageError => new StageError('locked', 'outra atualização está em andamento; espere ela terminar')

/**
 * <root>/update.lock, holding our pid. A dead holder's lock is taken over by whoever creates the claim file of that very lock
 * first, so two processes never both take it. Returns the release; throws StageError('locked').
 */
export async function acquireUpdateLock(root: string): Promise<() => Promise<void>> {
  await mkdir(trashDir(root), { recursive: true })
  const path = lockPath(root)
  const mine: Holder = { pid: process.pid, token: randomUUID(), at: Date.now() }
  const text = JSON.stringify(mine)
  const release = async (): Promise<void> => {
    if ((await readHolder(path))?.token === mine.token) await removeBusy(path)
  }
  const create = async (file: string): Promise<boolean> => {
    try { await writeFile(file, text, { flag: 'wx' }); return true } catch (e) {
      if (errorCode(e) === 'EEXIST') return false
      throw e
    }
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await create(path)) return release
    const held = await readHolder(path)
    if (!held) continue // released meanwhile
    if (alive(held)) throw busy()
    for (let turn = 0; ; turn++) {
      const claim = join(trashDir(root), `lock-${held.token}.${turn}`)
      if (await create(claim)) break
      const claimant = await readHolder(claim)
      if (!claimant || alive(claimant)) throw busy() // a claimant that died passes the turn on
    }
    if ((await readHolder(path))?.token !== held.token) continue
    await writeAtomic(`${path}.${process.pid}.tmp`, path, text)
    return release
  }
  throw busy()
}

// ---- leftovers --------------------------------------------------------------------------------------------------------

/** Half-unpacked folders and, given the version wanted, the downloads of other versions. */
async function sweep(root: string, wanted: string | undefined, log: (message: string) => void): Promise<void> {
  let names: string[]
  try { names = await readdir(stagingDir(root)) } catch (e) {
    if (errorCode(e) === 'ENOENT') return
    throw e
  }
  for (const name of names) {
    if (!name.endsWith('.tmp') && !(wanted !== undefined && name.endsWith('.part') && name !== `${wanted}.part`)) continue
    try { await moveAside(root, join(stagingDir(root), name)) } catch (e) {
      log(`atualizações: não consegui separar ${name}: ${(e as Error).message}`)
    }
  }
}

/** At start: sets aside what an interrupted unpack left. Does nothing while an update holds the lock. */
export async function discardIncompleteStaging(root: string, log: (message: string) => void = () => {}): Promise<void> {
  let release: () => Promise<void>
  try { release = await acquireUpdateLock(root) } catch (e) {
    if (e instanceof StageError && e.code === 'locked') return
    throw e
  }
  try { await sweep(root, undefined, log) } finally { await release() }
}

// ---- the zip ----------------------------------------------------------------------------------------------------------

export interface ZipEntry { name: string; size: number; crc: number; folder: boolean }

const unpackFailed = (what: string): StageError => new StageError('unpack', `não consegui descompactar a atualização: ${what}`)

/** The zip's central directory (no zip64: the distributable is far below its limits). Names leaving the folder are refused. */
export async function zipEntries(zip: string): Promise<ZipEntry[]> {
  const file = await open(zip, 'r')
  try {
    const { size } = await file.stat()
    const tail = Buffer.alloc(Math.min(size, 22 + 0xffff))
    await file.read(tail, 0, tail.length, size - tail.length)
    let end = tail.length - 22
    while (end >= 0 && tail.readUInt32LE(end) !== 0x06054b50) end--
    if (end < 0) throw unpackFailed('o arquivo não é um zip')
    const count = tail.readUInt16LE(end + 10)
    const length = tail.readUInt32LE(end + 12)
    const offset = tail.readUInt32LE(end + 16)
    if (count === 0xffff || offset === 0xffffffff || offset + length > size) throw unpackFailed('zip64 ou diretório inválido')
    const directory = Buffer.alloc(length)
    await file.read(directory, 0, length, offset)
    const entries: ZipEntry[] = []
    for (let at = 0, i = 0; i < count; i++) {
      if (at + 46 > length || directory.readUInt32LE(at) !== 0x02014b50) throw unpackFailed('diretório do zip inválido')
      const nameLength = directory.readUInt16LE(at + 28)
      const name = directory.toString('utf8', at + 46, at + 46 + nameLength)
      if (/^([\\/]|[a-z]:)/i.test(name) || name.split(/[\\/]/).includes('..')) throw unpackFailed(`caminho recusado no zip: ${name}`)
      entries.push({ name, size: directory.readUInt32LE(at + 24), crc: directory.readUInt32LE(at + 16), folder: name.endsWith('/') })
      at += 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32)
    }
    return entries
  } finally { await file.close() }
}

/** Windows' own tar (bsdtar, also macOS') reads zip. It runs inside the destination, so no folder name reaches its arguments. */
function extractZip(zip: string, into: string): Promise<void> {
  const tar = process.platform === 'win32' ? system32('tar.exe') : 'tar'
  return new Promise((resolve, reject) => {
    execFile(tar, ['-xf', relative(into, zip)], { cwd: into, windowsHide: true }, (error, _out, stderr) => {
      if (error) reject(new Error(String(stderr).trim() || error.message))
      else resolve()
    })
  })
}

// Electron's fs reads *.asar as a folder; original-fs, which exists only inside Electron, reads the file.
export const diskFs = (): typeof nodeFs => process.versions.electron
  ? createRequire(typeof __filename === 'string' ? __filename : import.meta.url)('original-fs') as typeof nodeFs
  : nodeFs

/** Every entry of the zip is in `folder`, with its size and CRC-32. */
async function verifyTree(folder: string, entries: ZipEntry[]): Promise<void> {
  const fs = diskFs()
  for (const entry of entries) {
    const path = join(folder, entry.name)
    const found = await fs.promises.stat(path).catch(() => undefined)
    if (entry.folder) {
      if (!found?.isDirectory()) throw unpackFailed(`falta a pasta ${entry.name}`)
      continue
    }
    if (!found?.isFile() || found.size !== entry.size) throw unpackFailed(`${entry.name} falta ou está incompleto`)
    let crc = 0
    for await (const chunk of fs.createReadStream(path)) crc = crc32(chunk as Buffer, crc)
    if (crc !== entry.crc) throw unpackFailed(`${entry.name} está corrompido`)
  }
}

async function renameFolder(from: string, to: string): Promise<void> {
  for (let tried = 0; ; tried++) {
    try { return await rename(from, to) } catch (e) {
      if (tried >= RENAME_PAUSES_MS.length || !BUSY_CODES.has(errorCode(e) ?? '')) throw e
      await new Promise(resolve => { setTimeout(resolve, RENAME_PAUSES_MS[tried]) })
    }
  }
}

// ---- staging ----------------------------------------------------------------------------------------------------------

const freeOnDisk = async (folder: string): Promise<number> => {
  const s = await statfs(folder)
  return s.bavail * s.bsize
}

async function needSpace({ root, freeBytes = freeOnDisk }: StageOptions, needed: number): Promise<void> {
  const free = await freeBytes(root)
  if (free >= needed) return
  const missing = Math.ceil((needed - free) / (1024 * 1024))
  throw new StageError('disk', `faltam ${missing} MB no disco ${parse(root).root} para a atualização`, missing)
}

/** Reports the step in state.json, keeping what the checker wrote. Best effort; with no state yet there is nothing to add to. */
async function record(options: StageOptions, step: UpdateStaging['step'], failure?: unknown): Promise<void> {
  const staging: UpdateStaging = { version: options.version, step, at: (options.now?.() ?? new Date()).toISOString() }
  if (failure !== undefined) staging.error = { code: errorCode(failure) ?? 'unknown', message: (failure as Error).message }
  try { await updateUpdateState(options.statePath, before => before && { ...before, staging }) } catch (e) {
    options.log?.(`atualizações: o estado não foi gravado: ${(e as Error).message}`)
  }
}

// ---- the app layer ----------------------------------------------------------------------------------------------------

/** The Electron of a version folder, from the `version` file its distribution carries; undefined when it cannot be told. */
export async function runtimeElectron(folder: string): Promise<string | undefined> {
  try { return (await readFile(join(folder, 'version'), 'utf8')).trim().replace(/^v/, '') || undefined } catch (e) {
    if (errorCode(e) === 'ENOENT') return undefined
    throw e
  }
}

const RESOURCES = 'resources'
const isResources = (name: string): boolean => (process.platform === 'win32' ? name.toLowerCase() : name) === RESOURCES

/** What is in `base` apart from resources/, and its bytes. */
async function runtimeOf(base: string): Promise<{ names: string[]; bytes: number }> {
  const fs = diskFs()
  const size = async (path: string): Promise<number> => {
    const s = await fs.promises.stat(path)
    if (!s.isDirectory()) return s.size
    let total = 0
    for (const name of await fs.promises.readdir(path)) total += await size(join(path, name))
    return total
  }
  const names = (await fs.promises.readdir(base)).filter(name => !isResources(name))
  let bytes = 0
  for (const name of names) bytes += await size(join(base, name))
  return { names, bytes }
}

/** A layer brings resources/ and nothing else, so it never replaces a file of the runtime it goes over. */
function checkLayer(entries: ZipEntry[]): void {
  const stray = entries.find(e => !e.name.startsWith(`${RESOURCES}/`))
  if (stray) throw unpackFailed(`o pacote do app traz um arquivo fora de resources: ${stray.name}`)
  if (!entries.some(e => e.name === `${RESOURCES}/app.asar`)) throw unpackFailed('o pacote do app não traz resources/app.asar')
}

/** The files of `base` around the unpacked resources/. */
async function addRuntime(base: string, names: string[], into: string): Promise<void> {
  const fs = diskFs()
  try {
    for (const name of names) await fs.promises.cp(join(base, name), join(into, name), { recursive: true })
    await fs.promises.access(join(into, appExe()))
  } catch (e) {
    throw unpackFailed(`não consegui copiar o programa da versão atual: ${(e as Error).message}`)
  }
}

// ---- building a version -----------------------------------------------------------------------------------------------

/** versions/<v>/ from `options.asset`: the whole tree, or, with `base`, its resources/ over the runtime of `base`. */
async function build(options: StageOptions, target: string, base?: string): Promise<void> {
  const { root, version, asset, extract = extractZip, log = () => {} } = options
  const missing = Math.max(0, asset.size - (await sizeOf(partPath(root, version)) ?? 0))
  await needSpace(options, missing + asset.size * UNPACK_FACTOR + DISK_MARGIN)
  await record(options, 'downloading')
  const zip = await downloadAsset(options)
  await record(options, 'unpacking')
  const entries = await zipEntries(zip)
  if (base !== undefined) checkLayer(entries)
  const runtime = base === undefined ? undefined : await runtimeOf(base)
  await needSpace(options, entries.reduce((sum, e) => sum + e.size, 0) + (runtime?.bytes ?? 0) + DISK_MARGIN)
  const tmp = unpackDir(root, version)
  try { await mkdir(tmp) } catch (e) {
    if (errorCode(e) === 'EEXIST') throw unpackFailed('uma descompactação anterior ainda segura a pasta; tente de novo em instantes')
    throw e
  }
  try {
    await extract(zip, tmp)
    await record(options, 'verifying')
    await verifyTree(tmp, entries)
    if (base !== undefined && runtime) await addRuntime(base, runtime.names, tmp)
    await mkdir(versionsDir(root), { recursive: true })
    await renameFolder(tmp, target)
  } catch (e) {
    await moveAside(root, tmp).catch(aside => log(`atualizações: não consegui separar ${tmp}: ${(aside as Error).message}`))
    throw e instanceof StageError ? e : unpackFailed((e as Error).message)
  }
}

/** True when the version was built from the app layer. False: the full zip is the way. */
async function buildFromLayer(options: StageOptions, target: string): Promise<boolean> {
  const { root, version, layer, log = () => {} } = options
  if (!layer) return false
  const electron = await runtimeElectron(layer.base)
  if (electron !== layer.asset.electron) {
    log(`atualizações: a ${version} pede o Electron ${layer.asset.electron} e aqui roda o ${electron ?? 'desconhecido'}: baixando o pacote inteiro`)
    return false
  }
  try {
    await build({ ...options, asset: layer.asset }, target, layer.base)
    return true
  } catch (e) {
    // What is wrong with the layer itself; the network, the disk space and the lock would stop the full zip too.
    const bad = (e instanceof DownloadError && (e.code === 'hash' || e.code === 'http')) || (e instanceof StageError && e.code === 'unpack')
    if (!bad) throw e
    log(`atualizações: o pacote do app da ${version} não serviu (${(e as Error).message}): baixando o pacote inteiro`)
    await moveAside(root, partPath(root, version))
    return false
  }
}

/**
 * The folder of `version`, downloaded and unpacked if it is not there yet. Throws StageError, DownloadError or the disk's own
 * error; the failure is also left in state.json (except `locked`: that state belongs to who holds the lock).
 */
export async function stageUpdate(options: StageOptions): Promise<string> {
  const { root, version, log = () => {} } = options
  const target = versionDir(root, version)
  const release = await acquireUpdateLock(root)
  try {
    await sweep(root, version, log)
    if ((await readCurrent(root))?.bad.includes(version)) throw new StageError('bad', `a versão ${version} já falhou nesta máquina`)
    if (!(await isDir(target)) && !(await buildFromLayer(options, target))) await build(options, target)
    await record(options, 'ready')
    return target
  } catch (e) {
    await record(options, 'failed', e)
    throw e
  } finally {
    await release()
  }
}
