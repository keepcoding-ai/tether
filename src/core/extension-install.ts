// The extensions from outside on disk, as Electron main installs, updates and takes them out
// (app/main/extension-install.ts, one call at a time): a picked folder is copied to `<TETHER_HOME>/extensions/.staging/<token>/`,
// everything is checked on that copy, and installing is moving it to `<id>/<digest>/` and writing the registry
// (app/shared/installed-extensions.ts). What was shown is what gets installed, whatever happens to the folder meanwhile.
// A registry with something this tether does not understand is kept beside it before it is written over.
// What was installed may hold changes of the person's, so it is never deleted: it goes to the trash, or stays while that refuses.
// A build in the way of the same one waits in `.staging/<token>-old/<id>/<digest>/`, a path that says where it goes back to
// if the process falls before the new one is in its place. Only the copies not installed yet are deleted.
// Asynchronous fs only. An InstallError's message is for the person to read.
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, rename, rm, rmdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { ExtensionManifest } from '../../extensions/types.ts'
import { productPaneIdentities } from '../../app/shared/ext-catalog.ts'
import { manifestProblems, productClashes, wholeManifest, type ManifestProblem } from '../../app/shared/ext-manifest.ts'
import { HOST_FILE } from '../../app/shared/external-ext.ts'
import {
  EXTENSIONS_DIR, formerPanesOf, INSTALLED_FILE, isDigest, isExternalId, isFilePath, isHosts, isPlainObject, MANIFEST_FILE, readRegistry, registryText, reservedPartText, withoutPrevious,
  type InstalledEntry, type PaneIdentity, type RegistryContent, type RemovedEntry,
} from '../../app/shared/installed-extensions.ts'
import type { Executor } from '../exec/executor.ts'
import { isContent, realFileIn } from './installed-extensions.ts'

/** Where a copy waits for the answer. Not an id: those start with a letter. */
export const STAGING_DIR = '.staging'
export const MAX_FILES = 2_000
export const MAX_BYTES = 50 * 1024 * 1024
const MAX_MANIFEST_BYTES = 1024 * 1024
/** The names in the staging area: a copy, and what an install put aside. Anything else there is not ours to touch. */
const TOKEN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const ASIDE = '-old'
const COPY_CHUNK = 64 * 1024
/** Never part of an extension, whatever they are in the folder (`node_modules` is often a link). */
const SKIPPED: readonly string[] = ['.git', 'node_modules']
/** Its files are ESM, whatever a package.json above the tether's home says. */
const PACKAGE_TEXT = '{"type":"module"}'
/** Every pane the builds of an extension declared, as its entry knows them. */
const panesOf = (e: InstalledEntry): readonly PaneIdentity[] => [...e.paneTypes, ...(e.formerPanes ?? [])]
/** A rename Windows refuses while something (an antivirus) still reads the files just written. */
const BUSY: readonly string[] = ['EPERM', 'EBUSY', 'EACCES']
const RENAME_PAUSES_MS = [50, 100, 200, 400, 800]

export class InstallError extends Error {}

const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code
const isMissing = (e: unknown): boolean => codeOf(e) === 'ENOENT'

/** An error of the disk in words that say what to do; an InstallError already does. */
export function installMessage(e: unknown): string {
  if (e instanceof InstallError) return e.message
  const code = codeOf(e)
  if (code === 'ENOENT') return 'A pasta, ou um arquivo dela, não existe mais.'
  if (code === 'ENOSPC') return 'Falta espaço no disco.'
  if (code !== undefined && BUSY.includes(code)) return 'O Windows não deixou ler ou gravar os arquivos. Feche os programas que usam a pasta e tente de novo.'
  return `Não deu certo: ${e instanceof Error ? e.message : String(e)}`
}

export interface StagedExtension {
  token: string
  source: string
  manifest: ExtensionManifest
  digest: string
  files: Readonly<Record<string, string>>
}

export type Stage = { staged: StagedExtension } | { problems: readonly ManifestProblem[]; name?: string }

/** What tells one build from another: the start of the sha256 of its files' names and sums. */
export function digestOf(files: Readonly<Record<string, string>>): string {
  const sorted = Object.keys(files).sort().map(name => [name, files[name]])
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 16)
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

const statOf = (path: string): Promise<Stats | undefined> => lstat(path).catch((e: unknown) => { if (isMissing(e)) return undefined; throw e })

/** The files of a folder that make an extension, relative and with `/`; refuses a link, a name that could not be installed, and more than the limits. */
async function filesIn(root: string): Promise<string[]> {
  const files: string[] = []
  const folders = ['']
  let bytes = 0
  for (let at = 0; at < folders.length; at++) {
    const folder = folders[at]!
    for (const e of await readdir(join(root, folder), { withFileTypes: true })) {
      if (SKIPPED.includes(e.name.toLowerCase())) continue
      const path = folder === '' ? e.name : `${folder}/${e.name}`
      if (e.isSymbolicLink()) throw new InstallError(`A pasta tem um atalho que leva para outro lugar (${path}). Troque-o pelos arquivos e tente de novo.`)
      if (!isFilePath(path)) throw new InstallError(`Este nome de arquivo não pode ser instalado: ${path}${reservedPartText(path) ? ` (${reservedPartText(path)})` : ''}`)
      if (e.isDirectory()) folders.push(path)
      else if (e.isFile()) { files.push(path); bytes += (await lstat(join(root, path))).size }
      else throw new InstallError(`${path} não é um arquivo comum.`)
      if (files.length > MAX_FILES || folders.length > MAX_FILES) throw new InstallError(`A pasta tem mais de ${MAX_FILES.toLocaleString('pt-BR')} arquivos. Escolha só a pasta da extensão.`)
      if (bytes > MAX_BYTES) throw new InstallError(`A pasta passa de ${MAX_BYTES / 1024 / 1024} MB. Escolha só a pasta da extensão.`)
    }
  }
  return files.sort()
}

async function sumsOf(root: string): Promise<Record<string, string>> {
  const out: [string, string][] = []
  for (const file of await filesIn(root)) out.push([file, await sha256Of(join(root, file))])
  return Object.fromEntries(out)
}

/**
 * Copies the content of a file to a new one, and nothing else of it: a copy made by the system would bring the NTFS alternate
 * streams along, which no sum sees. Outside Windows it stays executable. A link put in its place after the folder was read is refused.
 */
async function copyContent(from: string, to: string): Promise<void> {
  const input = await open(from, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)) // no such flag on Windows: hence the look below
  try {
    const [opened, named] = [await input.stat({ bigint: true }), await lstat(from, { bigint: true })]
    if (!opened.isFile() || !named.isFile() || opened.ino !== named.ino || opened.dev !== named.dev) throw new InstallError('A pasta mudou durante a cópia. Tente de novo.')
    const output = await open(to, 'wx', 0o666 | (Number(opened.mode) & 0o111))
    try {
      const chunk = Buffer.allocUnsafe(COPY_CHUNK)
      for (;;) {
        const { bytesRead } = await input.read(chunk, 0, chunk.length, null)
        if (bytesRead === 0) break
        await output.writeFile(chunk.subarray(0, bytesRead)) // all of it, from where the last one ended
      }
    } finally { await output.close() }
  } finally { await input.close() }
}

async function move(from: string, to: string): Promise<void> {
  for (let tried = 0; ; tried++) {
    try { await rename(from, to); return } catch (e) {
      if (tried >= RENAME_PAUSES_MS.length || !BUSY.includes(codeOf(e) ?? '')) throw e
      await new Promise(r => setTimeout(r, RENAME_PAUSES_MS[tried]))
    }
  }
}

export interface ExtensionFolderDeps {
  home: string
  exec: Pick<Executor, 'run'>
  /** The ids that are not theirs to use: the product's. */
  taken: ReadonlySet<string>
  /** Takes a folder to the trash; a refusal throws and leaves it whole. */
  trash(path: string): Promise<void>
  log(msg: string): void
  now?(): number
}

/** The registry as it was read, with its own text. */
export interface Registry extends RegistryContent { text?: string }

/** Two separators in any mix open a network or device path (`\\srv\x`, `//srv/x`, `\\?\UNC\..`, `\\.\..`). */
export function isNetworkPath(path: string): boolean {
  return /^[\\/]{2}/.test(path)
}

const NETWORK_FOLDER = 'Esta pasta está na rede, e uma extensão só se instala de uma pasta deste computador. Copie-a para cá e escolha a cópia.'

/** Refuses before any disk access: the first lstat on a network path already opens a connection and may hand over the person's credentials. `resolve` too, since a rooted or relative path becomes UNC when the working folder is. */
function refuseNetwork(path: string): void {
  if (isNetworkPath(path) || isNetworkPath(resolve(path))) throw new InstallError(NETWORK_FOLDER)
}

export class ExtensionFolder {
  readonly base: string
  private readonly staging: string
  private readonly deps: ExtensionFolderDeps
  private readonly now: () => number

  constructor(deps: ExtensionFolderDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.base = join(deps.home, EXTENSIONS_DIR)
    this.staging = join(this.base, STAGING_DIR)
  }

  /** The registry on disk now; an empty one when there is none. A file that cannot be read throws: it is not an empty one. */
  async registry(): Promise<Registry> {
    let text: string
    try { text = await readFile(join(this.base, INSTALLED_FILE), 'utf8') } catch (e) {
      if (isMissing(e)) return { entries: [], removed: [], failed: [], unread: [], lossy: false }
      throw e
    }
    return { ...readRegistry(text), text }
  }

  /** Whether a path is a folder (or a link to one, which `stage` refuses with its reason). */
  async isFolder(path: string): Promise<boolean> {
    refuseNetwork(path)
    const s = await statOf(path)
    return s !== undefined && (s.isDirectory() || s.isSymbolicLink())
  }

  // ---------- the copy ----------

  /** Copies a folder to the staging area and checks the copy. `as`: the id it has to be of (an update). */
  async stage(source: string, as?: string): Promise<Stage> {
    refuseNetwork(source)
    const root = await statOf(source)
    if (!root) throw new InstallError('A pasta não existe mais.')
    if (root.isSymbolicLink()) throw new InstallError('Esta pasta é um atalho que leva para outro lugar. Escolha a pasta de verdade.')
    if (!root.isDirectory()) throw new InstallError('Escolha uma pasta.')
    if (!(await statOf(join(source, MANIFEST_FILE)))) throw new InstallError(`Esta pasta não tem um ${MANIFEST_FILE}. Escolha a pasta da extensão.`)
    const files = await filesIn(source)
    const token = randomUUID()
    const dir = join(this.staging, token)
    try {
      await mkdir(dir, { recursive: true })
      const made = new Set<string>()
      for (const file of files) {
        const to = join(dir, file)
        if (!made.has(dirname(to))) { made.add(dirname(to)); await mkdir(dirname(to), { recursive: true }) }
        await copyContent(join(source, file), to)
      }
      const sums = await sumsOf(dir)
      const read = await this.check(dir, sums, as)
      if ('problems' in read) { await this.discard(token); return read }
      return { staged: { token, source, manifest: read.manifest, digest: digestOf(sums), files: sums } }
    } catch (e) {
      await this.discard(token)
      throw e
    }
  }

  private async check(dir: string, files: Readonly<Record<string, string>>, as: string | undefined): Promise<{ manifest: ExtensionManifest } | { problems: ManifestProblem[]; name?: string }> {
    const wrong = (cause: string): { problems: ManifestProblem[] } => ({ problems: [{ field: MANIFEST_FILE, cause }] })
    if (!Object.hasOwn(files, MANIFEST_FILE)) return wrong('não foi copiado: ele precisa estar na raiz da pasta')
    const path = join(dir, MANIFEST_FILE)
    if ((await lstat(path)).size > MAX_MANIFEST_BYTES) return wrong('passa de 1 MB')
    let data: unknown
    try { data = JSON.parse(await readFile(path, 'utf8')) } catch (e) { return wrong(`não é um JSON válido: ${(e as Error).message}`) }
    const problems = manifestProblems(data)
    const m: Record<string, unknown> = isPlainObject(data) ? data : {}
    // The id of one the product has is told below, as taken.
    problems.push(...productClashes(data, productPaneIdentities()).filter(p => !(p.field === 'id' && typeof m.id === 'string' && this.deps.taken.has(m.id))))
    if (typeof m.id === 'string') {
      if (this.deps.taken.has(m.id)) problems.push({ field: 'id', cause: `"${m.id}" já é de uma extensão do Tether: escolha outro` })
      else if (as !== undefined && m.id !== as) problems.push({ field: 'id', cause: `esta pasta é de "${m.id}", e a extensão a atualizar é "${as}"` })
    }
    if (isHosts(m.hosts)) for (const host of m.hosts) if (!Object.hasOwn(files, HOST_FILE[host])) problems.push({ field: 'hosts', cause: `falta o arquivo ${HOST_FILE[host]}` })
    if (!problems.length) return { manifest: wholeManifest(data) }
    return { problems, ...(typeof m.displayName === 'string' && m.displayName.trim() ? { name: m.displayName } : {}) }
  }

  /** Drops a copy. One that stays (a file in use) goes at the next start. */
  async discard(token: string): Promise<void> { await this.drop(join(this.staging, token)) }

  /**
   * What a process that fell left behind; nothing else may be staging. A build put aside goes back when its place is empty, or
   * to the trash when another took it; the copies go. What has another name, or is a link, stays.
   */
  async sweep(): Promise<void> {
    const area = await statOf(this.staging)
    if (!area) return
    if (!area.isDirectory()) { this.deps.log(`extensões de fora: ${this.staging} não é uma pasta de verdade; não mexi nela`); return }
    const found = await readdir(this.staging, { withFileTypes: true })
    const aside: { id: string; digest: string; path: string; at: number }[] = []
    for (const e of found) {
      if (!e.isDirectory() || !e.name.endsWith(ASIDE) || !TOKEN.test(e.name.slice(0, -ASIDE.length))) continue
      const top = join(this.staging, e.name)
      for (const x of await readdir(top, { withFileTypes: true })) {
        if (!x.isDirectory() || !isExternalId(x.name)) continue
        const at = (await lstat(join(top, x.name))).mtimeMs // when the build came in
        for (const d of await readdir(join(top, x.name), { withFileTypes: true })) {
          if (d.isDirectory() && isDigest(d.name)) aside.push({ id: x.name, digest: d.name, path: join(top, x.name, d.name), at })
        }
        await this.dropEmpty(join(top, x.name))
      }
      await this.dropEmpty(top)
    }
    // Two of the same build: the one put aside last is the one that was in place.
    for (const { id, digest, path } of aside.sort((a, b) => b.at - a.at)) await this.settleAside(id, digest, path)
    for (const e of found) if (TOKEN.test(e.name)) await this.drop(join(this.staging, e.name))
  }

  private async settleAside(id: string, digest: string, path: string): Promise<void> {
    const dir = this.folderOf({ id, digest })
    try {
      const parent = await statOf(dirname(dir))
      if (parent && !parent.isDirectory()) throw new Error(`${dirname(dir)} não é uma pasta de verdade`)
      if (await statOf(dir)) { await this.trashAside(path); return }
      await mkdir(dirname(dir), { recursive: true })
      await move(path, dir)
      this.deps.log(`extensão ${id}: a instalação parou no meio; os arquivos de antes voltaram ao lugar (${digest})`)
    } catch (e) {
      this.deps.log(`extensão ${id}: os arquivos de antes não voltaram ao lugar e continuam em ${path}: ${installMessage(e)}`)
      return
    }
    await this.dropAsideFolders(path)
  }

  /** Takes a folder that was installed to the trash; one it refuses stays for the next start. Answers whether it went. */
  private async toTrash(path: string): Promise<boolean> {
    try {
      if (!(await lstat(path)).isDirectory()) throw new Error('não é uma pasta de verdade')
      await this.deps.trash(path)
      return true
    } catch (e) {
      this.deps.log(`extensões de fora: ${path} não foi para a Lixeira e ficou onde está: ${installMessage(e)}`)
      return false
    }
  }

  private async trashAside(path: string): Promise<void> { if (await this.toTrash(path)) await this.dropAsideFolders(path) }

  /** The `<token>-old/<id>/` a build left. */
  private async dropAsideFolders(path: string): Promise<void> {
    await this.dropEmpty(dirname(path))
    await this.dropEmpty(dirname(dirname(path)))
  }

  /** Only an empty folder goes. */
  private async dropEmpty(path: string): Promise<void> { await rmdir(path).catch(() => { /* something is in it */ }) }

  /** Deletes for good: only for a copy that was never installed. */
  private async drop(path: string): Promise<void> { await rm(path, { recursive: true, force: true }).catch(() => { /* tried again at the next start */ }) }

  // ---------- what is installed ----------

  folderOf(e: Pick<InstalledEntry, 'id' | 'digest'>): string { return join(this.base, e.id, e.digest) }

  /** Whether every file of an installed build is there with the content it was installed with. */
  async isIntact(e: InstalledEntry): Promise<boolean> {
    const dir = this.folderOf(e)
    for (const [file, sum] of Object.entries(e.files)) {
      const path = await realFileIn(dir, file)
      if (path === undefined || await sha256Of(path).catch(() => undefined) !== sum) return false
    }
    return Object.hasOwn(e.files, MANIFEST_FILE)
  }

  /** The manifest of an installed build; undefined when it is not there as it was installed. */
  async manifestOf(e: InstalledEntry): Promise<ExtensionManifest | undefined> {
    try {
      const body = await readFile(join(this.folderOf(e), MANIFEST_FILE))
      return isContent(body, e.files[MANIFEST_FILE] ?? '') ? wholeManifest(JSON.parse(body.toString('utf8'))) : undefined
    } catch { return undefined }
  }

  /** Puts a copy in its place, over the build `from` (its digest; undefined: the id was not installed) that the person was shown. */
  async install(staged: StagedExtension, from: string | undefined): Promise<InstalledEntry> {
    const { token, source, manifest, digest, files } = staged
    const { id, displayName, hosts, version } = manifest
    const reg = await this.registry()
    const current = reg.entries.find(e => e.id === id)
    if (current?.digest !== from) throw new InstallError('As extensões instaladas mudaram enquanto você olhava. Escolha a pasta de novo.')
    const copy = join(this.staging, token)
    if (digestOf(await sumsOf(copy)) !== digest) throw new InstallError('Os arquivos conferidos mudaram antes de instalar. Escolha a pasta de novo.')
    await this.deps.exec.run('writeTextAtomicDir', [join(this.base, 'package.json'), PACKAGE_TEXT])
    const entry: InstalledEntry = {
      id, displayName, hosts: [...hosts],
      paneTypes: (manifest.contributes?.paneTypes ?? []).map(({ id, idPrefix, component, tabComponent }) => ({ id, idPrefix, component, tabComponent })),
      version, digest, source, installedAt: new Date(this.now()).toISOString(), files,
    }
    const left = reg.removed.find(r => r.id === id)
    const former = formerPanesOf(entry.paneTypes, current ? panesOf(current) : left?.paneTypes ?? [])
    if (former.length) entry.formerPanes = former
    const previous = current && current.digest !== digest ? withoutPrevious(current) : current?.previous
    if (previous && previous.digest !== digest) entry.previous = previous
    await mkdir(join(this.base, id), { recursive: true })
    const dir = this.folderOf(entry)
    const aside = join(this.staging, `${token}${ASIDE}`, id, digest)
    // The same build may be there already: what the previous version left, or files that changed since.
    const there = (await statOf(dir)) !== undefined
    if (there) {
      await mkdir(dirname(aside), { recursive: true })
      try { await move(dir, aside) } catch (e) { await this.dropAsideFolders(aside); throw e }
    }
    try { await move(copy, dir) } catch (e) {
      if (there) await this.settleAside(id, digest, aside)
      throw e
    }
    // A fall or an error from here on leaves the new build in place and the old one aside, for the next start to take to the trash.
    await this.put(reg, id, entry)
    if (there) await this.trashAside(aside)
    return entry
  }

  /** The build that going back puts in place, with its files as they were installed and fit for this tether. */
  async previous(id: string): Promise<{ reg: Registry; current: InstalledEntry; before: InstalledEntry; manifest: ExtensionManifest }> {
    const reg = await this.registry()
    const current = reg.entries.find(e => e.id === id)
    if (!current) throw new InstallError('Esta extensão não está mais instalada.')
    const before = current.previous
    if (!before) throw new InstallError('Não há versão anterior guardada.')
    const manifest = await this.isIntact(before) ? await this.manifestOf(before) : undefined
    if (!manifest) throw new InstallError('Os arquivos da versão anterior sumiram ou mudaram. Nada foi trocado.')
    if (manifestProblems(manifest).length) throw new InstallError('A versão anterior não serve para este Tether. Nada foi trocado.')
    return { reg, current, before, manifest }
  }

  /** Swaps a build and the one before it, which has to be `digest`. */
  async revert(id: string, digest: string): Promise<{ entry: InstalledEntry; manifest: ExtensionManifest }> {
    const { reg, current, before, manifest } = await this.previous(id)
    if (before.digest !== digest) throw new InstallError('A versão anterior guardada agora é outra. Nada foi trocado. Tente de novo.')
    const { formerPanes: _formerPanes, ...build } = before
    const former = formerPanesOf(before.paneTypes, panesOf(current))
    const entry: InstalledEntry = { ...build, ...(former.length ? { formerPanes: former } : {}), previous: withoutPrevious(current) }
    await this.put(reg, id, entry)
    return { entry, manifest }
  }

  /** Takes an extension out: its folder to the trash first, so a refusal loses nothing, then the registry. */
  async remove(id: string): Promise<void> {
    const reg = await this.registry()
    const entry = reg.entries.find(e => e.id === id)
    if (!entry && !reg.unread.some(raw => isPlainObject(raw) && raw.id === id)) throw new InstallError('Esta extensão não está mais instalada.')
    const dir = join(this.base, id)
    if (await statOf(dir)) {
      try { await this.deps.trash(dir) } catch { throw new InstallError('O Windows não deixou levar a pasta dela para a Lixeira. Nada foi tirado: feche o que usa a pasta e tente de novo.') }
    }
    // Panes of an id that is the product's are the product's.
    const left: RemovedEntry | undefined = entry && !this.deps.taken.has(id)
      ? { id, displayName: entry.displayName, version: entry.version, hosts: entry.hosts, paneTypes: panesOf(entry), removedAt: new Date(this.now()).toISOString() }
      : undefined
    await this.put(reg, id, undefined, left)
  }

  /** Writes the registry with `entry` (or nothing) in the place of everything it says of `id`. */
  private async put(reg: Registry, id: string, entry: InstalledEntry | undefined, left?: RemovedEntry): Promise<void> {
    const unread = reg.unread.filter(raw => !(isPlainObject(raw) && raw.id === id))
    if (reg.text !== undefined && (reg.lossy || unread.length !== reg.unread.length)) {
      const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, '-')
      await this.deps.exec.run('writeTextAtomicDir', [join(this.base, `installed-${stamp}.bak.json`), reg.text])
    }
    const text = registryText({
      entries: [...reg.entries.filter(e => e.id !== id), ...(entry ? [entry] : [])],
      removed: [...reg.removed.filter(r => r.id !== id), ...(left ? [left] : [])],
      unread,
      userFoldersMoved: reg.userFoldersMoved,
    })
    await this.deps.exec.run('writeTextAtomicDir', [join(this.base, INSTALLED_FILE), text])
  }

  /** Takes to the trash the builds of the installed extensions that are neither the one installed, the one before it, nor `inUse` (`<id>/<digest>`). */
  async clean(inUse: ReadonlySet<string>): Promise<void> {
    const { entries } = await this.registry()
    for (const e of entries) {
      const dir = join(this.base, e.id)
      if (!(await statOf(dir))?.isDirectory()) continue
      for (const d of await readdir(dir, { withFileTypes: true })) {
        if (!d.isDirectory() || !isDigest(d.name) || d.name === e.digest || d.name === e.previous?.digest || inUse.has(`${e.id}/${d.name}`)) continue
        await this.toTrash(join(dir, d.name))
      }
    }
  }
}
