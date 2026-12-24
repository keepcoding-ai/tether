// What the window shows about updates, made from the recorded state (src/update/state.ts) and, in a versioned install, from
// current.json (src/update/layout.ts): the view main sends to the renderer, the notices it is worth and the buttons each place
// offers. Only the person's click on one of them applies or goes back. Outside a versioned install it is the install line. Pure.
import type { Current } from '../../src/update/layout.ts'
import type { ApplyMode, UpdateApply, UpdateDisabled, UpdateResultKind, UpdateState } from '../../src/update/state.ts'

/** The line that installs (and updates) the tether, run in PowerShell. */
export const INSTALL_LINE = 'irm https://raw.githubusercontent.com/keepcoding-ai/shared/main/tether/install.ps1 | iex'

export interface UpdateView {
  /** The running version. */
  current: string
  kind: UpdateResultKind
  /** The newer (or required) version; only with a kind that has one. */
  version?: string
  notes: string[]
  lastCheck?: string
  lastError?: { code: string; message: string; security: boolean }
  disabled?: UpdateDisabled
  /** A versioned install: it can apply by itself. */
  installable?: true
  /** The version there is to go back to. */
  previous?: string
  /** An apply or a rollback in course. */
  progress?: { version: string; rollback: boolean; step: ProgressStep; holders: string[] }
  /** "Atualizar agora" was refused, and why. */
  refused?: { version: string; rollback: boolean; reason: string; at: string }
  /** It failed in a way the person can act on. */
  failed?: { version: string; rollback: boolean; code: string; message: string; at: string }
  /** The launcher went back: `version` did not come up. */
  reverted?: { version: string; at: string }
  /** The running version was just applied and confirmed. */
  updated?: { at: string; rollback: boolean }
  /** The keys of the cards the person closed for good. */
  closed?: string[]
  /** The launcher could not write in the install folder `root` and opened this version, the last confirmed one. */
  unwritable?: { root: string }
}

export type ProgressStep = 'staging' | 'waiting' | 'handoff' | 'switching' | 'relaunching'

/** What main reads besides the state: the versioned install and the cards already closed. */
export interface LocalUpdate { root: string; installed: Current; closed?: string[]; unwritable?: boolean }

/** The failures with something for the person to do: try again, free the disk, open the app again. */
const ACTIONABLE = new Set(['network', 'http', 'timeout', 'hash', 'disk', 'unpack', 'locked', 'stale', 'unknown'])
const PROGRESS = new Set<string>(['staging', 'waiting', 'handoff', 'switching', 'relaunching'])

function applyView(view: UpdateView, record: UpdateApply | undefined, { root, installed }: LocalUpdate): void {
  const { current } = view
  if (installed.current !== current) return
  view.installable = true
  if (installed.previous && installed.previous !== current && !installed.bad.includes(installed.previous)) view.previous = installed.previous
  // current.json is what says the launcher went back; a later switch leaves a `previous`, and then it is old news.
  const failure = installed.failure
  if (failure && failure.version !== current && !installed.previous && installed.bad.includes(failure.version)) view.reverted = { version: failure.version, at: failure.at }
  if (!record || record.root !== root) return
  const rollback = record.kind === 'rollback'
  const { version, step, at, error } = record
  if (step === 'done') {
    if (version === current && installed.confirmed === current) view.updated = { at, rollback }
    return
  }
  if (record.from !== current || installed.bad.includes(version)) return
  if (PROGRESS.has(step)) view.progress = { version, rollback, step: step as ProgressStep, holders: record.waiting ?? [] }
  else if (step === 'failed' && error?.code === 'handoff-refused') view.refused = { version, rollback, reason: error.message, at }
  else if (step === 'failed' && error && ACTIONABLE.has(error.code)) view.failed = { version, rollback, code: error.code, message: error.message, at }
}

/** A state recorded by another version of the app says nothing about this one: only its last check is kept. */
export function updateView(state: UpdateState | undefined, current: string, local?: LocalUpdate): UpdateView {
  const view: UpdateView = { current, kind: 'unknown', notes: [] }
  if (local) {
    applyView(view, state?.apply, local)
    if (local.unwritable) view.unwritable = { root: local.root }
    if (local.closed?.length) view.closed = local.closed
  }
  if (!state) return view
  if (state.lastCheck) view.lastCheck = state.lastCheck
  if (state.disabled) view.disabled = state.disabled
  if (state.current !== current) return view
  view.kind = state.result.kind
  // It may have failed here after the check that found it.
  if (state.result.version && hasNewer(view.kind) && local?.installed.bad.includes(state.result.version)) view.kind = 'none'
  if (hasNewer(view.kind) && state.result.version) view.version = state.result.version
  if (hasNewer(view.kind)) view.notes = state.result.notes ?? []
  const e = state.lastError
  if (e) view.lastError = { code: e.code, message: e.message, security: e.security === true }
  return view
}

export function hasNewer(kind: UpdateResultKind): boolean {
  return kind === 'available' || kind === 'required' || kind === 'blocked-current'
}

export type UpdateActionId = 'update.copy' | 'update.when-idle' | 'update.now' | 'update.rollback-when-idle' | 'update.rollback-now' | 'update.cancel'
export interface UpdateAction { id: UpdateActionId; label: string; primary?: true }

export const COPY_ACTION: UpdateAction = { id: 'update.copy', label: 'Copiar linha de instalação' }

/** "Quando pararem" (the default) and "Atualizar agora", or the two ways back. */
export function startActions(rollback = false): UpdateAction[] {
  return [
    { id: rollback ? 'update.rollback-when-idle' : 'update.when-idle', label: 'Quando pararem', primary: true },
    { id: rollback ? 'update.rollback-now' : 'update.now', label: rollback ? 'Voltar agora' : 'Atualizar agora' },
  ]
}

function waitingActions(rollback: boolean): UpdateAction[] {
  return [{ id: rollback ? 'update.rollback-now' : 'update.now', label: rollback ? 'Voltar agora' : 'Atualizar agora', primary: true }, { id: 'update.cancel', label: 'Cancelar' }]
}

/** What an action asks of main; undefined for one that asks nothing of it. */
export function actionRequest(id: string): { rollback: boolean; mode: ApplyMode } | undefined {
  const m = /^update\.(rollback-)?(now|when-idle)$/.exec(id)
  return m ? { rollback: !!m[1], mode: m[2] as ApplyMode } : undefined
}

/** The buttons of the popover and of Settings › Atualizações. */
export function panelActions(view: UpdateView): UpdateAction[] {
  if (view.progress) return view.progress.step === 'waiting' ? waitingActions(view.progress.rollback) : []
  return view.installable && hasNewer(view.kind) && view.version ? startActions() : []
}

/** Where an apply or a rollback is, in words; undefined when there is none. */
export function progressText(view: UpdateView): string | undefined {
  const p = view.progress
  if (!p) return undefined
  if (p.step === 'waiting') return `Aguardando: ${p.holders.length ? p.holders.join(', ') : 'há agentes trabalhando'}`
  if (p.step === 'staging') return `Baixando e preparando a ${p.version}`
  return `${p.rollback ? 'Voltando' : 'Trocando'} para a ${p.version}`
}

export interface UpdateNotice {
  /** `toast`: passes on its own, once per version. `card`: stays until the person closes it. */
  type: 'toast' | 'card'
  /** What identifies it, so it is not repeated. */
  key: string
  title: string
  body: string
  /** A card that also goes to the bell and, out of front, to Windows. */
  bell: boolean
  /** A card that, once closed, never comes back. */
  once?: true
  actions: UpdateAction[]
}

export function updateNotices(view: UpdateView): UpdateNotice[] {
  const out: UpdateNotice[] = []
  const { kind, version, current, progress, refused, failed, reverted, updated } = view
  const card = (key: string, title: string, body: string, actions: UpdateAction[] = [], extra: Partial<UpdateNotice> = {}): void => {
    out.push({ type: 'card', key, title, body, bell: true, actions, ...extra })
  }
  const toast = (key: string, title: string, body: string): void => { out.push({ type: 'toast', key, title, body, bell: false, actions: [] }) }
  const install = view.installable ? startActions() : [COPY_ACTION]
  const how = view.installable ? '' : ' pela linha de instalação'
  if (reverted) card(`reverted:${reverted.version}:${reverted.at}`, `Revertido: voltei para a ${current}`, `A ${reverted.version} não confirmou que subiu nesta máquina, e não será tentada de novo.`, [], { once: true })
  if (view.unwritable) {
    card(`unwritable:${current}`, 'Não consegui gravar a atualização', `Abri a ${current}, a última que funcionou. Confira o espaço em disco e a permissão da pasta ${view.unwritable.root}.`)
  }
  if (updated) toast(`updated:${current}:${updated.at}`, updated.rollback ? `De volta ao Tether ${current}` : `Tether atualizado para a ${current}`, '')
  if (progress) {
    if (progress.step === 'waiting') {
      card(`waiting:${progress.version}`, `Aguardando para ${progress.rollback ? 'voltar' : 'atualizar'} para a ${progress.version}`,
        progress.holders.length ? `Esperando pararem: ${progress.holders.join(', ')}.` : 'Esperando os agentes pararem.', waitingActions(progress.rollback), { bell: false })
    }
  } else if (refused) {
    card(`refused:${refused.version}:${refused.at}`, `Aguardando: a ${refused.version} não pôde entrar agora`, refused.reason, [{ ...startActions(refused.rollback)[0]! }], { bell: false, once: true })
  } else if (failed) {
    const retry: UpdateAction[] = failed.code === 'stale' ? [] : [{ id: failed.rollback ? 'update.rollback-when-idle' : 'update.when-idle', label: 'Tentar de novo', primary: true }]
    card(`failed:${failed.version}:${failed.at}`, `Falhou: ${failed.rollback ? 'a volta' : 'a atualização'} para a ${failed.version}`, failed.message, retry, { once: true })
  } else if (version && kind === 'available') {
    toast(`available:${version}`, `Tether ${version} disponível`, `Você está na ${current}.`)
  } else if (version && kind === 'required') {
    card(`required:${version}`, `Atualização obrigatória: Tether ${version}`, `A ${current} está abaixo da versão mínima. Atualize${how}.`, install)
  } else if (version && kind === 'blocked-current') {
    card(`blocked:${current}:${version}`, `A versão ${current} foi bloqueada`, `Atualize para a ${version}${how}.`, install)
  }
  if (view.lastError?.security) card(`security:${view.lastError.code}`, 'Atualização recusada por segurança', view.lastError.message)
  return view.closed ? out.filter(n => !view.closed!.includes(n.key)) : out
}

export function notesText(notes: readonly string[]): string {
  return notes.length ? notes.map(n => `• ${n}`).join('\n') : 'Esta versão não traz notas.'
}

const two = (n: number): string => String(n).padStart(2, '0')

export function lastCheckText(iso: string | undefined): string {
  const d = iso ? new Date(iso) : undefined
  if (!d || Number.isNaN(d.getTime())) return 'nunca'
  return `${two(d.getDate())}/${two(d.getMonth() + 1)} às ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** The lines of Settings › Atualizações, label and value. */
export function statusLines(view: UpdateView): [string, string][] {
  const lines: [string, string][] = [
    ['Versão atual', view.current],
    ['Disponível', view.version ?? (view.kind === 'none' ? 'nenhuma, esta é a mais recente' : 'ainda não se sabe')],
    ['Última checagem', lastCheckText(view.lastCheck)],
  ]
  if (view.disabled) lines.push(['Checagem', `desligada (${view.disabled})`])
  const going = progressText(view)
  if (going) lines.push(['Em andamento', going])
  if (view.refused) lines.push(['Não começou', view.refused.reason])
  if (view.failed) lines.push(['Falhou', view.failed.message])
  if (view.unwritable) lines.push(['Instalação', `não consegui gravar em ${view.unwritable.root}`])
  if (view.reverted) lines.push(['Revertido', `a ${view.reverted.version} não subiu nesta máquina`])
  const e = view.lastError
  lines.push(['Último erro', e ? `${e.security ? 'Falha de segurança: ' : ''}${e.message}` : 'nenhum'])
  return lines
}
