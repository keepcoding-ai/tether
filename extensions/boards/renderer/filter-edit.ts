// How the filter changes under the person's hand: each change is a new Filter (never an edit in place), and each condition has its
// editor, written as the rows of a menu whose switches and choices stay open while they are moved. Pure (the rows are data); the
// pane gives `commit` (which sends `set` with the new filter) and the lists to choose from. A record that carries conditions the
// screen does not edit keeps it whole: every change starts from the filter as it is.
import type { ContextMenuRow } from '../../../app/renderer/ext-api.ts'
import { PAUSE_MANY, STAGE_MANY } from '../../issues/words.ts'
import {
  RESTS, STAGES, conds, dirName, momRests, momStages, type AgentRole, type Cond, type DateKind, type Filter, type MeFilter, type Rest, type Stage, type TagHow,
} from '../filter-rules.ts'
import { agentWord, deskWord, DIR_OFF, farName, manyOf } from '../away-refs.ts'
import { HERE, NONE } from '../desk-rules.ts'
import { inBlocks } from './menu-groups.ts'

/** The conditions the table lists, in the order of the sentence. */
export const EDITABLE: readonly Cond[] = ['me', 'agent', 'tags', 'dir', 'desk', 'date', 'mom', 'text']
/** The label of a condition in the open table, and what it is about (its tooltip). */
export const COND_NAME: Record<Cond, string> = { me: 'com você', agent: 'agente', tags: 'etiquetas', dir: 'projeto', desk: 'mesa', date: 'data', mom: 'momento', text: 'palavra' }
export const COND_TIP: Record<Cond, string> = {
  me: 'O que espera por você', agent: 'Quem está nela', tags: 'Com que etiquetas', dir: 'A pasta onde o trabalho acontece', desk: 'Em que mesa está a issue', date: 'Quando', mom: 'Em que momento está', text: 'Que palavra aparece',
}
/** The menu that adds a condition ("Só as issues…"). */
export const ADD_TITLE = 'Só as issues…'
export const ADD_LABEL: Record<Cond, string> = {
  me: 'que esperam por você', agent: 'de um agente', tags: 'com uma etiqueta', dir: 'de um projeto', desk: 'de uma mesa', date: 'de uma data', mom: 'de um momento', text: 'com uma palavra',
}
export const STAGE_LABEL: Record<Stage, string> = STAGE_MANY

// ---- the changes -----------------------------------------------------------------------------

export function dropCond(f: Filter, k: Cond): Filter {
  const out: Filter = { ...f }
  delete out[k]
  return out
}

/** The conditions the table can still add. */
export const missing = (f: Filter): Cond[] => { const on = conds(f); return EDITABLE.filter((k) => !on.includes(k)) }

export const setMe = (f: Filter, me: MeFilter): Filter => ({ ...f, me })

const agentOf = (f: Filter): NonNullable<Filter['agent']> => f.agent ?? { role: 'any', not: false, v: [] }
export const setAgentRole = (f: Filter, role: AgentRole): Filter => ({ ...f, agent: { ...agentOf(f), role } })
export const setAgentNot = (f: Filter, not: boolean): Filter => ({ ...f, agent: { ...agentOf(f), not } })
export function toggleAgent(f: Filter, slot: string, on: boolean): Filter {
  const a = agentOf(f)
  const v = on ? (a.v.includes(slot) ? a.v : [...a.v, slot]) : a.v.filter((x) => x !== slot)
  return { ...f, agent: { ...a, v } }
}

const tagsOf = (f: Filter): NonNullable<Filter['tags']> => f.tags ?? { how: 'any', v: [] }
export const setTagHow = (f: Filter, how: TagHow): Filter => ({ ...f, tags: { ...tagsOf(f), how } })
export function toggleTag(f: Filter, tag: string, on: boolean): Filter {
  const t = tagsOf(f)
  const v = on ? (t.v.includes(tag) ? t.v : [...t.v, tag]) : t.v.filter((x) => x !== tag)
  return { ...f, tags: { ...t, v } }
}

/** One project (a folder) in or out of the condition; the last one out takes the condition away. */
export function toggleDir(f: Filter, dir: string, on: boolean): Filter {
  const now = f.dir ?? []
  const v = on ? (now.includes(dir) ? now : [...now, dir]) : now.filter((x) => x !== dir)
  return v.length === 0 ? dropCond(f, 'dir') : { ...f, dir: v }
}

/** One entry of the mesa condition ("esta mesa", "sem mesa" or a desk id) in or out; the last one out takes the condition away. */
export function toggleDesk(f: Filter, desk: string, on: boolean): Filter {
  const now = f.desk ?? []
  const v = on ? (now.includes(desk) ? now : [...now, desk]) : now.filter((x) => x !== desk)
  return v.length === 0 ? dropCond(f, 'desk') : { ...f, desk: v }
}

const dateOf = (f: Filter): NonNullable<Filter['date']> => f.date ?? { by: 'changed', k: '7' }
export const setDateBy = (f: Filter, by: 'changed' | 'opened'): Filter => ({ ...f, date: { ...dateOf(f), by } })
export const setDateKind = (f: Filter, k: DateKind): Filter => { const d = dateOf(f); return { ...f, date: { by: d.by, k } } }

/** One stage in or out. The board always lists at least one stage; all of them is "no condition" and the field goes away. */
export function toggleStage(f: Filter, stage: Stage, on: boolean): Filter {
  const now = momStages(f), rests = momRests(f)
  const next = STAGES.filter((s) => (s === stage ? on : now.includes(s)))
  if (next.length === 0 && rests.length === 0) return f
  if (next.length === STAGES.length && rests.length === 0) return dropCond(f, 'mom')
  return { ...f, mom: [...next, ...rests] }
}

/** A rest (suspended, hibernated) in or out of the moments; the stages stay as they were, and with none left the board lists them all again. */
export function toggleRest(f: Filter, rest: Rest, on: boolean): Filter {
  const stages = momStages(f)
  const rests = RESTS.filter((r) => (r === rest ? on : momRests(f).includes(r)))
  if (rests.length === 0) return stages.length === STAGES.length ? dropCond(f, 'mom') : { ...f, mom: stages }
  return { ...f, mom: [...stages, ...rests] }
}

export const setText = (f: Filter, text: string): Filter => (text.trim() === '' ? dropCond(f, 'text') : { ...f, text: text.trim().replace(/\s+/g, ' ') })

/** The word of the box kept in the filter: it joins the words already there. */
export const keepWord = (f: Filter, word: string): Filter => setText(f, [f.text ?? '', word].join(' '))

export const clearAll = (_f: Filter): Filter => ({})

/** A signature of the conditions, to tell a changed filter from the same one. */
export const sameFilter = (a: Filter, b: Filter): boolean => JSON.stringify(a) === JSON.stringify(b)

// ---- the editors, as rows ----------------------------------------------------------------------

export interface EditorCtx {
  /** The filter now (what the person did last is already in it). */
  filter(): Filter
  commit(next: Filter): void
  /** The agents to choose from: those of the window and the owners seen in the board, by slot id. */
  agents(): readonly { slot: string; name: string }[]
  /** The tags seen in the board's issues. */
  tags(): readonly string[]
  /** The projects (folders) of the issues' owners, as the daemon last told them. */
  dirs(): readonly string[]
  /** The desks to choose from, by id: the queue desks, then the four drawers. */
  desks(): readonly { id: string; name: string }[]
  /** The desk the board is pinned to (undefined: it follows the desk of the place), and the way to pin it or let it go (null). */
  pinned(): string | undefined
  pin(desk: string | null): void
  /** Opens the box that asks the word. */
  askText(current: string): void
}

const ROLE_OPTIONS = [
  { value: 'any', label: 'qualquer papel' }, { value: 'owner', label: 'dirige' }, { value: 'to', label: 'é para' }, { value: 'opened', label: 'abriu' },
] as const
const DATE_ROWS: readonly { k: DateKind; label: string }[] = [
  { k: '0', label: 'hoje' }, { k: '7', label: 'nos últimos 7 dias' }, { k: '30', label: 'nos últimos 30 dias' },
  { k: '>7', label: 'há mais de 7 dias' }, { k: '>30', label: 'há mais de 30 dias' },
]
const ME_ROWS: readonly { v: MeFilter; label: string; icon: string }[] = [
  { v: 'any', label: 'qualquer coisa', icon: 'flag' }, { v: 'q', label: 'uma pergunta', icon: 'question' }, { v: 'd', label: 'uma entrega para aprovar', icon: 'check' },
]

/** The rows of one condition's menu. Moving a switch or a choice commits at once and leaves the menu open. */
export function editorRows(k: Cond, ctx: EditorCtx): ContextMenuRow[] {
  const rows: ContextMenuRow[] = []
  const f = (): Filter => ctx.filter()
  const sw = (id: string, icon: string, label: string, get: () => boolean, set: (on: boolean) => void): ContextMenuRow =>
    ({ id, icon, label, run: () => { set(!get()) }, dynamic: true, control: { kind: 'switch', get, set } })
  const choice = (id: string, icon: string, label: string, options: readonly { value: string; label: string }[], get: () => string, set: (v: string) => void): ContextMenuRow =>
    ({ id, icon, label, run: () => {}, dynamic: true, control: { kind: 'choice', options, get, set } })

  if (k === 'me') {
    for (const r of ME_ROWS) rows.push({ id: `boards.me.${r.v}`, icon: r.icon, label: r.label, checked: f().me === r.v, radio: true, dynamic: true, run: () => { ctx.commit(setMe(f(), r.v)) } })
  } else if (k === 'agent') {
    rows.push(choice('boards.agent.role', 'robot', 'Papel', ROLE_OPTIONS, () => agentOf(f()).role, (v) => { ctx.commit(setAgentRole(f(), v as AgentRole)) }))
    rows.push(choice('boards.agent.not', 'robot', 'Das issues', [{ value: 'show', label: 'mostrar' }, { value: 'hide', label: 'esconder' }], () => (agentOf(f()).not ? 'hide' : 'show'), (v) => { ctx.commit(setAgentNot(f(), v === 'hide')) }))
    rows.push({ heading: 'Quais agentes' })
    const chosen = agentOf(f()).v
    const list = [...ctx.agents()]
    for (const slot of chosen) if (!list.some((a) => a.slot === slot)) list.push({ slot, name: agentWord(slot, (id) => id) })
    if (list.length === 0) rows.push({ id: 'boards.agent.none', icon: 'robot', label: 'Nenhum agente por perto', disabled: true, dynamic: true, run: () => {} })
    for (const a of list) rows.push(sw(`boards.agent.${a.slot}`, 'robot', a.name, () => agentOf(f()).v.includes(a.slot), (on) => { ctx.commit(toggleAgent(f(), a.slot, on)) }))
  } else if (k === 'tags') {
    rows.push(choice('boards.tags.how', 'tag', 'As issues têm', [{ value: 'any', label: 'qualquer uma' }, { value: 'all', label: 'todas juntas' }, { value: 'none', label: 'nenhuma delas' }], () => tagsOf(f()).how, (v) => { ctx.commit(setTagHow(f(), v as TagHow)) }))
    rows.push({ heading: 'Quais etiquetas' })
    const list = [...new Set([...ctx.tags(), ...tagsOf(f()).v])].sort((a, b) => a.localeCompare(b))
    if (list.length === 0) rows.push({ id: 'boards.tags.none', icon: 'tag', label: 'Nenhuma etiqueta nas issues deste quadro', disabled: true, dynamic: true, run: () => {} })
    for (const t of list) rows.push(sw(`boards.tag.${t}`, 'tag', t, () => tagsOf(f()).v.includes(t), (on) => { ctx.commit(toggleTag(f(), t, on)) }))
  } else if (k === 'dir') {
    rows.push({ heading: 'Quais projetos' })
    const list = [...new Set([...ctx.dirs(), ...(f().dir ?? [])])].sort((a, b) => dirName(a).localeCompare(dirName(b)) || a.localeCompare(b))
    if (list.length === 0) rows.push({ id: 'boards.dir.none', icon: 'folder', label: 'Nenhum agente com pasta nas issues', disabled: true, dynamic: true, run: () => {} })
    for (const d of list) rows.push(sw(`boards.dir.${d}`, 'folder', farName(d) === undefined ? dirName(d) : `${dirName(d)}, ${DIR_OFF}`, () => (f().dir ?? []).includes(d), (on) => { ctx.commit(toggleDir(f(), d, on)) }))
  } else if (k === 'desk') {
    const has = (d: string) => () => (f().desk ?? []).includes(d)
    rows.push({ heading: 'Quais mesas' })
    rows.push(sw('boards.desk.here', 'monitor', 'Esta mesa (a de onde o quadro está)', has(HERE), (on) => { ctx.commit(toggleDesk(f(), HERE, on)) }))
    rows.push(sw('boards.desk.none', 'monitor', 'Sem mesa', has(NONE), (on) => { ctx.commit(toggleDesk(f(), NONE, on)) }))
    const list = [...ctx.desks()]
    const pin = ctx.pinned()
    for (const d of [...f().desk ?? [], ...(pin !== undefined && farName(pin) !== undefined ? [pin] : [])]) if (d !== HERE && d !== NONE && !list.some((x) => x.id === d)) list.push({ id: d, name: deskWord(d, undefined, manyOf(ctx.desks())) })
    for (const d of list) rows.push(sw(`boards.desk.${d.id}`, 'monitor', d.name, has(d.id), (on) => { ctx.commit(toggleDesk(f(), d.id, on)) }))
    rows.push({ heading: 'Fixar o quadro' })
    rows.push({ id: 'boards.pin.none', icon: 'push-pin', label: 'Segue a mesa do lugar onde está', checked: ctx.pinned() === undefined, radio: true, dynamic: true, run: () => { ctx.pin(null) } })
    for (const d of list) rows.push({ id: `boards.pin.${d.id}`, icon: 'push-pin', label: `Fixado em ${d.name}`, checked: ctx.pinned() === d.id, radio: true, dynamic: true, run: () => { ctx.pin(d.id) } })
  } else if (k === 'mom') {
    for (const s of STAGES) rows.push(sw(`boards.mom.${s}`, 'circle-half', STAGE_LABEL[s], () => momStages(f()).includes(s), (on) => { ctx.commit(toggleStage(f(), s, on)) }))
    rows.push('sep') // the rests are a block of their own: stages and rests together pass MAX_LOOSE
    for (const r of RESTS) rows.push(sw(`boards.mom.${r}`, 'pause', PAUSE_MANY[r], () => momRests(f()).includes(r), (on) => { ctx.commit(toggleRest(f(), r, on)) }))
  } else if (k === 'date') {
    rows.push(choice('boards.date.by', 'circle-half', 'Contando de quando foi', [{ value: 'changed', label: 'mexida' }, { value: 'opened', label: 'aberta' }], () => dateOf(f()).by, (v) => { ctx.commit(setDateBy(f(), v as 'changed' | 'opened')) }))
    const cur = f().date
    for (const r of DATE_ROWS) rows.push({ id: `boards.date.${r.k}`, icon: 'circle-half', label: r.label, checked: cur?.k === r.k, radio: true, dynamic: true, run: () => { ctx.commit(setDateKind(f(), r.k)) } })
  } else {
    rows.push({ id: 'boards.text.edit', icon: 'pencil-simple', label: f().text ? 'Mudar a palavra…' : 'Escolher a palavra…', dynamic: true, run: () => { ctx.askText(f().text ?? '') } })
  }
  if (conds(f()).includes(k)) {
    rows.push('sep')
    rows.push({ id: `boards.drop.${k}`, icon: 'x', label: 'Tirar esta condição', dynamic: true, run: () => { ctx.commit(dropCond(f(), k)) } })
  }
  return rows
}

/** The rows of "Só as issues…": the conditions not in the filter yet. */
export function addRows(f: Filter, open: (k: Cond) => void): ContextMenuRow[] {
  // Eight conditions in a column would be a pile: the table's blocks (who | where | when and the word) apart by a separator.
  return inBlocks(missing(f).map((k): ContextMenuRow => ({ id: `boards.add.${k}`, icon: 'plus', label: ADD_LABEL[k], dynamic: true, run: () => { open(k) } })))
}
