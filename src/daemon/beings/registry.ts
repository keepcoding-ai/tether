// The registry of beings: the autonomous agents outside the tether that the person registered, each with a key of its own.
// <home>/beings/beings.json keeps the sha256 digest of each key; the key itself lives only in <home>/beings/keys/<id>.key,
// a private file made the same way as tetherd.key. The key is a secret: it never goes into a return value, a log line, an
// error message or an argument of a command; only its file's path does.
import { createHash, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { fillKeyFile, prepareKeyFile } from '../pipe-key.ts'
import { BEING_ID_PREFIX, BEING_SLUG_MAX, isBeingId } from './id.ts'

export interface Being {
  id: string
  name: string
  /** Hex digest of the key. */
  sha256: string
  createdAt: string
}

export interface IssuedKey {
  being: Being
  /** Where the key was written; the being reads it from there. */
  keyPath: string
}

export type BeingChange = { type: 'added' | 'renewed' | 'removed'; being: Being }

const NAME_MAX = 80

export function beingsPath(home: string): string {
  return join(home, 'beings', 'beings.json')
}

export function beingKeyPath(home: string, id: string): string {
  return join(home, 'beings', 'keys', `${id}.key`)
}

const digest = (key: string): Buffer => createHash('sha256').update(key, 'utf8').digest()

function slugOf(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, BEING_SLUG_MAX).replace(/-+$/, '')
}

const isPort = (x: unknown): x is number => Number.isInteger(x) && (x as number) > 0 && (x as number) < 65536

interface Stored {
  beings: Map<string, Being>
  port: number | undefined
}

/** The content of beings.json, or why it cannot be used. One bad entry spoils the file: a rewrite would drop it. */
function parse(text: string): Stored | string {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return 'não é um JSON válido'
  }
  const { v, port, beings } = (raw ?? {}) as { v?: unknown; port?: unknown; beings?: unknown }
  if (v !== 1) return 'versão desconhecida'
  if (port !== undefined && !isPort(port)) return 'porta inválida'
  if (!Array.isArray(beings)) return 'falta a lista de seres'
  const found = new Map<string, Being>()
  for (const entry of beings as unknown[]) {
    const { id, name, sha256, createdAt } = (entry ?? {}) as Record<string, unknown>
    if (typeof id !== 'string' || !isBeingId(id) || found.has(id) || typeof name !== 'string'
      || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) || typeof createdAt !== 'string') {
      return 'há um registro de ser inválido'
    }
    found.set(id, { id, name, sha256, createdAt })
  }
  return { beings: found, port: port as number | undefined }
}

export class BeingRegistry {
  private beings = new Map<string, Being>()
  private savedPort: number | undefined
  private broken = false
  private readonly home: string
  private readonly path: string
  private readonly log: (msg: string) => void
  private readonly listeners = new Set<(change: BeingChange) => void>()
  /** Ids with a removal under way: their keys are already refused. */
  private readonly removing = new Set<string>()
  private queue: Promise<unknown>

  /** Resolves once the file on disk was read; before that, nobody verifies. */
  readonly ready: Promise<void>

  constructor(home: string, log: (msg: string) => void) {
    this.home = home
    this.path = beingsPath(home)
    this.log = log
    this.ready = this.load()
    this.queue = this.ready
  }

  list(): Being[] {
    return [...this.beings.values()].map((b) => ({ ...b }))
  }

  get(id: string): Being | undefined {
    const being = this.beings.get(id)
    return being && { ...being }
  }

  /** True only for the current key of a registered being. Anything else is false, never an error. */
  verify(id: string, key: string | undefined): boolean {
    const being = this.beings.get(id)
    if (!being || this.removing.has(id) || typeof key !== 'string' || key === '') return false
    return timingSafeEqual(Buffer.from(being.sha256, 'hex'), digest(key))
  }

  /** The MCP port to ask for again. */
  port(): number | undefined {
    return this.savedPort
  }

  setPort(port: number | undefined): Promise<void> {
    return this.serial(async () => {
      if (port !== undefined && !isPort(port)) throw new Error('porta inválida')
      await this.write(this.beings, port)
      this.savedPort = port
    })
  }

  add(name: string): Promise<IssuedKey> {
    return this.serial(async () => {
      const clean = name.trim()
      if (clean === '' || clean.length > NAME_MAX || /\p{Cc}/u.test(clean)) {
        throw new Error(`o nome de um ser precisa ter de 1 a ${NAME_MAX} caracteres, sem caracteres de controle`)
      }
      const slug = slugOf(clean)
      if (slug === '') throw new Error('o nome de um ser precisa ter pelo menos uma letra sem acento ou um número')
      const id = `${BEING_ID_PREFIX}${slug}`
      const other = this.beings.get(id)
      if (other) throw new Error(`já existe um ser com o id ${id} (${other.name}): escolha outro nome`)
      await this.assertWritable()
      const keyPath = beingKeyPath(this.home, id)
      const sha256 = await this.issueKey(keyPath)
      const being: Being = { id, name: clean, sha256, createdAt: new Date().toISOString() }
      try {
        await this.write(new Map(this.beings).set(id, being), this.savedPort)
      } catch (e) {
        await this.dropKey(keyPath)
        throw e
      }
      this.beings.set(id, being)
      this.emit('added', being)
      return { being: { ...being }, keyPath }
    })
  }

  /** A new key in the same file; the old one stops working. */
  renew(id: string): Promise<IssuedKey> {
    return this.serial(async () => {
      const current = this.beings.get(id)
      if (!current) throw new Error(isBeingId(id) ? `não existe o ser ${id}` : 'não existe um ser com esse id')
      await this.assertWritable()
      const keyPath = beingKeyPath(this.home, id)
      const being: Being = { ...current, sha256: await this.issueKey(keyPath) }
      // The key file already holds the new key: the record follows it even when the write below fails.
      this.beings.set(id, being)
      this.emit('renewed', being)
      await this.write(this.beings, this.savedPort)
      return { being: { ...being }, keyPath }
    })
  }

  /** Ends the being and its key. False when there is none. The key is refused from the call on, even if the write fails. */
  remove(id: string): Promise<boolean> {
    this.removing.add(id)
    return this.serial(async () => {
      const being = this.beings.get(id)
      if (!being) return false
      this.beings.delete(id)
      this.emit('removed', being)
      try {
        await this.write(this.beings, this.savedPort)
      } finally {
        await this.dropKey(beingKeyPath(this.home, id))
      }
      return true
    }).finally(() => this.removing.delete(id))
  }

  onDidChange(listener: (change: BeingChange) => void): IDisposable {
    this.listeners.add(listener)
    return toDisposable(() => { this.listeners.delete(listener) })
  }

  private emit(type: BeingChange['type'], being: Being): void {
    for (const listener of this.listeners) {
      try {
        listener({ type, being: { ...being } })
      } catch (e) {
        this.log(`beings: um ouvinte falhou: ${(e as Error).message}`)
      }
    }
  }

  /** One change at a time, after the first read; while the file is unreadable, each change tries it again and is refused. */
  private serial<T>(change: () => Promise<T>): Promise<T> {
    const done = this.queue.then(async () => {
      if (this.broken) await this.load()
      if (this.broken) throw this.unreadable()
      return change()
    })
    this.queue = done.catch(() => {})
    return done
  }

  private unreadable(): Error {
    return new Error(`não consigo ler ${this.path}: nada é gravado por cima. Corrija ou mova o arquivo e tente de novo`)
  }

  private async read(): Promise<Stored | string> {
    try {
      return parse(await readFile(this.path, 'utf8'))
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      return code === 'ENOENT' ? { beings: new Map(), port: undefined } : `erro de leitura (${code ?? 'desconhecido'})`
    }
  }

  private async load(): Promise<void> {
    const stored = await this.read()
    this.broken = typeof stored === 'string'
    if (typeof stored === 'string') {
      this.log(`beings: ${this.path} ilegível: ${stored}`)
      return
    }
    this.beings = stored.beings
    this.savedPort = stored.port
  }

  /** Refuses when the file on disk stopped being readable: it is never written over. */
  private async assertWritable(): Promise<void> {
    const stored = await this.read()
    if (typeof stored !== 'string') return
    this.log(`beings: ${this.path} ilegível: ${stored}`)
    throw this.unreadable()
  }

  /** Whole file, temp + rename. */
  private async write(beings: Map<string, Being>, port: number | undefined): Promise<void> {
    await this.assertWritable()
    const text = JSON.stringify({ v: 1, port, beings: [...beings.values()] })
    const tmp = `${this.path}.${process.pid}.tmp`
    try {
      await mkdir(dirname(this.path), { recursive: true })
      await writeFile(tmp, `${text}\n`)
      await rename(tmp, this.path)
    } catch (e) {
      this.log(`beings: não gravei ${this.path}: ${(e as Error).message}`)
      throw new Error(`não consegui gravar ${this.path}`, { cause: e })
    }
  }

  /** A new key in a private file at `keyPath`; only its digest comes back. */
  private async issueKey(keyPath: string): Promise<string> {
    const dir = dirname(keyPath)
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const key = await fillKeyFile(keyPath, await prepareKeyFile(dir, keyPath, this.log))
      return digest(key.toString('hex')).toString('hex')
    } catch (e) {
      this.log(`beings: não criei a chave em ${keyPath}: ${(e as Error).message}`)
      throw new Error(`não consegui criar o arquivo de chave privado em ${keyPath}: nada foi registrado ou trocado`, { cause: e })
    }
  }

  private async dropKey(keyPath: string): Promise<void> {
    await unlink(keyPath).catch((e: unknown) => {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.log(`beings: não apaguei ${keyPath}: ${(e as Error).message}`)
    })
  }
}
