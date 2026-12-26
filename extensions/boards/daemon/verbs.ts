// The verbs of the `boards` namespace: what any agent does with boards. Each is registered with the door (both exits: MCP tool
// `mcp__tether__boards_<name>` and CLI `tether boards <name>`) over the operations of ops.ts, the same ones the screen's requests
// call, and shares the handling of the other namespaces: a refusal with a `code` is the verb's error result; a caller without the proof of
// identity is refused with `not-proven` before the verb runs, unless the verb only reads (`BoardVerbDef.needsProof`). The arguments are
// `VERB_ARGS` of schema.ts (the input schema is derived from it). Opening a board on the screen is not a verb: tetherd cannot open
// a pane, and the person's own link does it (`tether focus tether://board/<id> --pad desk|panel|global`); the answers carry the link.
import { boardUrl, parseTetherUrl } from '../../../app/shared/tether-url.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon, VerbCaller, VerbResult } from '../../../src/daemon/ext-api.ts'
import { fail, failOf, ok } from '../../channels/daemon/verbs/common.ts'
import { actsAsPerson, sightOf, unscoped, type SightApi } from '../../channels/daemon/sight.ts'
import { authorOfCaller } from '../../issues/daemon/verbs.ts'
import { inputSchemaOf } from '../../../src/core/json-schema.ts'
import { STAGE_MANY } from '../../issues/words.ts'
import { lineOf, newBoardFilter, STAGES, type Filter } from '../filter-rules.ts'
import { without } from '../hand-rules.ts'
import { VERB_NS } from '../manifest.ts'
import { BoardError, readVerbArgs, VERB_ARGS, type BoardRecord, type VerbArgsName, type VerbArgsOf } from '../schema.ts'
import { boardsSeenBy } from './beings.ts'
import * as ops from './ops.ts'

export interface BoardVerbDef<N extends VerbArgsName = VerbArgsName> {
  name: N
  /** For the agent (English, like the other namespaces' tools). */
  description: string
  /** For `tether help` (Portuguese). */
  help: string
  docs: Readonly<Record<string, string>>
  positional?: readonly string[]
  /** What the act does beyond the caller's own panes, and the arguments that name what it is on (VerbContribution). */
  houseEffect?: string
  houseTargets?: readonly (keyof VerbArgsOf<N> & string)[]
  /** The text carries everything the agent needs: the MCP door omits the data block. */
  textComplete?: boolean
  /**
   * Whether the call needs the caller's proof of identity: anyone may name another's slot, so only a pure read runs without it
   * (the rest is refused). Required, so a new verb has to say it; a function decides by the raw arguments.
   */
  needsProof: boolean | ((args: Record<string, unknown>) => boolean)
  /** `callerDesk`: the desk the calling agent's pane is in (absent: in the drawer or in no desk). Only `create` reads it. */
  run(ctx: ops.BoardsCtx, args: VerbArgsOf<N>, callerDesk?: string): Promise<VerbResult>
}

const REF = 'The board: its id (`b_ab12cd3`) or its `tether://board/…` link. Left out, it is the board the person touched last on her screen, and the answer names it.'
const FILTER = 'The cut of the issues, all conditions together: `{me?: any|q|d, agent?: {role: any|owner|to|opened, not, v: [slot ids]}, tags?: {how: any|all|none, v: [tags]}, mom?: [planning|impeded|doing|presenting|closed|suspended|hibernated] (impeded: started and nobody is working on it; suspended stay in their column; hibernated are out of the default list and come in only when named), date?: {by: changed|opened, k: 0|7|30|>7|>30|range, a?, b?}, text?, dir?: [folders], desk?: ["here" (the desk of the place where the board is open) | "none" (issues in no desk) | desk ids]}`.'
const BORN = 'Without a filter, a new board shows the issues of the desk you are in (or the one you pin it to), and the open ones when there is no desk.'
const DESK = 'Pin the board to a desk (the desk id): "this desk" then means that one wherever the board opens. Without it the board follows the desk of the place it is open in.'

const nameOfSlot = (c: ops.BoardsCtx) => (slot: string): string => c.names?.(slot) ?? slot
const filterLine = (c: ops.BoardsCtx, b: BoardRecord): string => lineOf(b.filter, nameOfSlot(c))
const linkOf = (id: string): string => boardUrl(id)
const OPEN_HOW = (id: string): string => `Para abrir na tela: node "$TETHER_CLI" focus ${linkOf(id)} --pad desk|panel|global.`

/** The id out of what the agent gave: the id itself, or a board link. */
const idOf = (ref: string): string => {
  const link = ref.startsWith('tether://') ? parseTetherUrl(ref) : undefined
  return link?.kind === 'board' ? link.id : ref.trim()
}

/** The board a verb names, else the one the person touched last. */
const boardIdOf = (c: ops.BoardsCtx, ref: string | undefined): string => (ref !== undefined && ref.trim() !== '' ? idOf(ref) : ops.lastBoardId(c))
const boardOf = (c: ops.BoardsCtx, ref: string | undefined): BoardRecord => ops.readBoardRecord(c, { id: boardIdOf(c, ref) })

const head = (c: ops.BoardsCtx, b: BoardRecord): string => `quadro ${b.id} ${JSON.stringify(b.name)} · ${b.view}${b.pinDesk ? ` · fixado na mesa ${b.pinDesk}` : ''} · rev ${b.rev}`
const dataOf = (c: ops.BoardsCtx, b: BoardRecord): Record<string, unknown> => ({
  board: b.id, name: b.name, view: b.view, filter: b.filter, filterText: filterLine(c, b), group: b.grp ?? 'none', narrow: b.kn ?? 'horizontal', ...b.pinDesk ? { desk: b.pinDesk } : {}, rev: b.rev, url: linkOf(b.id),
})

const verb = <N extends VerbArgsName>(def: BoardVerbDef<N>): BoardVerbDef => def as unknown as BoardVerbDef

export const BOARD_VERBS: readonly BoardVerbDef[] = [
  verb({
    name: 'create',
    houseEffect: 'It is a new board among the person\'s.',
    houseTargets: ['name', 'desk'],
    needsProof: true,
    description: `Make a board: a saved cut of the issues (a name, a filter, a way of looking) the person opens on her screen, in a tab or in a pad. Make one only when she asks, and check \`boards_list\` first for one that already does it. Answers the id and the link; open it with \`tether focus <link> --pad desk|panel|global\`. The board only reads the issues. Sorting the columns is the screen's, not a field. ${BORN}`,
    help: 'Cria um quadro: <nome> (--filter JSON, --view kanban|list|panel, --desk <mesa>).',
    docs: { name: 'The name of the board, one short line.', filter: `${FILTER} ${BORN}`, view: 'How it looks: kanban (default), list or panel.', desk: DESK },
    positional: ['name'],
    async run(c, a, callerDesk) {
      // No filter asked: the same rule as the person's `+` (desta mesa when born in a desk). One asked, `{}` included, is kept as it came.
      const filter = a.filter ?? newBoardFilter((a.desk ?? callerDesk) !== undefined)
      const b = await ops.createBoard(c, { name: a.name, filter, ...a.view ? { view: a.view } : {}, ...a.desk ? { pinDesk: a.desk } : {} })
      const lines = [`Criei o ${head(c, b)}. Mostra: ${filterLine(c, b)}.`, OPEN_HOW(b.id)]
      return ok(lines.join('\n'), { ...dataOf(c, b) })
    },
  }),
  verb({
    name: 'list',
    needsProof: false,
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
    needsProof: false,
    description: 'Read one board: name, filter (as a sentence and as the record keeps it), view, grouping, desk pin, its link, how many issues each column holds and, when its list was handed to an agent, how many have gone ("Com knot: 2 de 7 já foram"). Does not list the issues: use `issues_list` for those.',
    help: 'Lê um quadro: <quadro> (nome, filtro, jeito de olhar, mesa, link e quantas issues em cada coluna).',
    docs: { board: REF },
    positional: ['board'],
    textComplete: true,
    async run(c, a) {
      const b = boardOf(c, a.board)
      const counts = await ops.countsOf(c, b)
      const shown = STAGES.filter((s) => counts[s] !== undefined).map((s) => `${STAGE_MANY[s]} ${counts[s]}`)
      const handed = await ops.handCount(c, b)
      const ch = c.focus?.chosenIn(b.id)
      const chosenText = ch && ch.n <= 20 ? await ops.chosenNumbers(c, ch.ids) : ''
      const lines = [
        `${head(c, b)}`,
        `Filtro: ${filterLine(c, b)}.`,
        `Agrupa a lista por: ${b.grp ?? 'none'}. Issues por coluna: ${shown.join(', ')}.`,
        ...ch ? [ch.n > 20 ? `Escolhidas: ${ch.n} (peça para ela confirmar)` : `Escolhidas: ${chosenText}`] : [],
        ...handed ? [`Entrega: ${handed.text}${handed.dim ? ` · ${handed.dim}` : ''}${handed.late > 0 ? ` · ${handed.late} ${handed.late === 1 ? 'nova' : 'novas'} fora da entrega` : ''}.`] : [],
        `Link: ${linkOf(b.id)}`,
        OPEN_HOW(b.id),
      ]
      return ok(lines.join('\n'), { ...dataOf(c, b), counts, ...ch ? { chosen: ch.n > 20 ? { n: ch.n } : { n: ch.n, ids: ch.ids } } : {}, ...handed ? { hand: handed } : {} })
    },
  }),
  verb({
    name: 'set',
    houseEffect: 'The board changes for the person and for everyone who opens it.',
    houseTargets: ['board', 'desk'],
    needsProof: true,
    description: 'Change a board: name, view, filter, grouping of the list, how a narrow kanban shows its columns, desk pin. What you leave out stays. A `filter` replaces the whole filter (read the board first to change one condition). Sorting the columns is the screen\'s, not a field.',
    help: 'Muda um quadro: <quadro> (--name, --view, --filter JSON, --group none|agent|tag|tidy, --narrow tabs|vertical|horizontal, --desk <mesa> ou "" para soltar).',
    docs: { board: REF, name: 'The new name.', view: 'kanban, list or panel.', filter: `The new filter, whole. ${FILTER}`, group: 'How the list groups its rows: none, agent, tag or tidy.', narrow: 'How a kanban too narrow for all its columns shows them: horizontal (sanfona horizontal, the default: closed columns as thin rails), vertical (sanfona vertical: one open column between bars) or tabs (guias).', desk: `${DESK} "" takes the pin away.` },
    positional: ['board'],
    async run(c, a) {
      const id = boardIdOf(c, a.board)
      const before = c.store.get(id)
      const raw = { id, ...a.name !== undefined ? { name: a.name } : {}, ...a.view ? { view: a.view } : {}, ...a.filter ? { filter: a.filter } : {}, ...a.group ? { grp: a.group } : {}, ...a.narrow ? { kn: a.narrow } : {}, ...a.desk !== undefined ? { pinDesk: a.desk === '' ? null : a.desk } : {} }
      const b = await ops.setBoard(c, raw)
      const changed = b.rev !== before?.rev
      const lines = [`${changed ? 'Mudei o' : 'Nada mudou no'} ${head(c, b)}.${changed ? ` Mostra: ${filterLine(c, b)}.` : ' Já estava assim.'}`]
      return ok(lines.join('\n'), { ...dataOf(c, b), acted: changed })
    },
  }),
  verb({
    name: 'order',
    houseEffect: 'The list changes for everyone who opens it, and who has it is told the new order.',
    houseTargets: ['board', 'ids'],
    needsProof: true,
    description: 'Put the board\'s list in this order: the issues you name come first, in the order you name them, and the rest follow in the order they had. It is the same as the person dragging them. If the list was handed to an agent, he is told the new order once, 2 s after the last change. `ids` are issue ids or numbers (`#12`).',
    help: 'Põe a lista do quadro nesta ordem: [quadro] <ids…> (as issues citadas primeiro, na ordem dita; as outras depois, como estavam).',
    docs: { board: REF, ids: 'The issues to put first, in order: ids or numbers (`#12`).' },
    positional: ['board'],
    textComplete: true,
    async run(c, a) {
      const b = boardOf(c, a.board)
      const r = await ops.orderList(c, b, a.ids)
      const names = r.placed.map((s) => `#${s.number}`).join(', ')
      const lost = r.missing.length > 0 ? ` Não achei na lista: ${r.missing.join(', ')}.` : ''
      const told = r.changed && (r.board.hands?.length ?? 0) > 0 ? ' Quem tem a lista entregue é avisado da nova ordem em 2 s.' : ''
      if (r.placed.length === 0) return ok(`Nada mudou no quadro “${b.name}” (${b.id}): nenhuma dessas está na lista.${lost}`, { board: b.id, acted: false, missing: r.missing })
      return ok(`${r.changed ? `Pus ${names} em primeiro no quadro “${b.name}” (${b.id}).` : `A lista do quadro “${b.name}” (${b.id}) já estava nessa ordem.`}${lost}${told}`, { board: b.id, acted: r.changed, placed: r.placed.map((s) => s.id), missing: r.missing })
    },
  }),
  verb({
    name: 'hand',
    houseEffect: 'The issues change owner, and the agent is told to take them.',
    houseTargets: ['board', 'agent', 'ids', 'all'],
    needsProof: true,
    description: 'Hand the board\'s list to an agent, as the person\'s "Entregar a…" does: the issues with no owner, or still planning, pass to him; those under way, impeded or presenting with another agent stay with that agent (and are in the delivery all the same). He is told once, with the list in order. What to hand: `all` (the whole open list), `ids` (issues named), or neither: what the person has chosen on her screen ("essas"). With nothing chosen, or more than 20, it refuses and says to ask her.',
    help: 'Entrega a lista a um agente: <agente> [quadro] (--all a lista toda, --ids as citadas; sem nenhum, as que a pessoa escolheu na tela).',
    docs: { board: REF, agent: 'The agent: slot id or the unique name of a live agent.', ids: 'Only these issues (ids or numbers like `#12`), at most 20.', all: 'The whole open list, as in sight.' },
    positional: ['agent'],
    textComplete: true,
    async run(c, a) {
      const b = boardOf(c, a.board)
      const r = await ops.handByVerb(c, b, { agent: a.agent, ...a.ids ? { ids: a.ids } : {}, ...a.all ? { all: true } : {} })
      const lines = [`No quadro “${b.name}” (${b.id}): ${r.said || `${r.handed} entregue${r.handed === 1 ? '' : 's'} ao ${r.agent.name}`}.`, `${r.handed} ${r.handed === 1 ? 'issue entregue' : 'issues entregues'} ao ${r.agent.name}${r.told === 'dropped' ? ', mas o aviso não chegou ao painel dele' : ''}.${r.failed > 0 ? ` ${r.failed} não mudaram de dono (a troca falhou).` : ''}`]
      return ok(lines.join(' '), { board: b.id, agent: r.agent.id, handed: r.handed, failed: r.failed, told: r.told })
    },
  }),
]

/** What only beings with the person's power are offered, as functions: a pane gets none of these, neither as a tool nor on the command line. */
export const BEING_BOARD_VERBS: readonly BoardVerbDef[] = [
  verb({
    name: 'hands',
    houseEffect: 'The agent no longer has the list, and a notice still waiting for it is taken back.',
    houseTargets: ['board', 'agent'],
    needsProof: true,
    description: 'End the delivery of a board\'s list to an agent (`agent`), or every delivery of the board. Who directs each issue stays as it is, and the agent is not told. To hand the list over, or to add issues to a delivery, use `boards.hand`.',
    help: 'Encerra a entrega da lista de um quadro.',
    docs: { board: 'The board: its id or its `tether://board/…` link.', agent: 'Whose delivery ends: the slot id, or the name, as `boards.read` says it. Left out: all of them.' },
    async run(c, a) {
      const b = boardOf(c, a.board)
      const hands = b.hands ?? []
      const agent = a.agent
      const byId = agent === undefined ? undefined : hands.find((h) => h.agent === agent)
      const gone = agent === undefined ? hands : byId ? [byId] : hands.filter((h) => h.name === agent || nameOfSlot(c)(h.agent) === agent)
      if (agent !== undefined && gone.length > 1) throw new BoardError('bad-arg', `hands: mais de um agente com esse nome tem a lista do quadro ${b.id}; diga o id de um deles: ${gone.map((h) => h.agent).join(', ')}`)
      if (gone.length === 0) return ok(`Nada mudou no quadro “${b.name}” (${b.id}): ${agent === undefined ? 'a lista não está entregue a ninguém' : 'a lista não está com esse agente'}.`, { board: b.id, acted: false, ended: [] })
      for (const h of gone) await ops.setHands(c, { id: b.id, hands: without(ops.readBoardRecord(c, { id: b.id }).hands ?? [], h.agent), cancel: h.id })
      const names = gone.map((h) => nameOfSlot(c)(h.agent) || h.name)
      return ok(`Lista do quadro “${b.name}” (${b.id}) tirada de ${names.join(', ')}. Quem dirige cada issue continua.`, { board: b.id, acted: true, ended: gone.map((h) => h.agent) })
    },
  }),
  verb({
    name: 'remove',
    houseEffect: 'The board leaves the person\'s list and closes wherever it is open; nothing in the tether brings it back.',
    houseTargets: ['board'],
    needsProof: true,
    description: 'Remove a board. The issues it shows stay as they are. No function restores it, so pass `confirm: true`; without it nothing is done.',
    help: 'Remove um quadro (não volta).',
    docs: { board: 'The board: its id or its `tether://board/…` link.', confirm: 'true: you are sure.' },
    async run(c, a) {
      const b = boardOf(c, a.board)
      if (a.confirm !== true) return fail('needs-confirm', `nada foi removido: o quadro “${b.name}” (${b.id}) não volta. Chame de novo com confirm: true se é isso mesmo`)
      await ops.removeBoard(c, { id: b.id })
      return ok(`Removi o quadro “${b.name}” (${b.id}). As issues continuam como estavam.`, { board: b.id, removed: true })
    },
  }),
]

/** The door's instructions for the whole namespace: short, and never pushy. */
/** The one-line summary of the extension in the door's instructions (kept inside the client's cut). */
export const SUMMARY = 'Saved cuts of the issues (name, filter, view) the person opens on her screen; load skill tether:board.'

export const INSTRUCTIONS = [
  'Boards are saved cuts of the issues (a name, a filter, a way of looking) that the person opens on her screen.',
  'Make one only when she asks; `boards_list` first. The answers carry the link; open it with `tether focus <link> --pad desk|panel|global`.',
  'A board only reads the issues. The skill `board` has the step by step.',
].join('\n')

const NOT_PROVEN_CALLER = 'chamador sem prova de identidade'

/** What the refused caller does next: the tools always carry the proof; a pane started again gets a new key. */
const NOT_PROVEN_TEXT = 'este verbo só roda com prova de quem chama; use as ferramentas boards_* do servidor tether, ou reinicie a guia para ela receber a chave de novo. Nada foi feito.'

/** Fails closed: only an explicit `false` lets a call run without proof; a rule that throws counts as needing it. */
const provingNeeded = (needs: BoardVerbDef['needsProof'], args: Record<string, unknown>): boolean => {
  try { return (typeof needs === 'function' ? needs(args) : needs) !== false } catch { return true }
}

/** A call that came without the proof of identity leaves marked, in the data, the text and the log. */
function mark(r: VerbResult, caller: VerbCaller, name: string, log: (m: string) => void): VerbResult {
  if (caller.proven) return r
  log(`boards ${name} chamado por ${caller.slotId} sem prova de identidade (${caller.via})`)
  const data = typeof r.data === 'object' && r.data !== null && !Array.isArray(r.data) ? r.data : {}
  return { ...r, text: `${r.text} (${NOT_PROVEN_CALLER})`, data: { ...data, proven: false } }
}

/** The input schema of a verb, derived from its `VERB_ARGS`. */
export const inputOf = (def: BoardVerbDef): Record<string, unknown> => inputSchemaOf(VERB_ARGS[def.name], def.docs)

/** Registers at once (the tools exist from the first `initialize`); a call waits for the record, which `ready` says. */
export function registerBoardVerbs(api: Pick<TetherDaemon, 'verbs' | 'log'> & SightApi & Partial<Pick<TetherDaemon, 'delivery'>>, ready: Promise<ops.BoardsCtx>): IDisposable[] {
  const out: IDisposable[] = []
  for (const def of [...BOARD_VERBS, ...BEING_BOARD_VERBS]) {
    out.push(api.verbs.register({
      ns: VERB_NS, name: def.name, description: def.description, help: def.help, input: inputOf(def), ...BEING_BOARD_VERBS.includes(def) ? { beings: 'total' as const, exits: [] } : { beings: true as const },
      ...def.houseEffect ? { houseEffect: def.houseEffect, houseTargets: def.houseTargets ?? [] } : {}, ...def.textComplete ? { textComplete: true } : {}, ...def.positional ? { positional: def.positional } : {},
      run: async (caller, raw) => {
        if (!caller.proven && provingNeeded(def.needsProof, raw)) {
          api.log(`boards ${def.name} recusado a ${caller.slotId}: sem prova de identidade (${caller.via})`)
          return fail('not-proven', NOT_PROVEN_TEXT, { proven: false })
        }
        let r: VerbResult
        try {
          const whole = await ready
          const sight = sightOf(api, caller)
          const author = caller.being || sight ? { ...authorOfCaller(caller), ...(actsAsPerson(api, caller) ? { asPerson: true as const } : {}) } : undefined
          // A sight that cannot be applied shows nothing: the call is refused, never answered whole.
          if (sight && !(whole.slots && api.delivery)) throw new Error('boards: no slots or delivery to see through')
          const ctx = { ...(sight ? boardsSeenBy(whole, whole.slots!, api.delivery!, sight) : whole), ...(author ? { author } : {}) }
          r = await unscoped(api, () => def.run(ctx, readVerbArgs(def.name, raw), caller.state.desk?.id))
        } catch (e) {
          r = failOf(e)
          if ((r.data as { error?: string }).error === 'internal') api.log(`boards ${def.name}: ${(e as Error).stack ?? (e as Error).message}`)
        }
        return mark(r, caller, def.name, (m) => api.log(m))
      },
    }))
  }
  out.push(api.verbs.instructions(INSTRUCTIONS, SUMMARY))
  return out
}
