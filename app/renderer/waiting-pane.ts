// What a pane says while its slot does not exist on this machine yet: the sync brought the pane, and the slot waits for a
// folder or for the sync passphrase (src/core/sync/engine.ts WaitingFor). The desk is the same on her machines, so closing the
// pane here takes it from the other one too: no text calls that harmless. Pure (unit-tested in test/unit/app.waiting-pane.test.ts).
import type { WaitingSlot } from '../shared/api.ts'
import type { DialogSpec } from '../shared/dialog.ts'
import type { OverlaySpec } from './panel.ts'

export const WAITING_CLOSE = 'close-everywhere'

/** The folder it had on the other machine, as it travels: the place's name and the path inside it. */
export function waitingFolder(w: WaitingSlot): string | undefined {
  return w.place === undefined ? undefined : [w.place, ...(w.rel ? w.rel.split('/') : [])].join('/')
}

const CLOSE = { id: 'close', icon: 'x', label: 'Fechar a guia nas duas máquinas', consequence: 'Ela sai desta mesa e, na próxima sincronização, também da outra máquina.', tone: 'neutral' } as const

export interface WaitingState {
  /** The folder was chosen and the slot is being created. */
  busy?: boolean
  /** Why the last folder chosen was refused. */
  error?: string | undefined
}

export function waitingOverlay(w: WaitingSlot, state: WaitingState = {}): OverlaySpec {
  const folder = waitingFolder(w)
  if (state.busy) return { icon: 'folder-open', title: 'Abrindo a guia na pasta escolhida…', tone: 'info', text: 'Ela aparece aqui em instantes.', choices: [] }
  if (w.locked) {
    return {
      icon: 'lock-key', title: 'Esta guia espera a senha da sincronização', tone: 'warn',
      text: 'As opções dela vieram cifradas da outra máquina. Digite a senha uma vez nesta máquina e a guia nasce aqui.',
      choices: [{ id: 'sync-passphrase', icon: 'lock-key', label: 'Digitar a senha', consequence: 'Abre a senha da sincronização. A guia continua aqui enquanto isso.', tone: 'safe' }, CLOSE],
    }
  }
  if (folder === undefined) {
    return {
      icon: 'hourglass', title: 'Esta guia ainda não nasceu nesta máquina', tone: 'warn',
      text: 'Ela veio da outra máquina e espera a próxima sincronização para dizer o que falta.',
      choices: [CLOSE],
    }
  }
  return {
    icon: 'folder-open', title: 'A pasta desta guia ficou na outra máquina', tone: 'warn',
    text: state.error ? `Não deu para usar essa pasta: ${state.error}.` : `Lá ela abre em "${folder}". Diga qual é essa pasta nesta máquina.`,
    choices: [{ id: 'give-folder', icon: 'folder-open', label: 'Escolher a pasta', consequence: 'A guia nasce na pasta escolhida, neste mesmo lugar. Na outra máquina nada muda.', tone: 'safe' }, CLOSE],
  }
}

/** The tab's tooltip line. */
export function waitingTip(w: WaitingSlot): string {
  const folder = waitingFolder(w)
  return w.locked ? 'Espera a senha da sincronização' : folder === undefined ? 'Espera a próxima sincronização' : `Espera uma pasta nesta máquina (${folder})`
}

/** Closing it, by the card, the × or the menu: always asked, and never remembered. */
export function closeWaitingSituation(w: WaitingSlot, title: string): DialogSpec {
  return {
    situation: 'close-waiting-pane',
    tone: 'warn',
    icon: 'warning',
    title: 'Fechar esta guia também na outra máquina?',
    message: 'A mesa é a mesma nas suas máquinas: a guia que você fecha aqui sai também da outra na próxima sincronização.',
    context: { icon: w.locked ? 'lock-key' : 'folder-open', name: title.trim() || 'guia sem título', lines: [waitingTip(w)] },
    choices: [{ id: WAITING_CLOSE, icon: 'x', label: 'Fechar nas duas máquinas', consequence: 'Se há um agente nela na outra máquina, ele fica sem guia lá.', tone: 'destructive' }],
    cancelLabel: 'Deixar aberta',
  }
}
