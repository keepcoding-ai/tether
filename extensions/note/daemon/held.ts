// What keeps a note on this machine (#84): a secret in its text or in its name. A finding is known by the piece itself, not by the
// whole text, so that what she answered holds while she goes on writing the note; the piece is never told, only its kind.
import { secretsIn, SURE_KIND } from '../../../app/shared/records/secret-rules.ts'
import { findingId, textIn } from '../../../src/daemon/records/scan.ts'
import { isSecretName } from '../../channels/attachments.ts'
import { baseOf, type HeldFinding, type HeldKind } from '../travel-rules.ts'

/** How much of a long text is looked at in one go, and how much of the next piece goes with it: a secret across the cut is still whole. */
const PIECE = 256 * 1024
const OVER = 16 * 1024

const HAS: Record<Exclude<HeldKind, 'nome-de-segredo'>, string> = {
  'chave-privada': 'uma chave privada', token: 'um token de acesso', 'senha-em-endereco': 'uma senha dentro de um endereço', 'senha-escrita': 'uma senha escrita por extenso',
}
/** What the note has, to be read after "ela": the whole note is never what looks like a secret. */
export function heldWords(found: readonly HeldFinding[]): string {
  const kinds = new Set(found.map((f) => f.kind))
  const has = [...kinds].flatMap((k) => (k === 'nome-de-segredo' ? [] : [HAS[k]]))
  const looks = has.length === 0 ? [] : [`o que parece ${has.length === 1 ? has[0] : `${has.slice(0, -1).join(', ')} e ${has.at(-1)}`}`]
  return `tem ${[...(kinds.has('nome-de-segredo') ? ['nome de arquivo de segredo'] : []), ...looks].join(' e ')}`
}

/** Every finding of a note, each kind and piece once. */
export async function findIn(note: string, name: string, bytes: Uint8Array): Promise<HeldFinding[]> {
  const out = new Map<string, HeldFinding>()
  const add = (field: string, kind: HeldKind, piece: string): void => {
    const id = findingId(`${note}\0${field}`, kind, 0, piece)
    out.set(id, { id, kind, sure: kind === 'nome-de-segredo' || SURE_KIND[kind] })
  }
  if (isSecretName(baseOf(name))) add('nome', 'nome-de-segredo', name)
  for (const f of secretsIn(name)) add('nome', f.kind, name.slice(f.start, f.end))
  const text = textIn(bytes)?.text ?? ''
  for (let at = 0; at < text.length; at += PIECE) {
    if (at > 0) await new Promise((r) => { setImmediate(r) })
    const piece = text.slice(at, at + PIECE + OVER)
    // One that begins in what the next piece has too is found there, whole.
    for (const f of secretsIn(piece)) if (f.start < PIECE) add('texto', f.kind, piece.slice(f.start, f.end))
  }
  return [...out.values()]
}
