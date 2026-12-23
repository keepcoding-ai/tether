// `tether update status [--json]`: what the app's last check of the update channel recorded
// (<TETHER_HOME>/update/state.json, src/update/state.ts). The CLI only reads it: it has no public key and makes no request.
import { readUpdateState, updateStatePath, type UpdateState } from '../update/state.ts'
import { parseArgs, UsageError } from './args.ts'
import { localTime, relativeTime } from './format.ts'

export interface UpdateIo {
  out: (text: string) => void
  home: string
  /** Clock of the "há X min" (tests). */
  now?: number
}

function available(state: UpdateState): string {
  const { kind, version, minVersion } = state.result
  switch (kind) {
    case 'none': return 'nenhuma, esta é a mais recente'
    case 'available': return `${version}`
    case 'required': return `${version} (obrigatória: a versão atual está abaixo da mínima ${minVersion})`
    case 'blocked-current': return `${version} (a versão atual foi bloqueada)`
    default: return 'ainda não se sabe'
  }
}

export function formatUpdateStatus(state: UpdateState | undefined, now: number = Date.now()): string {
  if (!state) return 'O app ainda não checou atualizações (ele checa pouco depois de aberto).\n'
  const lines = [
    `versão atual:   ${state.current}`,
    `disponível:     ${available(state)}`,
    `checada:        ${state.lastCheck ? `${localTime(state.lastCheck)} (${relativeTime(state.lastCheck, now)})` : 'nunca'}`,
    `canal:          ${state.channel}`,
  ]
  if (state.disabled) lines.push(`checagem:       desligada (${state.disabled})`)
  const e = state.lastError
  lines.push(`último erro:    ${e ? `${e.security ? 'FALHA DE SEGURANÇA: ' : ''}${e.message} (${localTime(e.at)})` : 'nenhum'}`)
  const newer = state.result.kind !== 'unknown' && state.result.kind !== 'none'
  if (newer) {
    for (const note of state.result.notes ?? []) lines.push(`  - ${note}`)
    lines.push('Para atualizar, rode de novo a linha de instalação.')
  }
  return lines.join('\n') + '\n'
}

export async function cmdUpdate(args: string[], io: UpdateIo): Promise<number> {
  const [sub, ...rest] = args
  if (sub !== 'status') throw new UsageError(sub === undefined ? 'uso: tether update status [--json]' : `subcomando desconhecido: update ${sub}`)
  const p = parseArgs(rest, { flags: ['json'] })
  if (p.positional.length > 0) throw new UsageError(`argumento a mais: ${p.positional[0]}`)
  const state = await readUpdateState(updateStatePath(io.home))
  io.out(p.flags.has('json') ? JSON.stringify(state ?? null, null, 2) + '\n' : formatUpdateStatus(state, io.now))
  return 0
}
