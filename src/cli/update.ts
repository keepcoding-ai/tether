// `tether update status [--json]`: what the app recorded of the update channel and of the last apply
// (<TETHER_HOME>/update/state.json, src/update/state.ts). The CLI only reads it: it has no public key and makes no request.
// `tether update apply|rollback` only asks the app, by a tether:// link, to show its card: the person's click there applies.
import { UPDATE_ASK_URL, type UpdateAsk } from '../../app/shared/tether-url.ts'
import { readUpdateState, updateStatePath, type UpdateState } from '../update/state.ts'
import { parseArgs, UsageError } from './args.ts'
import { openTetherUrl } from './focus.ts'
import { localTime, relativeTime } from './format.ts'

export interface UpdateIo {
  out: (text: string) => void
  home: string
  /** Clock of the "há X min" (tests). */
  now?: number
  /** Hands a tether:// link to the OS (the app). Default: openTetherUrl. */
  openLink?: (url: string) => Promise<void>
}

function applyLine(a: NonNullable<UpdateState['apply']>): string {
  const what = a.kind === 'rollback' ? `volta para a ${a.version}` : a.version
  switch (a.step) {
    case 'staging': return `${what}: baixando e preparando`
    case 'waiting': return `${what}: aguardando ${a.waiting?.length ? a.waiting.join(', ') : 'os agentes pararem'}`
    case 'done': return `${what}: aplicada`
    case 'cancelled': return `${what}: cancelada`
    case 'failed': return a.error?.code === 'reverted' ? `${what}: revertida (${a.error.message})` : `${what}: falhou (${a.error?.message ?? 'sem motivo'})`
    default: return `${what}: trocando de versão`
  }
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
  if (state.apply) lines.push(`aplicação:      ${applyLine(state.apply)}`)
  const newer = state.result.kind !== 'unknown' && state.result.kind !== 'none'
  if (newer) {
    for (const note of state.result.notes ?? []) lines.push(`  - ${note}`)
    lines.push('Para atualizar: tether update apply (ou rode de novo a linha de instalação).')
  }
  return lines.join('\n') + '\n'
}

async function ask(sub: UpdateAsk, rest: string[], io: UpdateIo): Promise<number> {
  if (rest.length > 0) throw new UsageError(`argumento a mais: ${rest[0]}`)
  await (io.openLink ?? openTetherUrl)(UPDATE_ASK_URL[sub])
  io.out(`Pedi ao app que ${sub === 'apply' ? 'atualize' : 'volte para a versão anterior'}. Confirme no cartão que ele abriu: nada muda sem o seu clique.\n`)
  return 0
}

export async function cmdUpdate(args: string[], io: UpdateIo): Promise<number> {
  const [sub, ...rest] = args
  if (sub === 'apply' || sub === 'rollback') return ask(sub, rest, io)
  if (sub !== 'status') throw new UsageError(sub === undefined ? 'uso: tether update status [--json] | tether update apply | tether update rollback' : `subcomando desconhecido: update ${sub}`)
  const p = parseArgs(rest, { flags: ['json'] })
  if (p.positional.length > 0) throw new UsageError(`argumento a mais: ${p.positional[0]}`)
  const state = await readUpdateState(updateStatePath(io.home))
  io.out(p.flags.has('json') ? JSON.stringify(state ?? null, null, 2) + '\n' : formatUpdateStatus(state, io.now))
  return 0
}
