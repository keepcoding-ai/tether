// Computer-use sessions written into a test's private home before the app opens (the daemon reads `computer/sessions.json`
// once at start), with their log lines (`computer/log/<slot>.jsonl`) and, after the app is up, their screens
// (`computer/shots/<slot>/*.jpg`, read only when the pad asks one). Nobody touches the screen: no tool call runs.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const ACTION_GAP_MS = 60_000

export interface SeedSession {
  slotId: string
  name: string
  startedAt: number
  actions: number
  /** Steps (0-based) that failed / were refused / took a screen. */
  failAt?: readonly number[]
  refusedAt?: readonly number[]
  shotsAt?: readonly number[]
  /** How the session closed (default 'agent'). */
  closedBy?: string
}

export interface SeededSession extends SeedSession { id: string; shots: string[]; lastShot?: string }

let seq = 0
/** A screen's file name, unique in the test (journal.ts names them `<digits>-<digits>.jpg`). */
const shotName = (): string => `${1_000_000 + ++seq}-1.jpg`

/** Writes the sessions (all closed) and their log lines; returns them with their ids and screens' names. */
export function seedSessions(home: string, list: readonly SeedSession[]): SeededSession[] {
  const out: SeededSession[] = []
  const lines = new Map<string, string[]>()
  for (const [n, s] of list.entries()) {
    const id = `cs-${s.startedAt.toString(36)}-${(n + 1).toString(36)}`
    const shots: string[] = []
    const mine = lines.get(s.slotId) ?? []
    lines.set(s.slotId, mine)
    for (let i = 0; i < s.actions; i++) {
      const failed = s.failAt?.includes(i) ?? false
      const refused = s.refusedAt?.includes(i) ?? false
      const shot = s.shotsAt?.includes(i) ? shotName() : undefined
      if (shot) shots.push(shot)
      mine.push(JSON.stringify({
        at: s.startedAt + i * ACTION_GAP_MS, tool: shot ? 'ComputerScreenshot' : 'ComputerClick', args: shot ? {} : { x: i, y: 2 * i },
        ok: !failed && !refused, result: failed ? 'janela sumiu' : refused ? 'pausado' : `feito ${i}`, ms: 40 + i, control: refused ? 'paused' : 'agent',
        ...(refused ? { refused: 'paused' } : {}), ...(shot ? { shots: [shot] } : {}), session: id,
      }))
    }
    out.push({ ...s, id, shots, ...(shots.length ? { lastShot: shots.at(-1)! } : {}) })
  }
  const items = out.map(s => {
    const lastAt = s.startedAt + (s.actions - 1) * ACTION_GAP_MS
    const failures = (s.failAt?.length ?? 0) + (s.refusedAt?.length ?? 0)
    return {
      id: s.id, slotId: s.slotId, name: s.name, startedAt: s.startedAt, lastAt, actions: s.actions, state: 'closed', closedAt: lastAt + 1000, closedBy: s.closedBy ?? 'agent',
      ...(failures ? { failures } : {}), ...(s.lastShot ? { lastShot: s.lastShot } : {}),
    }
  })
  mkdirSync(join(home, 'computer', 'log'), { recursive: true })
  writeFileSync(join(home, 'computer', 'sessions.json'), JSON.stringify({ v: 1, items }))
  for (const [slot, l] of lines) {
    // The file is oldest first, as the journal appends.
    const sorted = l.map(x => ({ x, at: (JSON.parse(x) as { at: number }).at })).sort((a, b) => a.at - b.at).map(o => o.x)
    writeFileSync(join(home, 'computer', 'log', `${slot}.jsonl`), `${sorted.join('\n')}\n`)
  }
  return out
}

/** The screens of the seeded sessions, all with the same small JPEG (base64). */
export function writeShots(home: string, seeded: readonly SeededSession[], jpegBase64: string): void {
  const data = Buffer.from(jpegBase64, 'base64')
  for (const s of seeded) {
    if (!s.shots.length) continue
    const dir = join(home, 'computer', 'shots', s.slotId)
    mkdirSync(dir, { recursive: true })
    for (const n of s.shots) writeFileSync(join(dir, n), data)
  }
}
