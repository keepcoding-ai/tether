// A user's card: what it says about itself (avatar, bio and free fields), for whoever wants to know more. It only informs: no
// field of it is read by any rule of the tether. Each user writes its own, by the seat the call proved (verb.ts, requests.ts).
//
// Kept in <home>/users/cards.json, seat -> card, read once and held in memory, written whole with temp + rename, one write at a
// time. A file that cannot be read is never written over.
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { writeAtomic } from '../../exec/atomic-write-async.ts'

const AVATAR_TEXT_MAX = 16
const AVATAR_URL_MAX = 500
const AVATAR_IMAGE_MAX = 48 * 1024
const BIO_MAX = 1000
/** The ceiling of the card without its avatar, as JSON, in UTF-8 bytes. */
const CARD_BYTES_MAX = 4096

const IMAGE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/
const FIELD = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/

export type Card = { avatar?: string; bio?: string } & { [field: string]: string | number | boolean }

/** Why `avatar` cannot be one; undefined when it can. */
function avatarRefusal(avatar: unknown): string | undefined {
  const shapes = `um emoji ou texto de até ${AVATAR_TEXT_MAX} caracteres, um endereço https:// de até ${AVATAR_URL_MAX}, ou uma imagem data:image/png|jpeg|webp|gif;base64 de até ${AVATAR_IMAGE_MAX} caracteres`
  if (typeof avatar !== 'string' || avatar === '') return `avatar: ${shapes}`
  if (/^data:/i.test(avatar)) {
    if (avatar.length > AVATAR_IMAGE_MAX) return `avatar: a imagem tem ${avatar.length} caracteres e o limite é ${AVATAR_IMAGE_MAX} (48 KB)`
    return IMAGE.test(avatar) ? undefined : 'avatar: imagem embutida só em data:image/png, jpeg, webp ou gif, em base64'
  }
  if (/\p{Cc}/u.test(avatar)) return 'avatar: sem caracteres de controle'
  if (avatar.startsWith('https://')) return avatar.length > AVATAR_URL_MAX ? `avatar: o endereço tem ${avatar.length} caracteres e o limite é ${AVATAR_URL_MAX}` : undefined
  if (/^http:/i.test(avatar)) return 'avatar: o endereço precisa começar com https://'
  return avatar.length > AVATAR_TEXT_MAX ? `avatar: o texto tem ${avatar.length} caracteres e o limite é ${AVATAR_TEXT_MAX} (ou use ${shapes})` : undefined
}

const fieldsSchema = z.record(
  z.string().regex(FIELD, 'nome de campo: começa com letra; letras, números, ponto, hífen e _, até 64'),
  z.union([z.string(), z.number().finite(), z.boolean()], { errorMap: () => ({ message: 'valor: texto, número, true ou false (sem null, lista nem objeto)' }) }),
)

/** The card in `value`; or, as a text, why it is none. Nothing is cut: what does not fit is refused. */
export function readCard(value: unknown): Card | string {
  const parsed = fieldsSchema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    return issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : 'o cartão é um objeto JSON'
  }
  const { avatar, ...rest } = parsed.data
  if (avatar !== undefined) {
    const why = avatarRefusal(avatar)
    if (why !== undefined) return why
  }
  const { bio } = rest
  if (bio !== undefined && typeof bio !== 'string') return 'bio: um texto'
  if (bio !== undefined && bio.length > BIO_MAX) return `bio tem ${bio.length} caracteres e o limite é ${BIO_MAX}: nada foi gravado`
  const bytes = Buffer.byteLength(JSON.stringify(rest), 'utf8')
  if (bytes > CARD_BYTES_MAX) return `o cartão sem o avatar tem ${bytes} bytes e o limite é ${CARD_BYTES_MAX}: nada foi gravado`
  return parsed.data as Card
}

/** The card as an agent or a being reads it: an embedded image is told by its type and size, never sent. */
export function briefCard(card: Card): Card {
  const image = card.avatar === undefined ? null : IMAGE.exec(card.avatar)
  if (!image) return card
  const bytes = Buffer.byteLength(image[2]!, 'base64')
  return { ...card, avatar: `[imagem embutida ${image[1]}, ${Math.max(1, Math.round(bytes / 1024))} KB]` }
}

export function cardsPath(home: string): string {
  return join(home, 'users', 'cards.json')
}

const fileSchema = z.object({ version: z.literal(1), cards: z.record(z.string(), z.unknown()) })

/** The content of cards.json, or why it cannot be used. One bad card spoils the file: a rewrite would drop it. */
function parseFile(text: string): Map<string, Card> | string {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return 'não é um JSON válido' }
  const file = fileSchema.safeParse(raw)
  if (!file.success) return 'formato ou versão desconhecida'
  const cards = new Map<string, Card>()
  for (const [seat, value] of Object.entries(file.data.cards)) {
    const card = readCard(value)
    if (typeof card === 'string') return 'há um cartão inválido'
    cards.set(seat, card)
  }
  return cards
}

export class CardStore {
  private cards = new Map<string, Card>()
  private broken = false
  private readonly path: string
  private readonly log: (msg: string) => void
  private queue: Promise<unknown>

  constructor(home: string, log: (msg: string) => void) {
    this.path = cardsPath(home)
    this.log = log
    this.queue = this.load()
  }

  /** The card of a seat, `{}` for one who wrote none. Rejects while the file cannot be read. */
  get(seat: string): Promise<Card> {
    return this.serial(async () => ({ ...this.cards.get(seat) }) as Card)
  }

  /** Replaces the card of a seat; an empty one removes it. It holds only once it is on disk. */
  set(seat: string, card: Card): Promise<void> {
    return this.serial(async () => {
      const next = new Map(this.cards)
      if (Object.keys(card).length > 0) next.set(seat, { ...card })
      else if (!next.delete(seat)) return
      await this.write(next)
      this.cards = next
    })
  }

  /** The user of the seat is gone. */
  drop(seat: string): Promise<void> {
    return this.set(seat, {}).catch((e: unknown) => this.log(`cards: não tirei o cartão de ${seat}: ${(e as Error).message}`))
  }

  /** One turn at a time, after the first read; while the file is unreadable, each turn tries it again and is refused. */
  private serial<T>(turn: () => Promise<T>): Promise<T> {
    const done = this.queue.then(async () => {
      if (this.broken) await this.load()
      if (this.broken) throw new Error(`não consigo ler ${this.path}: nada é gravado por cima. Corrija ou mova o arquivo e tente de novo`)
      return turn()
    })
    this.queue = done.catch(() => {})
    return done
  }

  private async load(): Promise<void> {
    let stored: Map<string, Card> | string
    try {
      stored = parseFile(await readFile(this.path, 'utf8'))
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      stored = code === 'ENOENT' ? new Map() : `erro de leitura (${code ?? 'desconhecido'})`
    }
    this.broken = typeof stored === 'string'
    if (typeof stored === 'string') this.log(`cards: ${this.path} ilegível: ${stored}`)
    else this.cards = stored
  }

  private async write(cards: Map<string, Card>): Promise<void> {
    try {
      await mkdir(dirname(this.path), { recursive: true })
      await writeAtomic(`${this.path}.${process.pid}.tmp`, this.path, `${JSON.stringify({ version: 1, cards: Object.fromEntries(cards) })}\n`)
    } catch (e) {
      this.log(`cards: não gravei ${this.path}: ${(e as Error).message}`)
      throw new Error(`não consegui gravar ${this.path}`, { cause: e })
    }
  }
}
