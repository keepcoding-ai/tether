// Collapsing and maximizing a board (a group's card: the tab strip and what it shows), pure and unit-tested. boards.ts
// applies the plan to the grids of a desk.
//
// A board is a leaf of a grid (the desk's grid of frames, or the grid of groups inside a frame split in two or more).
// A collapsed board keeps only its strip: in a column (a VERTICAL branch, boards one above the other) its height
// drops to the strip's and the boards around it take the room. When every board of a column is collapsed the column
// becomes a rail: a narrow strip standing on its side, and the other columns take the width. A board alone in its
// column (a leaf of a HORIZONTAL branch) is a column by itself. Never every column of a row turns into a rail: then
// none does, and the boards keep their width with only their strip drawn ("stuck": the grid cannot give their height
// away). A board at the root (alone in its grid) is stuck too.
//
// dockview's naming: a branch's orientation is the direction its children are laid out in. HORIZONTAL = side by side
// (the children are columns); VERTICAL = one above the other (the children are rows of a column).

export type BoardOrientation = 'HORIZONTAL' | 'VERTICAL'

/** The shape of a grid as the rules read it: leaves are boards by id. */
export type BoardNode = { leaf: string } | { orientation: BoardOrientation; children: readonly BoardNode[] }

/** What a board shows: whole, collapsed to its strip, or a rail. */
export type BoardMode = 'open' | 'collapsed' | 'rail'

export interface BoardPlace {
  mode: BoardMode
  /**
   * Collapsed, the grid cannot give its height away (alone in its column, or every column collapsed): it keeps its size and
   * only its strip is drawn. False for an open board and a rail.
   */
  stuck: boolean
}

/** The size of a collapsed board along its column, px: the strip (32) with the card's border (2) and the gutter (8). */
export const BOARD_STRIP_SIZE = 42
/** The width of a rail, px: 38 of card with the gutter (8). */
export const BOARD_RAIL_SIZE = 46

const isLeaf = (n: BoardNode): n is { leaf: string } => 'leaf' in n

/**
 * The place of every board of the grid `root` with `collapsed` collapsed (ids that are not leaves of `root` are ignored).
 * Every leaf gets an entry.
 */
export function boardPlan(root: BoardNode, collapsed: ReadonlySet<string>): Map<string, BoardPlace> {
  const out = new Map<string, BoardPlace>()
  const folded = (n: BoardNode): boolean => isLeaf(n) && collapsed.has(n.leaf)
  /** A child of a row that may become a rail: a collapsed board alone, or a column whose boards are all collapsed. */
  const allFolded = (n: BoardNode): boolean => isLeaf(n) ? folded(n) : n.orientation === 'VERTICAL' && n.children.length > 0 && n.children.every(folded)
  const leafPlace = (leaf: string, mode: BoardMode, stuck = false): void => { out.set(leaf, { mode, stuck }) }

  const visit = (n: BoardNode, parent: BoardOrientation | undefined, railed: boolean): void => {
    if (isLeaf(n)) {
      if (!collapsed.has(n.leaf)) leafPlace(n.leaf, 'open')
      else if (railed) leafPlace(n.leaf, 'rail')
      // In a column its height goes to the boards around it; anywhere else it keeps its size.
      else leafPlace(n.leaf, 'collapsed', parent !== 'VERTICAL')
      return
    }
    if (n.orientation === 'HORIZONTAL') {
      // A row: the columns all collapsed become rails, unless every one of them is.
      const rails = n.children.map(allFolded)
      const every = rails.length > 0 && rails.every(Boolean)
      n.children.forEach((c, i) => visit(c, 'HORIZONTAL', !every && rails[i]!))
      return
    }
    for (const c of n.children) visit(c, 'VERTICAL', railed)
  }
  visit(root, undefined, false)
  return out
}

/** The ids of the boards of a grid, in order. */
export function boardLeaves(root: BoardNode): string[] {
  if (isLeaf(root)) return [root.leaf]
  return root.children.flatMap(boardLeaves)
}

/**
 * What changed between two plans, by board: the boards whose mode or stuck flag differs (new boards included, boards
 * gone left out).
 */
export function boardChanges(before: ReadonlyMap<string, BoardPlace>, after: ReadonlyMap<string, BoardPlace>): string[] {
  const out: string[] = []
  for (const [id, p] of after) {
    const b = before.get(id)
    if (!b || b.mode !== p.mode || b.stuck !== p.stuck) out.push(id)
  }
  return out
}

/** The key of a board in a desk: its frame and its group (a group's id is unique only inside its frame's dockview). */
export function boardKey(frameId: string, groupId: string): string {
  return `${frameId}/${groupId}`
}

/** The frame of a board key; undefined for a malformed key. */
export function frameOfBoardKey(key: string): string | undefined {
  const i = key.indexOf('/')
  return i > 0 ? key.slice(0, i) : undefined
}

/** The collapsed boards as saved in a desk's layout: well-formed keys only, each once. */
export function readCollapsedBoards(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.filter((k): k is string => typeof k === 'string' && frameOfBoardKey(k) !== undefined && !k.endsWith('/')))]
}

/**
 * The size a board takes back when it opens again: what it had before collapsing, when known and still sensible,
 * else an even share of its parent (`parent` px among `siblings` boards, itself included).
 */
export function reopenSize(before: number | undefined, parent: number, siblings: number): number {
  if (before !== undefined && before > BOARD_STRIP_SIZE && before < parent) return before
  return Math.max(BOARD_STRIP_SIZE, Math.floor(parent / Math.max(1, siblings)))
}

/** A rect in pixels. */
export interface BoardRect { x: number; y: number; width: number; height: number }

/**
 * The builder's mini-map: each board's rect as seen (relative to the desk) scaled into a `box` of the pill, rounded to
 * whole pixels and never thinner than 2 px (a collapsed board stays a visible bar, a rail a visible column).
 */
export function pillMap(desk: BoardRect, boards: readonly BoardRect[], box: { width: number; height: number }): BoardRect[] {
  const sx = desk.width > 0 ? box.width / desk.width : 0
  const sy = desk.height > 0 ? box.height / desk.height : 0
  return boards.map(r => {
    const x = Math.round((r.x - desk.x) * sx), y = Math.round((r.y - desk.y) * sy)
    return { x, y, width: Math.max(2, Math.round((r.x + r.width - desk.x) * sx) - x), height: Math.max(2, Math.round((r.y + r.height - desk.y) * sy) - y) }
  })
}

/**
 * How far (px, downwards) the builder's pill must sit from its natural place so it covers none of the `blocked` rects
 * (the top "+" of the frames): under the lowest one it overlaps, plus `gap`; 0 when none overlaps. `pill` is the
 * natural rect (no dodge applied). Hidden rects (no size) never block.
 */
export function pillDodge(pill: BoardRect, blocked: readonly BoardRect[], gap: number): number {
  let bottom = pill.y
  for (const r of blocked) {
    if (r.width <= 0 || r.height <= 0) continue
    const hit = r.x < pill.x + pill.width && r.x + r.width > pill.x && r.y < pill.y + pill.height && r.y + r.height > pill.y
    if (hit) bottom = Math.max(bottom, r.y + r.height + gap)
  }
  return bottom - pill.y
}

/** The pill's count: "3 quadros · 1 recolhido"; with none collapsed only the boards. */
export function pillCount(boards: number, collapsed: number): string {
  const b = `${boards} ${boards === 1 ? 'quadro' : 'quadros'}`
  return collapsed ? `${b} · ${collapsed} ${collapsed === 1 ? 'recolhido' : 'recolhidos'}` : b
}
