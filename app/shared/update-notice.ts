// What the window shows about the update channel, made from the checker's recorded state (src/update/state.ts): the view main
// sends to the renderer and the notices it is worth. Applying an update is still the install line. Pure.
import type { UpdateDisabled, UpdateResultKind, UpdateState } from '../../src/update/state.ts'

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
}

/** A state recorded by another version of the app says nothing about this one: only its last check is kept. */
export function updateView(state: UpdateState | undefined, current: string): UpdateView {
  const view: UpdateView = { current, kind: 'unknown', notes: [] }
  if (!state) return view
  if (state.lastCheck) view.lastCheck = state.lastCheck
  if (state.disabled) view.disabled = state.disabled
  if (state.current !== current) return view
  view.kind = state.result.kind
  if (hasNewer(view.kind) && state.result.version) view.version = state.result.version
  if (hasNewer(view.kind)) view.notes = state.result.notes ?? []
  const e = state.lastError
  if (e) view.lastError = { code: e.code, message: e.message, security: e.security === true }
  return view
}

export function hasNewer(kind: UpdateResultKind): boolean {
  return kind === 'available' || kind === 'required' || kind === 'blocked-current'
}

export interface UpdateNotice {
  /** `toast`: passes on its own, once per version. `card`: stays until the person closes it, and goes to the bell. */
  type: 'toast' | 'card'
  /** What identifies it, so it is not repeated. */
  key: string
  title: string
  body: string
}

export function updateNotices(view: UpdateView): UpdateNotice[] {
  const out: UpdateNotice[] = []
  const { kind, version, current } = view
  if (version && kind === 'available') {
    out.push({ type: 'toast', key: `available:${version}`, title: `Tether ${version} disponível`, body: `Você está na ${current}.` })
  } else if (version && kind === 'required') {
    out.push({ type: 'card', key: `required:${version}`, title: `Atualização obrigatória: Tether ${version}`, body: `A ${current} está abaixo da versão mínima. Atualize pela linha de instalação.` })
  } else if (version && kind === 'blocked-current') {
    out.push({ type: 'card', key: `blocked:${current}:${version}`, title: `A versão ${current} foi bloqueada`, body: `Atualize para a ${version} pela linha de instalação.` })
  }
  if (view.lastError?.security) {
    out.push({ type: 'card', key: `security:${view.lastError.code}`, title: 'Atualização recusada por segurança', body: view.lastError.message })
  }
  return out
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
  const e = view.lastError
  lines.push(['Último erro', e ? `${e.security ? 'Falha de segurança: ' : ''}${e.message}` : 'nenhum'])
  return lines
}
