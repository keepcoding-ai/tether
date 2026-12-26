// The pure rules of the SHARED workflow's screens: the tab of one workflow (`tether://workflow/<id>`), the list of all of them, the chip
// a channel draws for its link, and the text form the person edits. No DOM, no clock, no requests: the callers hand in the data and
// draw what these say (unit-tested in test/unit/ext.issues-swf-rules.test.ts).
import type { DialogSpec } from '../../../app/shared/dialog.ts'
import type { OutsideQuote } from '../../channels/renderer/embed.ts'
import { WORKFLOW_LIST_ID, WORKFLOW_PREFIX } from '../manifest.ts'
import { workflowUrl } from '../rules.ts'
import { issueTitled } from '../words.ts'
import { plural } from './view-rules.ts'

// ---- the pane ----------------------------------------------------------------------------------

export const workflowPaneId = (id: string): string => `${WORKFLOW_PREFIX}${id}`
export const workflowParams = (id: string): Record<string, unknown> => ({ workflowId: id })
export const isListPane = (paneId: string): boolean => paneId === WORKFLOW_LIST_ID

/** The workflow of a pane: from its saved params, else from its id (`workflow:<id>`); undefined for the list (`workflow:all`) and for anything else. */
export function workflowIdOf(params: unknown, paneId: string): string | undefined {
  const saved = (params as { workflowId?: unknown } | null | undefined)?.workflowId
  if (typeof saved === 'string' && saved !== '') return saved
  if (isListPane(paneId) || !paneId.startsWith(WORKFLOW_PREFIX) || paneId.length === WORKFLOW_PREFIX.length) return undefined
  return paneId.slice(WORKFLOW_PREFIX.length)
}

// ---- words -------------------------------------------------------------------------------------

export const GONE_TEXT = 'Esse workflow não existe mais'
export const GONE_NEXT = 'Ele foi apagado (o que ele dizia continua guardado no arquivo dele, fora das listas) ou o endereço está errado. Feche esta guia, ou abra a lista dos que existem.'
export const EMPTY_LIST = 'Nenhum workflow ainda'
export const LIST_TITLE = 'Workflows'
export const TAB_TITLE = 'Workflow'

/** How many rules, in words ("1 regra", "3 regras"). */
export const rulesWord = (n: number): string => plural(n, 'regra', 'regras')

/** The chip a channel draws for the link: "workflow compartilhado · <name> · 3 regras". */
export const chipText = (name: string, rules: number): string => `workflow compartilhado · ${name} · ${rulesWord(rules)}`

/** The tab's title for a workflow: its name once known, else the generic word. */
export const tabTitle = (name: string | undefined): string => name?.trim() || TAB_TITLE

/** What "Discutir" puts in the channel's box: the workflow, with the address "Copiar link" gives. */
export const workflowQuote = (w: { id: string; name: string }): OutsideQuote => ({ label: `workflow · ${w.name}`, link: workflowUrl(w.id), text: w.name })

// ---- the text form -----------------------------------------------------------------------------

/** A shared workflow as the screen holds it. */
export interface SharedView { id: string; name: string; line: string; rules: readonly string[] }

const HEADING = /^#+\s+/
const BULLET = /^(?:[-*+]|\d+[.)])\s+/

/** The text the editor starts with: `# name`, the line, one `- rule` per line (what the daemon reads back). */
export const sharedText = (w: Pick<SharedView, 'name' | 'line' | 'rules'>): string =>
  [`# ${w.name}`, ...(w.line === '' ? [] : [w.line]), ...w.rules.map((r) => `- ${r}`)].join('\n')

/** The text a new workflow starts with. */
export const NEW_TEXT = '# Nome do workflow\nPara que serve, numa linha.\n- Uma regra por linha'

export const NO_NAME_SAY = 'O workflow precisa de um nome: a primeira linha é "# nome". Escreva o nome e salve de novo.'
export const NO_RULES_SAY = 'O workflow precisa de ao menos uma regra: escreva cada uma numa linha começando com "- ". Escreva uma e salve de novo.'

/** What the person's text says before it is sent: the name, the line, the rules, or the sentence that refuses it (cause and next step). */
export function readEdit(text: string): { ok: true; name: string; line: string; rules: string[] } | { ok: false; say: string } {
  const lines = text.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter((l) => l !== '')
  const heading = lines.find((l) => HEADING.test(l))
  const name = heading === undefined ? '' : heading.replace(HEADING, '').trim()
  if (name === '') return { ok: false, say: NO_NAME_SAY }
  const rules = lines.filter((l) => BULLET.test(l)).map((l) => l.replace(BULLET, '').trim()).filter((l) => l !== '')
  if (rules.length === 0) return { ok: false, say: NO_RULES_SAY }
  const line = lines.filter((l) => !HEADING.test(l) && !BULLET.test(l)).join(' ')
  return { ok: true, name, line, rules }
}

/** The editor holds something other than what was saved. */
export const editDiffers = (text: string, saved: string): boolean => text !== saved

// ---- the ⋯ rows --------------------------------------------------------------------------------

export type SwfState = 'loading' | 'ready' | 'gone' | 'failed'

export interface SwfRowSpec { id: string; icon: string; label: string; danger?: true; disabled?: true; pin?: 'primary' }

/** The ids of the tab's rows (stable: the person pins them in the bar). Save and cancel are rows only while the editor is open. */
export const SWF_ROW = {
  edit: 'issues.swf-edit', apply: 'issues.swf-apply', discuss: 'issues.swf-discuss', copy: 'issues.swf-copy', remove: 'issues.swf-remove', new: 'issues.swf-new',
  save: 'issues.swf-save', cancel: 'issues.swf-cancel',
} as const

/** The editor's two rows (pinned: they are the bar's buttons while it is open); the save is off while it is being written. */
export function editRows(writing: boolean): SwfRowSpec[] {
  return [
    { id: SWF_ROW.save, icon: 'floppy-disk', label: 'Salvar', pin: 'primary', ...(writing ? { disabled: true as const } : {}) },
    { id: SWF_ROW.cancel, icon: 'x', label: 'Cancelar', pin: 'primary' },
  ]
}

/**
 * The ⋯ of a workflow's tab. While it is being read, or gone, or the editor is open, there is nothing to act on (the rows stay, so the
 * bar does not jump, but off); a workflow that is gone has no rows at all.
 */
export function swfRows(state: SwfState, editing: boolean, busy: boolean): SwfRowSpec[] {
  if (state === 'gone') return []
  const off = state !== 'ready' || editing || busy
  const row = (id: string, icon: string, label: string, extra: { danger?: true; always?: true; pin?: true } = {}): SwfRowSpec => ({
    id, icon, label, ...(extra.danger ? { danger: true as const } : {}), ...(extra.pin ? { pin: 'primary' as const } : {}), ...(off && !extra.always ? { disabled: true as const } : {}),
  })
  return [
    row(SWF_ROW.edit, 'pencil-simple', 'Editar', { pin: true }),
    row(SWF_ROW.apply, 'checks', 'Aplicar numa issue', { pin: true }),
    row(SWF_ROW.discuss, 'chats-circle', 'Discutir'),
    row(SWF_ROW.copy, 'link', 'Copiar link', { always: true }),
    row(SWF_ROW.remove, 'trash', 'Apagar', { danger: true }),
  ]
}

/** The ⋯ of the list's tab: only the new workflow. */
export function listRows(editing: boolean): SwfRowSpec[] {
  return [{ id: SWF_ROW.new, icon: 'plus', label: 'Novo workflow', ...(editing ? { disabled: true as const } : {}) }]
}

/** The list's rows while the editor of a new workflow is open: the same two as one workflow's editor. */
export function listEditRows(writing: boolean): SwfRowSpec[] {
  return [...listRows(true), ...editRows(writing)]
}

// ---- the list ----------------------------------------------------------------------------------

export interface ListItem { id: string; name: string; line: string; rules: number }

/** One row of the list: the name, what it is for and how many rules; the words of the count come with it. */
export const listRow = (w: ListItem): { id: string; name: string; line: string; count: string } => ({ id: w.id, name: w.name, line: w.line, count: rulesWord(w.rules) })

// ---- apply: the issues to pick -----------------------------------------------------------------

/** One open issue as a pick lists it: its number and title. */
export const issueChoice = (s: { id: string; title: string; number: number }): { value: string; label: string } => ({ value: s.id, label: issueTitled(s) })

export const APPLY_EMPTY = 'Nenhuma issue aberta. Abra uma issue e aplique o workflow nela pelo ⋯.'

// ---- remove ------------------------------------------------------------------------------------

export const REMOVE_KEEP = 'keep'
export const REMOVE_GO = 'remove'

/** The question "Apagar" asks (never a silent act): the default is to keep. */
export function removeDialog(name: string): DialogSpec {
  return {
    situation: 'issues-workflow-remove', tone: 'warn', icon: 'trash', title: `Apagar o workflow “${name}”?`,
    message: 'Quem abrir o link depois vai ler que ele não existe mais.',
    choices: [
      { id: REMOVE_KEEP, icon: 'check', label: 'Manter', consequence: 'Nada muda.', tone: 'safe' },
      { id: REMOVE_GO, icon: 'trash', label: 'Apagar', consequence: 'Ele sai das listas, e o que dizia continua guardado no arquivo dele; as issues que o copiaram ficam com as regras delas.', tone: 'destructive' },
    ],
    defaultChoice: REMOVE_KEEP,
  }
}

/**
 * The rows of a menu that has no tab around it (the pad's detail), with the one that ends the act declared as the menu's close row
 * (`sameAs`, the way the core already understands): "Ações rápidas…" then stands before it, as it does before the tab's own close.
 */
export function closingRow<R extends 'sep' | { id: string }>(rows: readonly R[], id: string): (R | (R & { sameAs: 'pane.close' }))[] {
  return rows.map((r) => (r !== 'sep' && (r as { id: string }).id === id ? { ...(r as object), sameAs: 'pane.close' as const } as R & { sameAs: 'pane.close' } : r))
}
