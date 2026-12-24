// Every situation the app puts to the user, one declarative definition each (app/shared/dialog.ts).
// Each one is written from what it has to communicate: what is at stake, what each choice does to it.
// The copy is consequence-first and differs by what is actually there (an agent running, nothing
// running, a shell with no session to resume).
import { agentTable } from './agent-ui.ts'
import { folderNameOf, slotIsLive } from '../shared/agent-info.ts'
import type { Profile, SlotKind, SlotState } from '../../src/daemon/protocol.ts'
import type { DialogContext, DialogSpec } from '../shared/dialog.ts'
import type { LeaveNotice, LeaveQuestion } from './pane-leave.ts'
import type { DerivedAgent, LinkAssociation } from '../shared/api.ts'
import { isRetiredProfile, RETIRED_PROFILE_LABEL } from '../../src/core/motor-shown.ts'
import { isUnsafe } from '../../src/core/unsafe.ts'
import { KIND_ICON } from './icons.ts'
import { identityOf } from './agent-identity-rules.ts'
import { emblemOfPanel } from './tab-emblems.ts'
import { pauseFirstConsequence } from './sessions-rules.ts'

/** "o Claude", "o soul", "o shell": the subject of every sentence about the panel. */
const SUBJECT: Record<SlotKind, string> = agentTable('o shell', ui => `o ${ui.label}`, n => `o ${n}`)
const SUBJECT_CAP: Record<SlotKind, string> = agentTable('O shell', ui => `O ${ui.label}`, n => `O ${n}`)

export const folderName = folderNameOf

/** The slot has a process (or is about to get one). */
export function isLive(s: SlotState): boolean {
  return slotIsLive(s)
}

function panelContext(s: SlotState): DialogContext {
  const lines = [s.cwd]
  if (s.binding?.sessionId) lines.push(`sessão ${s.binding.sessionId.slice(0, 8)}`)
  if (s.profileName) lines.push(`perfil ${s.profileName}`)
  const status = s.restarting ? { label: 'reiniciando', tone: 'warn' as const }
    : s.status === 'running' ? { label: 'rodando agora', tone: 'ok' as const }
    : s.status === 'starting' ? { label: 'iniciando', tone: 'warn' as const }
    : s.status === 'queued' ? { label: 'na fila para iniciar', tone: 'warn' as const }
    : { label: 'nada rodando', tone: 'dim' as const }
  const name = s.title ?? s.name ?? folderName(s.cwd)
  const { mark } = identityOf({ kind: s.kind, name, seed: s.slotId, emblem: emblemOfPanel(s.slotId) })
  return { icon: KIND_ICON[s.kind] ?? 'terminal-window', mark, name, lines, status }
}

/**
 * Closing a panel. What it communicates: "there is (or is not) a process behind this tab; the × can mean
 * hide the panel or end the process — which one?" With a live agent the risk is killing work by accident;
 * with nothing running the question is whether to keep the slot (resumable) or forget it.
 */
export function closePanelSituation(s: SlotState): DialogSpec {
  const kind = s.kind
  const shell = kind === 'shell'
  if (isLive(s)) {
    const keep = shell
      ? 'O shell continua rodando sem guia e usando memória. Dá para abrir de novo em Sessões.'
      : `${SUBJECT_CAP[kind]} continua rodando sem guia e usando memória. Dá para abrir de novo em Sessões.`
    const stop = shell
      ? 'O processo e o que roda nele terminam agora. Um shell não tem conversa: reabrir cria um shell novo na mesma pasta.'
      : 'Encerrar guarda a conversa; dá para reabrir em Sessões.'
    return {
      situation: 'close-panel-live',
      tone: 'warn',
      icon: 'warning',
      title: s.status === 'running'
        ? (shell ? 'Esta guia tem um shell aberto' : `Esta guia tem ${SUBJECT[kind]} rodando`)
        : `${SUBJECT_CAP[kind]} está iniciando nesta guia`,
      context: panelContext(s),
      choices: [
        { id: 'detach', icon: 'arrow-square-out', label: 'Só fechar a guia', consequence: keep, tone: 'safe' },
        { id: 'stop', icon: 'stop-circle', label: `Encerrar ${SUBJECT[kind]}`, consequence: stop, tone: 'destructive' },
      ],
      cancelLabel: 'Deixar aberto',
      remember: { choice: 'detach', label: 'Sempre só fechar a guia' },
      rememberAlso: { choice: 'stop', label: 'Sempre encerrar o agente' },
    }
  }
  const keep = shell
    ? 'A sessão fica em Encerradas, em Sessões; reabrir abre um shell novo na mesma pasta.'
    : 'A sessão fica em Encerradas, em Sessões; reabrir retoma a conversa.'
  const forget = shell
    ? 'A sessão some do Tether. Um shell não tem conversa: nada se perde.'
    : `A sessão some do Tether. A conversa continua no histórico d${SUBJECT[kind]} e pode ser retomada por lá.`
  return {
    situation: 'close-panel-idle',
    tone: 'info',
    icon: 'question',
    title: shell ? 'Nenhum shell aberto nesta guia' : `${SUBJECT_CAP[kind]} não está rodando nesta guia`,
    context: panelContext(s),
    choices: [
      { id: 'detach', icon: 'arrow-square-out', label: 'Fechar a guia', consequence: keep, tone: 'safe' },
      { id: 'forget', icon: 'trash', label: 'Esquecer a sessão', consequence: forget, tone: 'destructive' },
    ],
    cancelLabel: 'Deixar aberto',
    remember: { choice: 'detach', label: 'Sempre só fechar a guia' },
  }
}

/**
 * The line the quit and restart dialogs add when background processes run (tether proc): they live in their own host
 * and stay up through either act, so it informs and offers nothing to do.
 */
export function backgroundLine(n: number): string[] {
  return n > 0 ? [n === 1 ? '1 processo de fundo segue rodando' : `${n} processos de fundo seguem rodando`] : []
}

/**
 * "Sair e encerrar tudo…" from the menu. What it communicates: "this kills every agent and the daemon;
 * the thing you may actually want (keep them running) is just closing the window."
 */
export function quitAllSituation(slots: SlotState[], background = 0): DialogSpec {
  const live = slots.filter(isLive)
  const busy = live.filter(s => s.turn === 'busy').length
  const names = live.map(s => s.title ?? s.name ?? folderName(s.cwd))
  const shown = names.slice(0, 4)
  if (names.length > 4) shown.push(`e mais ${names.length - 4}`)
  const context: DialogContext = live.length === 0
    ? { icon: 'tray', name: 'Nenhum agente rodando', lines: ['Não há processo para encerrar; só o tetherd fecha.'], status: { label: 'tudo encerrado', tone: 'dim' } }
    : { icon: 'tray', name: live.length === 1 ? '1 agente rodando agora' : `${live.length} agentes rodando agora`, lines: shown, status: { label: 'rodando', tone: 'ok' } }
  return {
    situation: 'quit-all',
    tone: 'danger',
    icon: 'power',
    title: 'Sair e encerrar tudo?',
    context: { ...context, lines: [...context.lines, ...backgroundLine(background)] },
    choices: [
      { id: 'close-window', icon: 'app-window', label: 'Só fechar a janela', consequence: 'Os agentes continuam rodando no tetherd. Ao abrir o Tether de novo, tudo volta no lugar.', tone: 'safe' },
      ...(busy > 0 ? [{ id: 'pause-first', icon: 'pause', label: 'Pedir pausa gentil primeiro', consequence: pauseFirstConsequence(busy), tone: 'neutral' as const }] : []),
      { id: 'quit', icon: 'power', label: 'Encerrar tudo e sair', consequence: 'Todos os agentes e o tetherd são finalizados agora. As conversas ficam salvas e são retomadas quando o Tether abrir de novo.', tone: 'destructive' },
    ],
    cancelLabel: 'Cancelar',
  }
}

/**
 * "Reiniciar tudo" from the menu. What it communicates: "this is not a page reload: every agent in every panel
 * is ended now, the tetherd restarts, and only then each panel resumes its session."
 */
export function reloadAllSituation(slots: SlotState[], background = 0): DialogSpec {
  const live = slots.filter(isLive)
  const names = live.map(s => s.title ?? s.name ?? folderName(s.cwd))
  const shown = names.slice(0, 4)
  if (names.length > 4) shown.push(`e mais ${names.length - 4}`)
  const context: DialogContext = live.length === 0
    ? { icon: 'tray', name: 'Nenhum agente rodando nos painéis', lines: ['Só o tetherd reinicia; os painéis retomam as sessões em seguida.'], status: { label: 'tudo parado', tone: 'dim' } }
    : { icon: 'tray', name: live.length === 1 ? '1 agente rodando num painel' : `${live.length} agentes rodando nos painéis`, lines: shown, status: { label: 'rodando', tone: 'ok' } }
  return {
    situation: 'reload-all',
    tone: 'danger',
    icon: 'arrow-clockwise',
    title: 'Reiniciar tudo?',
    message: 'Isto reinicia o app e o tetherd: o tetherd é reiniciado e todos os agentes dos painéis são encerrados agora. Depois cada painel retoma a sessão de onde parou.',
    context: { ...context, lines: [...context.lines, ...backgroundLine(background)] },
    choices: [
      { id: 'reload', icon: 'arrow-clockwise', label: 'Encerrar os agentes e reiniciar tudo', consequence: 'Todos os agentes param, o tetherd sobe de novo e os painéis retomam as sessões. O que estava sendo feito agora é interrompido.', tone: 'destructive' },
    ],
    cancelLabel: 'Não reiniciar',
  }
}

/**
 * A launch while the previous instance is still releasing the single-instance lock (shown in its own small
 * window: there is no main window yet). What it communicates: "nothing is broken and nothing was lost;
 * wait a moment and try again, or leave it."
 */
export function stillClosingSituation(): DialogSpec {
  return {
    situation: 'still-closing',
    tone: 'info',
    icon: 'hourglass',
    title: 'O Tether ainda está fechando',
    message: 'A janela anterior ainda está liberando a instância única. Os agentes não foram afetados: eles continuam no tetherd.',
    choices: [
      { id: 'retry', icon: 'arrow-clockwise', label: 'Tentar de novo', consequence: 'Tenta abrir a janela agora. Costuma funcionar depois de alguns segundos.', tone: 'safe' },
      { id: 'close', icon: 'x', label: 'Fechar', consequence: 'Não abre nada. Abra o Tether de novo mais tarde.', tone: 'neutral' },
    ],
    escChoice: 'close',
  }
}

/**
 * Deleting a launch profile. What it communicates: "the panels that use it are not touched (they keep the
 * snapshot of its args); what goes is the choice for new panels." `users` = slots that reference it now.
 */
export function deleteProfileSituation(p: Profile, users: SlotState[]): DialogSpec {
  const lines = [KIND_LABEL_OF[p.agent]!]
  const args = p.agent === 'shell' && p.shell ? [...p.shell.args, ...p.args] : p.args
  if (args.length) lines.push(args.join(' '))
  const status = users.length === 0
    ? { label: 'nenhum painel usa', tone: 'dim' as const }
    : { label: users.length === 1 ? '1 painel usa' : `${users.length} painéis usam`, tone: 'warn' as const }
  const consequence = users.length === 0
    ? 'O perfil some da lista. Nenhum painel depende dele.'
    : `O perfil some da lista. ${users.length === 1 ? 'O painel que usa ele continua' : `Os ${users.length} painéis que usam ele continuam`} rodando com os últimos argumentos dele, inclusive ao retomar; só não dá mais para escolhê-lo em um painel novo.`
  return {
    situation: 'delete-profile',
    tone: 'danger',
    icon: 'trash',
    title: `Apagar o perfil "${p.name}"?`,
    context: { icon: KIND_ICON[p.agent] ?? 'terminal-window', name: p.name, lines, status },
    choices: [
      { id: 'keep', icon: 'arrow-square-out', label: 'Manter o perfil', consequence: 'Nada muda.', tone: 'neutral' },
      { id: 'delete', icon: 'trash', label: 'Apagar o perfil', consequence, tone: 'destructive' },
    ],
    escChoice: 'keep',
  }
}

/** Deleting a derived agent that has profiles: they go with it; its panes stay, unable to start until it exists again. */
export function deleteDerivedAgentSituation(a: Pick<DerivedAgent, 'id' | 'name' | 'command' | 'conductor'>, profiles: Profile[], users: SlotState[]): DialogSpec {
  const n = profiles.length
  const status = users.length === 0
    ? { label: n === 1 ? '1 perfil' : `${n} perfis`, tone: 'dim' as const }
    : { label: users.length === 1 ? '1 painel usa' : `${users.length} painéis usam`, tone: 'warn' as const }
  const panes = users.length === 0 ? '' : ` ${users.length === 1 ? 'O painel dele fica' : `Os ${users.length} painéis dele ficam`} na lista como "Agente indisponível".`
  return {
    situation: 'delete-derived-agent',
    tone: 'danger',
    icon: 'trash',
    title: `Apagar o agente "${a.name}"?`,
    context: { icon: KIND_ICON[a.id] ?? 'terminal-window', name: a.name, lines: [a.conductor ? `conduzido por ${a.conductor.agentName}` : a.command, profiles.map(p => p.name).join(', ')], status },
    choices: [
      { id: 'keep', icon: 'arrow-square-out', label: 'Manter o agente', consequence: 'Nada muda.', tone: 'neutral' },
      { id: 'delete', icon: 'trash', label: 'Apagar o agente e os perfis dele', consequence: `${n === 1 ? 'O perfil dele também é apagado.' : `Os ${n} perfis dele também são apagados.`}${panes}`, tone: 'destructive' },
    ],
    escChoice: 'keep',
  }
}

const KIND_LABEL_OF: Record<SlotKind, string> = agentTable('Shell', ui => ui.label, n => n)

/** The option id that means "no profile" in the switch-profile dialog (daemon: `profileId: null`). */
export const NO_PROFILE = '__none__'

/** The profile's command line as the list shows it (shell profiles show the executable's args too). */
function profileArgsOf(p: Profile): string[] {
  return p.agent === 'shell' && p.shell ? [...p.shell.args, ...p.args] : p.args
}

/**
 * Switching the profile of an existing panel. What it communicates: "the panel keeps its slot and its
 * conversation; what changes is how the agent is launched — now (a restart that resumes the same session)
 * or at the next start." The list holds the profiles of THIS agent plus "no profile"; the current one is
 * tagged and choosing it does nothing.
 */
export function switchProfileSituation(s: SlotState, profiles: Profile[]): DialogSpec {
  const kind = s.kind
  const shell = kind === 'shell'
  const currentId = s.profileId ?? NO_PROFILE
  const items = profiles.filter(p => p.agent === kind).map(p => {
    const args = profileArgsOf(p)
    return {
      id: p.id, icon: KIND_ICON[kind] ?? 'terminal-window', label: isRetiredProfile(p) ? RETIRED_PROFILE_LABEL : p.name,
      detail: args.length ? args.join(' ') : (shell && !p.shell ? 'shell padrão' : 'sem argumentos'),
      ...(isUnsafe(p.args) ? { mark: 'sem restrições' } : {}),
      ...(p.id === currentId ? { current: true } : {}),
    }
  })
  items.push({ id: NO_PROFILE, icon: 'minus-circle', label: 'Sem perfil', detail: shell ? 'o shell padrão, sem argumentos de perfil' : 'só os argumentos do próprio painel', ...(currentId === NO_PROFILE ? { current: true } : {}) })
  // The slot references a profile that no longer exists: it is not in the list, so nothing is "current" there.
  const live = s.status === 'running' || s.status === 'starting'
  const session = s.binding?.sessionId ? ` (sessão ${s.binding.sessionId.slice(0, 8)})` : ''
  const choices = live
    ? [
        {
          id: 'now', icon: 'arrow-clockwise', label: 'Trocar e reiniciar agora', tone: 'safe' as const,
          consequence: shell
            ? 'O shell fecha e um novo abre com o perfil {option} na mesma pasta. O que roda nele é finalizado.'
            : `${SUBJECT_CAP[kind]} reinicia agora com o perfil {option} e continua a mesma conversa${session}. Uma resposta em andamento é interrompida.`,
        },
        {
          id: 'next', icon: 'clock-counter-clockwise', label: 'Trocar na próxima abertura', tone: 'neutral' as const,
          consequence: shell
            ? 'Nada muda agora. O perfil {option} vale quando este painel abrir um shell de novo.'
            : `Nada muda agora. O perfil {option} vale quando ${SUBJECT[kind]} for iniciado de novo neste painel.`,
        },
      ]
    : [{ id: 'next', icon: 'check', label: 'Trocar o perfil', tone: 'safe' as const, consequence: `O perfil {option} vale no próximo início deste painel${shell ? '' : '; a conversa é a mesma'}.` }]
  return {
    situation: 'switch-profile',
    tone: 'info',
    icon: 'sliders-horizontal',
    title: 'Trocar o perfil deste painel',
    context: panelContext(s),
    options: { label: 'Perfil', items, selected: items.some(o => o.id === currentId) ? currentId : NO_PROFILE },
    choices,
    cancelLabel: 'Cancelar',
  }
}

/**
 * The daemon refused the restart (`unconfirmed`): the running agent never reported which session it has, so
 * a restart would have to guess. What it communicates: "nothing changed; the safe way is the next start."
 */
export function switchProfileUnconfirmedSituation(s: SlotState, profileName: string): DialogSpec {
  return {
    situation: 'switch-profile-unconfirmed',
    tone: 'warn',
    icon: 'warning',
    title: `Não dá para reiniciar ${SUBJECT[s.kind]} com a mesma conversa`,
    message: `${SUBJECT_CAP[s.kind]} deste painel não registrou qual sessão está rodando; reiniciar agora poderia perder a conversa. O perfil ainda não foi trocado.`,
    context: panelContext(s),
    choices: [
      { id: 'next', icon: 'clock-counter-clockwise', label: 'Trocar na próxima abertura', consequence: `Nada muda agora. O perfil ${profileName} vale quando ${SUBJECT[s.kind]} for iniciado de novo neste painel.`, tone: 'safe' },
      { id: 'keep', icon: 'x', label: 'Deixar como está', consequence: 'O painel continua com o perfil de antes.', tone: 'neutral' },
    ],
    escChoice: 'keep',
  }
}

/** The daemon refused the switch for another reason: say it, with the one way out (nothing to decide). */
export function switchProfileFailedSituation(s: SlotState, message: string): DialogSpec {
  return {
    situation: 'switch-profile-failed',
    tone: 'danger',
    icon: 'x-circle',
    title: 'O perfil não foi trocado',
    message,
    context: panelContext(s),
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'O painel continua como estava.', tone: 'neutral' }],
    escChoice: 'ok',
  }
}

/** "Reiniciar agente" was refused or failed: say why (nothing to decide). */
export function restartFailedSituation(s: SlotState, message: string): DialogSpec {
  return {
    situation: 'restart-failed',
    tone: 'danger',
    icon: 'x-circle',
    title: 'O agente não foi reiniciado',
    message,
    context: panelContext(s),
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'O painel continua como estava.', tone: 'neutral' }],
    escChoice: 'ok',
  }
}

/** "Marcar como não lido" was refused (an older tetherd answers bad-request) or failed: say why (nothing to decide). */
export function unseenFailedSituation(s: SlotState, message: string): DialogSpec {
  return {
    situation: 'unseen-failed',
    tone: 'warn',
    icon: 'warning',
    title: 'A guia não foi marcada',
    message,
    context: panelContext(s),
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'A guia continua como estava.', tone: 'neutral' }],
    escChoice: 'ok',
  }
}

/** A "Mover…" that could not be done: everything is back where it was (no pane is ever lost). */
export function moveFailedSituation(message: string): DialogSpec {
  return {
    situation: 'move-failed',
    tone: 'danger',
    icon: 'x-circle',
    title: 'Não foi possível mover',
    message: `${message} Tudo continua onde estava.`,
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'Os painéis seguem rodando, no mesmo lugar.', tone: 'neutral' }],
    escChoice: 'ok',
  }
}

/**
 * The person closes or moves tabs that would lose something (pane-leave.ts asks). What it communicates: "this, in these
 * tabs, would be lost; save it, discard it, or cancel and keep everything as it is". Saving is offered only when everything
 * listed can be saved (`q.save`); otherwise cancelling is the way to save it first. Never what was typed: only the labels
 * the tab gives. Cancel is Esc and the default; the keys typed in transit are dropped.
 */
export function leaveSituation(q: LeaveQuestion): DialogSpec {
  const close = q.kind === 'close'
  const one = q.guides.length === 1 ? q.guides[0] : undefined
  const lines = one ? one.labels.map(l => `• ${l}`) : q.guides.map(g => `${g.title.trim() || 'guia sem título'}: ${g.labels.join(', ')}`)
  return {
    situation: close ? 'leave-close' : 'leave-move',
    tone: 'warn',
    icon: 'warning',
    title: q.title,
    message: q.message,
    context: { icon: 'note-pencil', name: one ? (one.title.trim() || 'guia sem título') : `${q.guides.length} guias`, lines },
    choices: [
      ...(q.save !== undefined
        ? [{
            id: 'save', icon: 'floppy-disk', label: q.save, tone: 'safe' as const,
            consequence: close ? 'Salva o que está acima e fecha. Se não der para salvar, a guia fica aberta.' : 'Salva o que está acima e move. Se não der para salvar, a guia fica onde está.',
          }]
        : []),
      {
        id: 'leave', icon: close ? 'trash' : 'arrow-square-out', label: q.confirm, tone: 'destructive',
        consequence: q.save !== undefined
          ? (close ? 'O que está acima se perde.' : 'O que está acima se perde no caminho.')
          : (close ? 'O que está acima se perde. Para salvar antes, cancele.' : 'O que está acima se perde no caminho. Para salvar antes, cancele.'),
      },
    ],
    cancelLabel: q.cancel,
    guardTyping: true,
  }
}

/** Something about closing or moving tabs the person should know (pane-leave.ts `notify`); with `retry`, a way to try again. */
export function leaveNoticeSituation(notice: LeaveNotice): DialogSpec {
  return {
    situation: 'leave-notice',
    tone: 'warn',
    icon: 'warning',
    title: 'Guia não fechou ou não mudou de lugar',
    message: notice.message,
    choices: notice.retry
      ? [
          { id: 'retry', icon: 'arrow-clockwise', label: 'Tentar de novo', consequence: 'Abre a guia outra vez e devolve o que estava escrito.', tone: 'safe' },
          { id: 'ok', icon: 'check', label: 'Depois', consequence: 'Fica guardado até fechar o app.', tone: 'neutral' },
        ]
      : [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'Nada mais muda.', tone: 'neutral' }],
    escChoice: 'ok',
  }
}

/**
 * "Reiniciar o app" could not start the next instance, so this one stays. What it communicates: "nothing
 * closed, nothing was lost; here is why, and the app is still the one you were using."
 */
export function relaunchFailedSituation(message: string): DialogSpec {
  return {
    situation: 'relaunch-failed',
    tone: 'danger',
    icon: 'x-circle',
    title: 'Não foi possível reiniciar o app',
    message: `${message} O app continua aberto como estava; os agentes não foram afetados.`,
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'Nada muda: esta janela e os painéis continuam como estão.', tone: 'neutral' }],
    escChoice: 'ok',
  }
}

export const STANDALONE_SITUATIONS: Record<string, () => DialogSpec> = { 'still-closing': stillClosingSituation }

/**
 * Closing a desk that still has panes. What it communicates: "these panes (and what runs in them) are on this
 * desk; the safe way is to take them to another desk; the other way stops what runs and closes the panes."
 * The slots are never forgotten: a closed pane stays under "Slots fechados".
 */
export function closeDeskSituation(deskName: string, slots: SlotState[], neighbourName: string): DialogSpec {
  const live = slots.filter(isLive)
  const names = slots.map(s => s.title ?? s.name ?? folderName(s.cwd))
  const shown = names.slice(0, 4)
  if (names.length > 4) shown.push(`e mais ${names.length - 4}`)
  const panes = slots.length === 1 ? '1 painel' : `${slots.length} painéis`
  const context: DialogContext = {
    icon: 'cards',
    name: `${deskName}: ${panes}`,
    lines: shown,
    status: live.length > 0
      ? { label: live.length === 1 ? '1 processo rodando' : `${live.length} processos rodando`, tone: 'ok' }
      : { label: 'nada rodando', tone: 'dim' },
  }
  const stop = live.length > 0
    ? { id: 'stop', icon: 'stop-circle', label: 'Encerrar e fechar a mesa', consequence: 'Os processos dos painéis são finalizados agora e a mesa fecha. As conversas ficam salvas: os slots ficam em Slots fechados e retomam ao reabrir.', tone: 'destructive' as const }
    : { id: 'stop', icon: 'x', label: 'Fechar os painéis e a mesa', consequence: 'Nada está rodando. Os painéis saem da tela e ficam em Slots fechados.', tone: 'neutral' as const }
  return {
    situation: 'close-desk',
    tone: live.length > 0 ? 'warn' : 'info',
    icon: live.length > 0 ? 'warning' : 'cards',
    title: live.length > 0 ? `A mesa "${deskName}" tem agentes rodando` : `Fechar a mesa "${deskName}"?`,
    context,
    choices: [
      { id: 'move', icon: 'arrow-square-out', label: `Mover os painéis para "${neighbourName}"`, consequence: 'Os painéis vão para a outra mesa, com tudo rodando como está, e esta mesa fecha.', tone: 'safe' },
      stop,
    ],
    cancelLabel: 'Cancelar',
  }
}

/**
 * Hibernating panes (one, or a whole desk) whose agents are mid-turn: stopping them now cuts the turn. Asked only then; an idle desk sleeps at once.
 * The conversations stay saved and resume when the desk wakes.
 */
export function hibernateSituation(where: string, busy: SlotState[]): DialogSpec {
  const names = busy.map(s => s.title ?? s.name ?? folderName(s.cwd))
  const shown = names.slice(0, 4)
  if (names.length > 4) shown.push(`e mais ${names.length - 4}`)
  return {
    situation: 'hibernate',
    tone: 'warn',
    icon: 'warning',
    title: busy.length === 1 ? `Um agente ${where} está trabalhando` : `${busy.length} agentes ${where} estão trabalhando`,
    context: { icon: 'moon', name: where.replace(/^d[aeo] /, ''), lines: shown, status: { label: 'em andamento', tone: 'ok' } },
    choices: [
      { id: 'hibernate', icon: 'moon', label: 'Hibernar mesmo assim', consequence: 'Os processos param agora, no meio do turno. As conversas ficam salvas e retomam ao despertar.', tone: 'destructive' },
    ],
    cancelLabel: 'Cancelar',
  }
}

/** Suspending a pane whose agent is mid-turn: the process stops now and the pane comes back when it is used. */
export function suspendSituation(where: string, busy: SlotState[]): DialogSpec {
  const names = busy.map(s => s.title ?? s.name ?? folderName(s.cwd))
  return {
    situation: 'suspend',
    tone: 'warn',
    icon: 'warning',
    title: `Um agente ${where} está trabalhando`,
    context: { icon: 'leaf', name: where.replace(/^d[aeo] /, ''), lines: names.slice(0, 4), status: { label: 'em andamento', tone: 'ok' } },
    choices: [
      { id: 'suspend', icon: 'leaf', label: 'Suspender mesmo assim', consequence: 'O processo para agora, no meio do turno. A conversa fica salva e a guia retoma sozinha quando você usá-la.', tone: 'destructive' },
    ],
    cancelLabel: 'Cancelar',
  }
}

/** A tether:// link named a pane that is closed but still known (its slot is in "Slots fechados"). */
export function closedTabSituation(name: string): DialogSpec {
  return {
    situation: 'tether-link-closed',
    tone: 'info',
    icon: 'link',
    title: `A guia “${name}” está fechada`,
    message: 'O link aponta para uma guia que não está aberta em nenhum lugar do Tether.',
    choices: [{ id: 'reopen', icon: 'arrow-counter-clockwise', label: 'Reabrir a guia', consequence: 'Ela volta para a mesa atual e retoma a sessão de onde parou.', tone: 'safe' }],
    cancelLabel: 'Agora não',
  }
}

/** A tether:// link named a pane the app no longer knows. */
export function missingTabSituation(): DialogSpec {
  return {
    situation: 'tether-link-missing',
    tone: 'warn',
    icon: 'link-break',
    title: 'Essa guia não existe mais',
    message: 'O link aponta para uma guia que foi esquecida ou que nunca existiu neste Tether. Nada foi aberto.',
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'Fecha este aviso.', tone: 'neutral' }],
  }
}

/** A link names a target an extension serves (an issue) and that extension is off: the cause, and where to turn it on. */
export function linkKindOffSituation(what: string, extension: string): DialogSpec {
  return {
    situation: 'tether-link-extension-off',
    tone: 'warn',
    icon: 'link-break',
    title: `Esse link precisa da extensão ${extension}`,
    message: `O link aponta para ${what}, que a extensão ${extension} abre, e ela está desligada. Nada foi aberto. Ligue-a em Extensões e siga o link de novo.`,
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'Fecha este aviso.', tone: 'neutral' }],
    escChoice: 'ok',
  }
}

/** "Associar links tether:// a este tether…": what opens the links today, and the offer to make it this tether. */
export function associateLinksSituation(s: LinkAssociation): DialogSpec {
  const now = s.isMine
    ? 'Os links tether:// já abrem este Tether.'
    : s.current ? 'Hoje os links tether:// abrem outro programa.' : 'Hoje nenhum programa abre os links tether://: clicar num deles fora do Tether não faz nada.'
  return {
    situation: 'associate-links',
    tone: 'info',
    icon: 'link',
    title: s.isMine ? 'Links tether:// já são deste Tether' : 'Associar links tether:// a este Tether?',
    message: now,
    context: {
      icon: 'link',
      name: 'Abre os links hoje',
      lines: [s.current ?? 'nenhum programa', ...(s.isMine ? [] : [`Este Tether: ${s.mine}`])],
      status: s.isMine ? { label: 'este Tether', tone: 'ok' } : { label: s.current ? 'outro programa' : 'nenhum', tone: 'dim' },
    },
    choices: [{
      id: 'associate',
      icon: 'link',
      label: s.isMine ? 'Associar de novo' : 'Associar a este Tether',
      consequence: s.current && !s.isMine
        ? 'A associação atual é removida e os links passam a abrir este Tether, de qualquer lugar do Windows.'
        : 'Os links passam a abrir este Tether, de qualquer lugar do Windows.',
      tone: 'safe',
    }],
    cancelLabel: s.isMine ? 'Fechar' : 'Agora não',
  }
}

export function linksAssociatedSituation(s: LinkAssociation): DialogSpec {
  return {
    situation: 'links-associated',
    tone: 'info',
    icon: 'link',
    title: 'Links tether:// associados a este Tether',
    message: `Clicar num link tether:// em qualquer lugar abre este Tether: ${s.mine}`,
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'Fecha este aviso.', tone: 'neutral' }],
  }
}

export function associateLinksFailedSituation(s: LinkAssociation): DialogSpec {
  return {
    situation: 'associate-links-failed',
    tone: 'warn',
    icon: 'link-break',
    title: 'Não consegui associar os links tether://',
    message: s.current ? `O Windows continua abrindo os links com: ${s.current}` : 'O Windows não guardou a associação: nenhum programa abre os links agora.',
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'Fecha este aviso. Tente de novo pelo menu Ferramentas.', tone: 'neutral' }],
  }
}
