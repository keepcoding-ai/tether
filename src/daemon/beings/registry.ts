// The registry of beings: the registered autonomous agents outside the tether, each with a key of its own.
// <home>/beings/beings.json keeps the sha256 digest of each key; the key itself lives only in <home>/beings/keys/<id>.key,
// a private file made the same way as tetherd.key. The key is a secret: it never goes into a return value, a log line, an
// error message or an argument of a command; only its file's path does.
//
// The record also says how far the being reaches (`reach`), read by door/reach.ts at every question. The registry is changed by
// whoever has the person's power: the person, through the pipe's `being-*` requests (requests.ts, class `person` in
// asker-guard.ts), and a being of total reach (the kind `person` of reach.ts). An isolated being changes no record, not even its
// own. `add` defaults to the isolated reach: a caller that means more says so.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { fillKeyFile, prepareKeyFile } from '../pipe-key.ts'
import { checkedHome, homeLimits, homeRefusal, usableHome, type HomeLimits } from './home.ts'
import { BEING_ID_PREFIX, BEING_SLUG_MAX, isBeingId } from './id.ts'
import { readIdentity, type Identity } from '../users/identity.ts'

/** `desks`: its own desks and the panes in them, or every one there is. `house`: the tether itself (the kind `house` of reach.ts). */
export interface BeingReach { desks: 'own' | 'all'; house: 'no' | 'yes' }

export const ISOLATED: Readonly<BeingReach> = Object.freeze({ desks: 'own', house: 'no' })

export const isDesksReach = (v: unknown): v is BeingReach['desks'] => v === 'own' || v === 'all'
export const isHouseReach = (v: unknown): v is BeingReach['house'] => v === 'no' || v === 'yes'

/** What a record says of the reach; anything not whole and exact is the isolated one, never a part of it. */
function parseReach(v: unknown): BeingReach {
  const { desks, house } = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>
  return isDesksReach(desks) && isHouseReach(house) ? { desks, house } : { ...ISOLATED }
}

export interface Being {
  id: string
  name: string
  /** Hex digest of the key. */
  sha256: string
  createdAt: string
  reach: BeingReach
  /** The folder it attaches files from, besides those of its panes (home.ts); links resolved. Changed by whoever changes the reach. */
  home?: string
  /** Who it said it is when it connected (server.ts); it holds while the being is away. Absent: it never said. */
  identity?: Identity
}

export interface IssuedKey {
  being: Being
  /** Where the key was written; the being reads it from there. */
  keyPath: string
}

export type BeingChange = { type: 'added' | 'renewed' | 'removed' | 'reach' | 'home' | 'identity'; being: Being }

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

const noBeing = (id: string): Error => new Error(isBeingId(id) ? `não existe o ser ${id}` : 'não existe um ser com esse id')

/** `base` with the parts given in `change`; a value that is not one of the known ones is refused. */
function reachWith(base: Readonly<BeingReach>, change: Partial<BeingReach>): BeingReach {
  const { desks = base.desks, house = base.house } = change
  if (!isDesksReach(desks)) throw new Error('desks deve ser own (só as mesas dele) ou all (todas)')
  if (!isHouseReach(house)) throw new Error('house deve ser yes ou no')
  return { desks, house }
}

interface Stored {
  beings: Map<string, Being>
  port: number | undefined
}

/** The content of beings.json, or why it cannot be used. One bad entry spoils the file: a rewrite would drop it. */
function parse(text: string, limits: HomeLimits): Stored | string {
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
    const { id, name, sha256, createdAt, reach, home, identity } = (entry ?? {}) as Record<string, unknown>
    if (typeof id !== 'string' || !isBeingId(id) || found.has(id) || typeof name !== 'string'
      || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) || typeof createdAt !== 'string') {
      return 'há um registro de ser inválido'
    }
    const who = readIdentity(identity)
    // A home that could not be set is none, and so is an identity that could not be declared: `human` is never a being's.
    found.set(id, { id, name, sha256, createdAt, reach: parseReach(reach), ...(homeRefusal(home, limits) === undefined ? { home: home as string } : {}), ...(typeof who === 'string' || who.type === 'human' ? {} : { identity: who }) })
  }
  return { beings: found, port: port as number | undefined }
}

const copyOf = (b: Being): Being => ({ ...b, reach: { ...b.reach }, ...(b.identity ? { identity: { ...b.identity } } : {}) })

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
  private readonly limits: Promise<HomeLimits>
  /** Stands for the digest of a being that does not exist (`serverProof`). */
  private readonly nobody = randomBytes(32).toString('hex')

  /** Resolves once the file on disk was read; before that, nobody verifies. */
  readonly ready: Promise<void>

  constructor(home: string, log: (msg: string) => void) {
    this.home = home
    this.path = beingsPath(home)
    this.log = log
    this.limits = homeLimits(home)
    this.ready = this.load()
    this.queue = this.ready
  }

  /** How many are registered. */
  get size(): number { return this.beings.size }

  list(): Being[] {
    return [...this.beings.values()].map(copyOf)
  }

  has(id: string): boolean { return this.beings.has(id) }

  get(id: string): Being | undefined {
    const being = this.beings.get(id)
    return being && copyOf(being)
  }

  /** How far the being reaches now. One that is not registered, or is being removed, is isolated. */
  reachOf(id: string): Readonly<BeingReach> {
    return this.removing.has(id) ? ISOLATED : this.beings.get(id)?.reach ?? ISOLATED
  }

  /** True only for the current key of a registered being. Anything else is false, never an error. */
  verify(id: string, key: string | undefined): boolean {
    const being = this.beings.get(id)
    if (!being || this.removing.has(id) || typeof key !== 'string' || key === '') return false
    return timingSafeEqual(Buffer.from(being.sha256, 'hex'), digest(key))
  }

  /**
   * What the server answers to a client's challenge (server.ts): an HMAC whose key is the raw digest of the being's key. For an
   * id that is not registered, or is being removed, the same work over a random secret: the answer does not tell who exists.
   */
  serverProof(id: string, port: number, clientNonce: string, serverNonce: string): string {
    const sha256 = (this.removing.has(id) ? undefined : this.beings.get(id)?.sha256) ?? this.nobody
    return createHmac('sha256', Buffer.from(sha256, 'hex'))
      .update(`tether-being-server\n${id}\n${port}\n${clientNonce}\n${serverNonce}`).digest('hex')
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

  add(name: string, reach: Partial<BeingReach> = {}): Promise<IssuedKey> {
    return this.serial(async () => {
      const wanted = reachWith(ISOLATED, reach)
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
      const being: Being = { id, name: clean, sha256, createdAt: new Date().toISOString(), reach: wanted }
      try {
        await this.write(new Map(this.beings).set(id, being), this.savedPort)
      } catch (e) {
        await this.dropKey(keyPath)
        throw e
      }
      this.beings.set(id, being)
      this.emit('added', being)
      return { being: copyOf(being), keyPath }
    })
  }

  /** A new key in the same file; the old one stops working. */
  renew(id: string): Promise<IssuedKey> {
    return this.serial(async () => {
      const current = this.beings.get(id)
      if (!current) throw noBeing(id)
      await this.assertWritable()
      const keyPath = beingKeyPath(this.home, id)
      const being: Being = { ...current, sha256: await this.issueKey(keyPath) }
      // The key file already holds the new key: the record follows it even when the write below fails.
      this.beings.set(id, being)
      this.emit('renewed', being)
      await this.write(this.beings, this.savedPort)
      return { being: copyOf(being), keyPath }
    })
  }

  /**
   * Changes how far the being reaches; what is not given stays. It holds from the next question to reach.ts on. What is taken
   * back is gone even if the write fails; what is given holds only once it is on disk.
   */
  setReach(id: string, reach: Partial<BeingReach>): Promise<Being> {
    return this.serial(async () => {
      const current = this.beings.get(id)
      if (!current) throw noBeing(id)
      const { reach: had } = current
      const wanted = reachWith(had, reach)
      if (wanted.desks === had.desks && wanted.house === had.house) return copyOf(current)
      const being: Being = { ...current, reach: wanted }
      this.beings.set(id, { ...current, reach: { desks: had.desks === 'all' ? wanted.desks : 'own', house: had.house === 'yes' ? wanted.house : 'no' } })
      await this.write(new Map(this.beings).set(id, being), this.savedPort)
      this.beings.set(id, being)
      this.emit('reach', being)
      return copyOf(being)
    })
  }

  /**
   * Sets the being's home, or takes it away with `undefined`; refused (HomeRefused) when the folder cannot be one. The one it had
   * is gone even if the write fails; the new one holds only once it is on disk.
   */
  setHome(id: string, folder: string | undefined): Promise<Being> {
    return this.serial(async () => {
      const current = this.beings.get(id)
      if (!current) throw noBeing(id)
      const home = folder === undefined ? undefined : await checkedHome(folder, await this.limits)
      if (home === current.home) return copyOf(current)
      const { home: _had, ...bare } = current
      const being: Being = home === undefined ? bare : { ...bare, home }
      this.beings.set(id, bare)
      await this.write(new Map(this.beings).set(id, being), this.savedPort)
      this.beings.set(id, being)
      this.emit('home', being)
      return copyOf(being)
    })
  }

  /**
   * Keeps who the being says it is, already read by `readIdentity`. False, and nothing changes, when `taken` says the id is of
   * another; it is asked in the turn of this change, so of two beings that declare the same id at once only one gets it.
   */
  setIdentity(id: string, identity: Identity, taken: () => boolean): Promise<boolean> {
    return this.serial(async () => {
      const current = this.beings.get(id)
      if (!current) throw noBeing(id)
      if (taken()) return false
      const had = current.identity
      if (had && had.type === identity.type && had.id === identity.id && had.name === identity.name) return true
      const being: Being = { ...current, identity: { ...identity } }
      await this.write(new Map(this.beings).set(id, being), this.savedPort)
      this.beings.set(id, being)
      this.emit('identity', being)
      return true
    })
  }

  /** The being's home as it can be used now; undefined when it has none, or the folder is no longer the one that was set. */
  async homeOf(id: string): Promise<string | undefined> {
    const home = this.removing.has(id) ? undefined : this.beings.get(id)?.home
    return home === undefined ? undefined : usableHome(home, await this.limits)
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
        listener({ type, being: copyOf(being) })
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
      return parse(await readFile(this.path, 'utf8'), await this.limits)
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
