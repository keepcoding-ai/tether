// The files of what one machine said in one channel: `falas/<machine>/000001.jsonl`, 000002 and so on. Each sync stores again the
// whole of a file that changed, so a small one is the last, and only the last grows: 200 syncs of a busy channel take 17.7 MB in pieces of 500 lines, 54 MB
// in pieces of 2,000 and 1 GB in one file. A piece ends at PIECE_LINES or before PIECE_BYTES, whichever comes first. Pure.
//
// What a reader keeps is the byte where it stopped in each (`linesFrom`, src/daemon/records/positions.ts): it reads whole lines only, so
// one cut short at the end is left for the next time, and is skipped once the writer closed it and wrote the line again below.

export const PIECE_LINES = 500
export const PIECE_BYTES = 1_000_000

const NAME = /^(\d{6,})\.jsonl$/
export const pieceName = (n: number): string => `${String(n).padStart(6, '0')}.jsonl`
export const pieceNumber = (name: string): number | undefined => { const m = NAME.exec(name); return m ? Number(m[1]) : undefined }

/** Where the writing is: the last piece and what it holds. */
export interface PieceEnd { piece: number; lines: number; bytes: number }

const sizeOf = (text: string): number => new TextEncoder().encode(text).length
/** From the text of the last piece. A line cut short counts: it stays there. */
export const endOf = (piece: number, text: string): PieceEnd => ({ piece, lines: text.split('\n').filter((l) => l !== '').length, bytes: sizeOf(text) })
/** Where the next line goes, once it is written. */
export function nextEnd(end: PieceEnd | undefined, line: string): PieceEnd {
  const bytes = sizeOf(line) + 1
  if (!end) return { piece: 1, lines: 1, bytes }
  const full = end.lines >= PIECE_LINES || (end.lines > 0 && end.bytes + bytes > PIECE_BYTES)
  return full ? { piece: end.piece + 1, lines: 1, bytes } : { piece: end.piece, lines: end.lines + 1, bytes: end.bytes + bytes }
}

/** The bytes read of each piece of one machine, by name. */
export type Seen = Readonly<Record<string, number>>
/**
 * The pieces with something not read, in order, and from where. One smaller than what was read was put back from an older copy: it is
 * read again from the start, and what is already in the journal is told by its name.
 */
export function unread(files: readonly { name: string; size: number }[], seen: Seen): { name: string; from: number }[] {
  return files.flatMap(({ name, size }) => {
    const n = pieceNumber(name)
    const from = seen[name] ?? 0
    return n === undefined || size === from ? [] : [{ n, name, from: size < from ? 0 : from }]
  }).sort((a, b) => a.n - b.n).map(({ name, from }) => ({ name, from }))
}
