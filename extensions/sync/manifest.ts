// The sync extension: the visible side of `tether sync` (the engine is src/core/sync, the CLI src/cli/sync.ts, the app's cycle
// app/main/sync-runner.ts). A status icon on the top bar while the profile is linked to a repo (hidden otherwise: a function
// that is off takes no room), two palette commands each shown only when it serves, a tray notice for what needs the person
// (authentication, git missing) and a `tether doctor` line. Ids never change.
import type { ExtensionManifest } from '../types.ts'
import { CONNECT_INPUT, PASSPHRASE_INPUT } from './agent-acts.ts'
import { TRAVELS_LAYOUT, TRAVELS_TITLE } from './layouts.ts'

export const EXT_ID = 'sync'

/** The status icon's id (`contributes.status`), never renamed. */
export const STATUS_ID = 'sync.status'

/** The commands' ids. Ids never change: keybindings.json names them. */
export const CMD = {
  connect: 'sync.connect',
  now: 'sync.now',
  passphrase: 'sync.passphrase',
  travels: 'sync.travels',
} as const

/** The setting that makes what the person creates travel (`extensions.sync.travel`, read by travels.ts): saved in settings.json, never renamed. */
export const TRAVEL_KEY = 'travel'
export const TRAVEL_TITLE = 'O que eu crio viaja entre as minhas máquinas'

/**
 * Her "levar" of each kind (`extensions.sync.<key>`), saved in settings.json, never renamed. The screen that asks her writes it, so a
 * kind is declared below only once it can travel; `channels` is only named here.
 */
export const TRAVEL_KIND_KEYS = { notes: 'travelNotes', boards: 'travelBoards', channels: 'travelChannels' } as const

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
        description: 'Hoje viajam as issues e os workflows: vão para o repositório da sincronização e aparecem nas suas outras máquinas. Os outros tipos (notas, quadros) o tether só leva depois de perguntar: ele pergunta a você antes da primeira ida de cada um. A lista das extensões que você instalou de fora também vai, e o código delas fica em cada máquina. Quem comanda cada mesa vai para ser mostrado lá, nunca obedecido. O registro de hoje das issues fica inteiro nesta máquina, sem mudança. Vale a partir do próximo início do tether: antes de levar qualquer coisa, ele procura segredos nos textos e pergunta a você sobre cada um. Vale também para as suas outras máquinas: cada uma leva o que é dela no próximo início. Depois de levadas, desligar não traz as issues de volta: o registro novo continua em uso, porque o que foi feito desde então só está nele. Dos outros tipos, desligar para de levar e de trazer: tudo o que está aqui fica, e o que já foi enviado continua no repositório. Desligar em uma máquina desliga em todas, na próxima sincronização de cada uma, e tudo fica em cada máquina como está.',
        houseEffect: 'From the next start of the tether, every issue and shared workflow of the house is carried to the repository of the sync, on her other machines too (each carries its own at its next start), and every agent reads and writes them there; turning it off afterwards does not bring them back. On or off, it holds for all her machines from the next sync of each. Other kinds of things ask her before their first trip. The list of the extensions installed from outside goes too, never their code; who commands each desk goes to be shown there, never obeyed.',
      },
      [TRAVEL_KIND_KEYS.notes]: {
        type: 'boolean', default: false, order: 2,
        title: 'Levar as minhas notas',
        description: `Só vale com "${TRAVEL_TITLE}" ligado. As notas da pasta "Minhas notas" vão para o repositório da sincronização e aparecem nas suas outras máquinas; as notas dentro dos projetos não vão. Os arquivos continuam na mesma pasta. Ligar ou desligar vale para todas as suas máquinas. Desligar para de levar e de trazer: tudo o que está aqui fica, e o que já foi enviado continua no repositório.`,
        houseEffect: 'With the travel setting on, every file of the person\'s own notes folder is sent to the repository of the sync and written on her other machines, and what changes there is written here. The repository keeps every version of what was sent.',
      },
      [TRAVEL_KIND_KEYS.boards]: {
        type: 'boolean', default: false, order: 3,
        title: 'Levar os meus quadros',
        description: `Só vale com "${TRAVEL_TITLE}" ligado. Os quadros vão para o repositório da sincronização e aparecem nas suas outras máquinas. Ligar ou desligar vale para todas as suas máquinas. Desligar para de levar e de trazer: tudo o que está aqui fica, e o que já foi enviado continua no repositório.`,
        houseEffect: 'With the travel setting on, the person\'s boards are sent to the repository of the sync and written on her other machines, and what changes there is written here. The repository keeps every version of what was sent.',
      },
    },
    commands: [
      // Availability is the link's state (connected or not), known only at run time: the renderer registers each command with
      // its `when` in code (TetherUi.commands.register), so the palette shows `connect` only without a link and `now` only with one.
      { command: CMD.connect, title: 'Conectar a um repositório…', input: CONNECT_INPUT, description: 'Use it to link this house to the git repository the person\'s computers share. Nothing of the address is repeated in the answer; command.sync.passphrase comes next.', category: CATEGORY, icon: 'link', scope: 'house', secret: true, houseEffect: 'It links the profiles, desks, preferences and shortcuts of this house to a git repository, shared with the person\'s other computers.' },
      { command: CMD.now, title: 'Sincronizar agora', category: CATEGORY, icon: 'arrows-clockwise', scope: 'house', houseEffect: 'It sends the profiles, desks, preferences and shortcuts of this house to the git repository and takes in what the person\'s other computers sent.' },
      // Create (first machine), type (a new machine), change, or make a new one when forgotten: by the repo's state.
      { command: CMD.passphrase, title: 'Senha da sincronização…', input: PASSPHRASE_INPUT, description: 'Use it to create, give, change or remake the password of the sync, once this house is linked to a repository. Nothing of what is given is repeated in the answer.', category: CATEGORY, icon: 'lock-key', scope: 'house', secret: true, houseEffect: 'It is the password that protects what the person\'s computers share: changing it affects all of them.' },
      { command: CMD.travels, title: `${TRAVELS_TITLE}…`, description: 'Use it to show the person, per kind of thing, what went to her other computers, what is going and what waits for her answer. It only opens the screen.', category: CATEGORY, icon: 'arrows-left-right', scope: 'house' },
    ],
    paneTypes: [TRAVELS_LAYOUT],
    status: [{ id: STATUS_ID, icon: 'arrows-clockwise', order: 55 }],
  },
}
