// The sync extension: the visible side of `tether sync` (the engine is src/core/sync, the CLI src/cli/sync.ts, the app's cycle
// app/main/sync-runner.ts). A status icon on the top bar while the profile is linked to a repo (hidden otherwise: a function
// that is off takes no room), two palette commands each shown only when it serves, a tray notice for what needs the person
// (authentication, git missing) and a `tether doctor` line. Ids never change.
import type { ExtensionManifest } from '../types.ts'
import { CONNECT_INPUT, PASSPHRASE_INPUT } from './agent-acts.ts'

export const EXT_ID = 'sync'

/** The status icon's id (`contributes.status`), never renamed. */
export const STATUS_ID = 'sync.status'

/** The commands' ids. Ids never change: keybindings.json names them. */
export const CMD = {
  connect: 'sync.connect',
  now: 'sync.now',
  passphrase: 'sync.passphrase',
} as const

/** The setting that makes what the person creates travel (`extensions.sync.travel`, read by travels.ts): saved in settings.json, never renamed. */
export const TRAVEL_KEY = 'travel'
export const TRAVEL_TITLE = 'O que eu crio viaja entre as minhas máquinas'

export const CATEGORY = 'Sincronização'

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Sincronização',
  description: 'Mantém perfis, mesas, preferências e atalhos iguais entre as suas máquinas por um repositório git.',
  hosts: ['renderer', 'main', 'daemon'],
  contributes: {
    settings: {
      [TRAVEL_KEY]: {
        type: 'boolean', default: false, order: 1,
        title: TRAVEL_TITLE,
        description: 'Hoje viajam as issues e os workflows: vão para o repositório da sincronização e aparecem nas suas outras máquinas. Os outros tipos ainda não viajam; quando um deles passar a viajar, o tether pergunta a você antes da primeira ida dele. O registro de hoje fica inteiro nesta máquina, sem mudança. Vale a partir do próximo início do tether: antes de levar qualquer coisa, ele procura segredos nos textos e pergunta a você sobre cada um. Vale também para as suas outras máquinas: cada uma leva o que é dela no próximo início. Depois de levadas, desligar não traz as issues de volta: o registro novo continua em uso, porque o que foi feito desde então só está nele.',
        houseEffect: 'From the next start of the tether, every issue and shared workflow of the house is carried to the repository of the sync, on her other machines too (each carries its own at its next start), and every agent reads and writes them there; turning it off afterwards does not bring them back. Other kinds of things ask her before their first trip.',
      },
    },
    commands: [
      // Availability is the link's state (connected or not), known only at run time: the renderer registers each command with
      // its `when` in code (TetherUi.commands.register), so the palette shows `connect` only without a link and `now` only with one.
      { command: CMD.connect, title: 'Conectar a um repositório…', input: CONNECT_INPUT, description: 'Use it to link this house to the git repository the person\'s computers share. Nothing of the address is repeated in the answer; command.sync.passphrase comes next.', category: CATEGORY, icon: 'link', scope: 'house', secret: true, houseEffect: 'It links the profiles, desks, preferences and shortcuts of this house to a git repository, shared with the person\'s other computers.' },
      { command: CMD.now, title: 'Sincronizar agora', category: CATEGORY, icon: 'arrows-clockwise', scope: 'house', houseEffect: 'It sends the profiles, desks, preferences and shortcuts of this house to the git repository and takes in what the person\'s other computers sent.' },
      // Create (first machine), type (a new machine), change, or make a new one when forgotten: by the repo's state.
      { command: CMD.passphrase, title: 'Senha da sincronização…', input: PASSPHRASE_INPUT, description: 'Use it to create, give, change or remake the password of the sync, once this house is linked to a repository. Nothing of what is given is repeated in the answer.', category: CATEGORY, icon: 'lock-key', scope: 'house', secret: true, houseEffect: 'It is the password that protects what the person\'s computers share: changing it affects all of them.' },
    ],
    status: [{ id: STATUS_ID, icon: 'arrows-clockwise', order: 55 }],
  },
}
