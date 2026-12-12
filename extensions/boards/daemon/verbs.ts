// The verbs of the `boards` namespace: what any agent does with boards. Each is registered with the door (both exits: MCP tool
// `mcp__tether__boards_<name>` and CLI `tether boards <name>`) over the operations of ops.ts, the same ones the screen's requests
// call, and shares the handling of the other namespaces: a refusal with a `code` is the verb's error result. The arguments are
// `VERB_ARGS` of schema.ts (the input schema is derived from it). Opening a board on the screen is not a verb: tetherd cannot open
// a pane, and the person's own link does it (`tether focus tether://board/<id> --pad desk|panel|global`); the answers carry the link.
import { boardUrl, parseTetherUrl } from '../../../app/shared/tether-url.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon, VerbResult } from '../../../src/daemon/ext-api.ts'
import { failOf, ok } from '../../channels/daemon/verbs/common.ts'
import { inputSchemaOf } from '../../issues/daemon/json-schema.ts'
import { lineOf, STAGES, type Filter } from '../filter-rules.ts'
import { VERB_NS } from '../manifest.ts'
import { readVerbArgs, VERB_ARGS, type BoardRecord, type VerbArgsName, type VerbArgsOf } from '../schema.ts'
import * as ops from './ops.ts'

export interface BoardVerbDef<N extends VerbArgsName = VerbArgsName> {
  name: N
  /** For the agent (English, like the other namespaces' tools). */
  description: string
  /** For `tether help` (Portuguese). */
  help: string
  docs: Readonly<Record<string, string>>
  positional?: readonly string[]
  /** The text carries everything the agent needs: the MCP door omits the data block. */
  textComplete?: boolean
  run(ctx: ops.BoardsCtx, args: VerbArgsOf<N>): Promise<VerbResult>
}

const REF = 'The board: its id (`b_ab12cd3`) or its `tether://board/…` link.'
const FILTER = 'The cut of the issues, all conditions together: `{me?: any|q|d, agent?: {role: any|owner|to|opened, not, v: [slot ids]}, tags?: {how: any|all|none, v: [tags]}, mom?: [planning|doing|presenting|closed], date?: {by: changed|opened, k: 0|7|30|>7|>30|range, a?, b?}, text?, dir?: [folders]}`. Without it a new board shows the open issues.'
const DESK = 'Pin the board to a desk (the desk id): "this desk" then means that one wherever the board opens. Without it the board follows the desk of the place it is open in.'

/** The refusal of a filter that names a desk: the issue has no desk yet, so the condition is kept and does not filter. */
export const DESK_NOTE = 'A condição de mesa do filtro fica guardada, mas ainda não filtra: a issue não tem mesa; o quadro mostra o que o resto do filtro deixa passar.'
const hasDeskCond = (f: Filter): boolean => (f.desk?.length ?? 0) > 0

const STAGE_NAME = { planning: 'planejando', doing: 'fazendo', presenting: 'apresentando', closed: 'fechadas' } as const
const nameOfSlot = (c: ops.BoardsCtx) => (slot: string): string => c.names?.(slot) ?? slot
const filterLine = (c: ops.BoardsCtx, b: BoardRecord): string => lineOf(b.filter, nameOfSlot(c))
const linkOf = (id: string): string => boardUrl(id)
const OPEN_HOW = (id: string): string => `Para abrir na tela: node "$TETHER_CLI" focus ${linkOf(id)} --pad desk|panel|global.`

/** The id out of what the agent gave: the id itself, or a board link. */
const idOf = (ref: string): string => {
  const link = ref.startsWith('tether://') ? parseTetherUrl(ref) : undefined
  return link?.kind === 'board' ? link.id : ref.trim()
}

const head = (c: ops.BoardsCtx, b: BoardRecord): string => `quadro ${b.id} ${JSON.stringify(b.name)} · ${b.view}${b.pinDesk ? ` · fixado na mesa ${b.pinDesk}` : ''} · rev ${b.rev}`
const dataOf = (c: ops.BoardsCtx, b: BoardRecord): Record<string, unknown> => ({
  board: b.id, name: b.name, view: b.view, filter: b.filter, filterText: filterLine(c, b), group: b.grp ?? 'none', ...b.pinDesk ? { desk: b.pinDesk } : {}, rev: b.rev, url: linkOf(b.id),
})

const verb = <N extends VerbArgsName>(def: BoardVerbDef<N>): BoardVerbDef => def as unknown as BoardVerbDef

export const BOARD_VERBS: readonly BoardVerbDef[] = [
  verb({
    name: 'create',
    description: `Make a board: a saved cut of the issues (a name, a filter, a way of looking) the person opens on her screen, in a tab or in a pad. Make one only when she asks, and check \`boards_list\` first for one that already does it. Answers the id and the link; open it with \`tether focus <link> --pad desk|panel|global\`. The board only reads the issues. Sorting the columns is the screen's, not a field.`,
    help: 'Cria um quadro: <nome> (--filter JSON, --view kanban|list|panel, --desk <mesa>).',
    docs: { name: 'The name of the board, one short line.', filter: FILTER, view: 'How it looks: kanban (default), list or panel.', desk: DESK },
    positional: ['name'],
    async run(c, a) {
      const b = await ops.createBoard(c, { name: a.name, ...a.filter ? { filter: a.filter } : {}, ...a.view ? { view: a.view } : {}, ...a.desk ? { pinDesk: a.desk } : {} })
      const lines = [`Criei o ${head(c, b)}. Mostra: ${filterLine(c, b)}.`, OPEN_HOW(b.id), ...hasDeskCond(b.filter) ? [DESK_NOTE] : []]
      return ok(lines.join('\n'), { ...dataOf(c, b), ...hasDeskCond(b.filter) ? { deskFilters: false } : {} })
    },
  }),
  verb({
    name: 'list',
    description: 'List the boards: id, name, view and the filter in one line. Check it before making a new one.',
    help: 'Lista os quadros: id, nome, jeito de olhar e filtro.',
    docs: {},
    textComplete: true,
    async run(c, a) {
      const { boards, broken } = ops.listBoards(c, a)
      const lines = [
        boards.length === 0 ? 'Nenhum quadro.' : `${boards.length} quadro${boards.length === 1 ? '' : 's'}:`,
        ...boards.map((b) => `${b.id} ${JSON.stringify(b.name)} · ${b.view}${b.pinDesk ? ` · mesa ${b.pinDesk}` : ''} · ${filterLine(c, b)}`),
        ...broken.length > 0 ? [`${broken.length} arquivo(s) de quadro ficaram fora da lista por serem inválidos: ${broken.map((x) => x.id).join(', ')}.`] : [],
      ]
      return ok(lines.join('\n'), { total: boards.length, boards: boards.map((b) => ({ board: b.id, name: b.name, view: b.view, filterText: filterLine(c, b), url: linkOf(b.id) })), broken })
    },
  }),
  verb({
    name: 'read',
    description: 'Read one board: name, filter (as a sentence and as the record keeps it), view, grouping, desk pin, its link and how many issues each column holds. Does not list the issues: use `issues_list` for those.',
    help: 'Lê um quadro: <quadro> (nome, filtro, jeito de olhar, mesa, link e quantas issues em cada coluna).',
    docs: { board: REF },
    positional: ['board'],
    textComplete: true,
    async run(c, a) {
      const b = ops.readBoardRecord(c, { id: idOf(a.board) })
      const counts = await ops.countsOf(c, b)
      const shown = STAGES.filter((s) => counts[s] !== undefined).map((s) => `${STAGE_NAME[s]} ${counts[s]}`)
      const lines = [
        `${head(c, b)}`,
        `Filtro: ${filterLine(c, b)}.`,
        `Agrupa a lista por: ${b.grp ?? 'none'}. Issues por coluna: ${shown.join(', ')}.`,
        `Link: ${linkOf(b.id)}`,
        OPEN_HOW(b.id),
        ...hasDeskCond(b.filter) ? [DESK_NOTE] : [],
      ]
      return ok(lines.join('\n'), { ...dataOf(c, b), counts, ...hasDeskCond(b.filter) ? { deskFilters: false } : {} })
    },
  }),
  verb({
    name: 'set',
    description: 'Change a board: name, view, filter, grouping of the list, desk pin. What you leave out stays. A `filter` replaces the whole filter (read the board first to change one condition). Sorting the columns is the screen\'s, not a field.',
    help: 'Muda um quadro: <quadro> (--name, --view, --filter JSON, --group none|agent|tag|tidy, --desk <mesa> ou "" para soltar).',
    docs: { board: REF, name: 'The new name.', view: 'kanban, list or panel.', filter: `The new filter, whole. ${FILTER}`, group: 'How the list groups its rows: none, agent, tag or tidy.', desk: `${DESK} "" takes the pin away.` },
    positional: ['board'],
    async run(c, a) {
      const id = idOf(a.board)
      const before = c.store.get(id)
      const raw = { id, ...a.name !== undefined ? { name: a.name } : {}, ...a.view ? { view: a.view } : {}, ...a.filter ? { filter: a.filter } : {}, ...a.group ? { grp: a.group } : {}, ...a.desk !== undefined ? { pinDesk: a.desk === '' ? null : a.desk } : {} }
      const b = await ops.setBoard(c, raw)
      const changed = b.rev !== before?.rev
      const lines = [`${changed ? 'Mudei o' : 'Nada mudou no'} ${head(c, b)}.${changed ? ` Mostra: ${filterLine(c, b)}.` : ' Já estava assim.'}`, ...a.filter && hasDeskCond(b.filter) ? [DESK_NOTE] : []]
      return ok(lines.join('\n'), { ...dataOf(c, b), acted: changed, ...a.filter && hasDeskCond(b.filter) ? { deskFilters: false } : {} })
    },
  }),
]

/** The door's instructions for the whole namespace: short, and never pushy. */
export const INSTRUCTIONS = [
  'Boards are saved cuts of the issues (a name, a filter, a way of looking) that the person opens on her screen.',
  'Make one only when she asks; `boards_list` first. The answers carry the link; open it with `tether focus <link> --pad desk|panel|global`.',
  'A board only reads the issues. The skill `board` has the step by step.',
].join('\n')

/** The input schema of a verb, derived from its `VERB_ARGS`. */
export const inputOf = (def: BoardVerbDef): Record<string, unknown> => inputSchemaOf(VERB_ARGS[def.name], def.docs)

/** Registers at once (the tools exist from the first `initialize`); a call waits for the record, which `ready` says. */
export function registerBoardVerbs(api: Pick<TetherDaemon, 'verbs' | 'log'>, ready: Promise<ops.BoardsCtx>): IDisposable[] {
  const out: IDisposable[] = []
  for (const def of BOARD_VERBS) {
    out.push(api.verbs.register({
      ns: VERB_NS, name: def.name, description: def.description, help: def.help, input: inputOf(def), ...def.textComplete ? { textComplete: true } : {}, ...def.positional ? { positional: def.positional } : {},
      run: async (_caller, raw) => {
        try {
          const ctx = await ready
          return await def.run(ctx, readVerbArgs(def.name, raw))
        } catch (e) {
          const r = failOf(e)
          if ((r.data as { error?: string }).error === 'internal') api.log(`boards ${def.name}: ${(e as Error).stack ?? (e as Error).message}`)
          return r
        }
      },
    }))
  }
  out.push(api.verbs.instructions(INSTRUCTIONS))
  return out
}
