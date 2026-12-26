// The browser extension (Tether Browser, slice E1): the skeleton. It declares what the core needs before activation: the
// system desk "Browser" (where the agents' tabs will live, design §5.1), the pad "Browser" on the left bar (the list and the
// controls, §5.3), the `web` pane type (the frame a tab sits in; empty for now) and the three settings of design §10.
// The vendored server (vendor/tether-browser/) and the gatekeeper, the network and the real tab come in later slices.
// Ids (desk, pad, pane type, settings) are saved in layout.json and settings.json and never change.
import type { ExtensionManifest } from '../types.ts'
import { NEW_TAB_INPUT, OPEN_FILE_INPUT, PAGE_STATE_INPUT } from './agent-acts.ts'

export const DESK_ID = 'browser.desk'
/** What the person reads on the desk's pill; `ui.panes.describe(..).place` of a tab in it is this text, so the renderer compares with it. */
export const DESK_TITLE = 'Navegador'
export const PAD_ID = 'browser.tabs'
export const WEB_PANE_PREFIX = 'web:'
export const WEB_COMPONENT = 'browser-web'
export const WEB_TAB = 'browser-web-tab'
/** The person opens a tab of her own (the palette; the pad's "+" and Ctrl+T in the Browser desk do the same). */
export const NEW_TAB_COMMAND_ID = 'browser.new-tab'
/** For agents: how the page of a tab is. */
export const PAGE_STATE_COMMAND_ID = 'browser.page-state'
/** For a being: a local file as a page, in a tab of its own (being-files.ts). */
export const OPEN_FILE_COMMAND_ID = 'browser.open-file'
/** Her newest closed tab back (Ctrl+Shift+T reaches it too, through the panes' "Reabrir o último painel fechado"). */
export const REOPEN_LAST_COMMAND_ID = 'browser.reopen-last'
export const REOPEN_LAST_LABEL = 'Reabrir a última sua'

export const manifest: ExtensionManifest = {
  id: 'browser',
  version: '0.1.0',
  displayName: DESK_TITLE,
  description: 'O navegador do Tether: as guias que os agentes abrem, numa mesa própria, com a pessoa sempre podendo assistir e assumir.',
  hosts: ['renderer', 'main', 'daemon'],
  contributes: {
    commands: [
      // Not `secret`: that would keep the answer and the reason from the caller. The address stays out of tetherd's log because
      // only a function with a `houseEffect` has its input logged: this one declares none.
      {
        command: NEW_TAB_COMMAND_ID, title: 'Navegador: nova guia', category: 'Navegador', icon: 'plus', scope: 'house',
        description: 'Use it to show the person a web page in a tab of her own, with the accounts she is logged in to there. It answers once the tab is there, before the page has loaded; the tab is hers, and an agent does not drive it. On a slow machine it may take several seconds; if it answers `waiting`, the tab may still open: do not repeat it at once, a repeat opens a second one.',
        input: NEW_TAB_INPUT, targets: { desk: 'desk' },
      },
      // Of an agent alone: no context has `agent.input`, so the palette does not list them, and a run with an input does not ask it.
      {
        command: PAGE_STATE_COMMAND_ID, title: 'Navegador: ver o estado de uma página', category: 'Navegador', icon: 'globe-simple', when: 'agent.input', scope: 'desk',
        description: 'Use it to know whether the page of a browser tab has loaded. It answers { title, url, state }, where state is loading, loaded or failed, and for a failed one error: { text, code? }: why it did not open, and the browser\'s own code when it gave one. It does not wait for the page: while it says loading, call it again a second or two later. The url never carries a user name or a password.',
        input: PAGE_STATE_INPUT, targets: { pane: 'pane' },
      },
      {
        command: OPEN_FILE_COMMAND_ID, title: 'Navegador: abrir um arquivo como página', category: 'Navegador', icon: 'file', when: 'agent.input', scope: 'desk',
        description: 'Use it to show a file of this computer as a page: html, svg, an image, a PDF, sound, video or text. It opens in a tab of yours, behind on the desk named, and answers { tab, pane }; browser.page-state then says how the page is. The page has no internet, none of the person\'s logins, opens no other tab and reads only the files of its own folder. With total reach any file this Windows account opens will do (one in a folder no page may read, such as the person\'s own, opens without its neighbours); otherwise only files inside the folders of your own panes. On a slow machine it may take several seconds; if it answers `waiting`, the tab may still open: do not repeat it at once, a repeat opens a second one.',
        input: OPEN_FILE_INPUT, targets: { desk: 'desk' },
      },
      { command: REOPEN_LAST_COMMAND_ID, title: 'Navegador: reabrir a última guia sua', category: 'Navegador', icon: 'arrow-counter-clockwise', scope: 'house' },
    ],
    paneTypes: [{
      id: 'web', idPrefix: WEB_PANE_PREFIX, component: WEB_COMPONENT, tabComponent: WEB_TAB, remote: 'pc-only',
      optionsOf: p => ({ id: p.id, component: WEB_COMPONENT, tabComponent: WEB_TAB, title: p.title ?? 'Guia', params: p.params ?? {} }),
    }],
    settings: {
      serveToAgents: {
        type: 'string', default: 'perProfile', enum: ['perProfile', 'all', 'off'], fromBoolean: { true: 'all', false: 'perProfile' },
        enumLabels: ['Só nos perfis marcados', 'Todos os agentes', 'Ninguém'],
        title: 'Navegador para os agentes dos painéis',
        description: 'Os agentes do Tether recebem as ferramentas do navegador e podem usar todas as contas logadas nas guias. Em "Só nos perfis marcados", vale para os agentes lançados com um perfil que tenha a opção "Navegador para os agentes" ligada; agentes sem perfil não recebem.',
        order: 3,
        houseEffect: 'It decides which agents of the house get the browser, with every account the person is logged in to in its tabs.',
      },
      evaluate: { type: 'boolean', default: false, title: 'Permitir que o agente execute JavaScript na página', description: 'Desligado, o agente lê e age na página, mas não roda código nela.', order: 1, houseEffect: 'On, every agent with the browser can run code in its pages, with the accounts the person is logged in to there.' },
      localNetwork: { type: 'string', default: 'ask', enum: ['ask', 'allow', 'deny'], enumLabels: ['Perguntar na primeira vez', 'Sempre permitir neste perfil', 'Nunca permitir'], title: 'Abrir localhost e a rede local', description: 'Se o agente pode abrir localhost e endereços da rede local nas guias.', order: 2, houseEffect: 'It decides for every agent with the browser whether it reaches localhost and the local network, and whether the person is asked first.' },
      // The debug mode (debug-file.ts): written live to <home>/browser/debug.json, read by the vendored server at every call.
      // The timeouts' defaults are the server's own (ACTION_TIMEOUT_MS, SNAPSHOT_TIMEOUT_MS), shown for reference: a key
      // left unset is left out of the file, so the server keeps its own value.
      debug: {
        type: 'boolean', default: false, section: 'Depuração', order: 100,
        title: 'Modo de depuração',
        description: 'Para investigar quando o navegador do Tether falha com um agente. Ligado, o registro guarda mais detalhes de cada ação e valem os prazos abaixo; cada guia mostra a marca "Depuração". Os pedidos de permissão continuam iguais. Vale na hora, sem reabrir o agente. Deixe desligado no uso normal.',
      },
      debugActionTimeoutSec: {
        type: 'number', default: 15, min: 0, max: 86400, section: 'Depuração', order: 101,
        title: 'Prazo de cada ação, em segundos',
        description: 'Quanto o agente espera por um clique, uma digitação ou uma espera na página antes de desistir. Só vale com o modo de depuração ligado. 0 = sem prazo. "Redefinir" volta ao prazo normal.',
      },
      debugSnapshotTimeoutSec: {
        type: 'number', default: 60, min: 0, max: 86400, section: 'Depuração', order: 102,
        title: 'Prazo para ler a página, em segundos',
        description: 'Quanto o agente espera para ler o conteúdo da página antes de desistir. Só vale com o modo de depuração ligado. 0 = sem prazo. "Redefinir" volta ao prazo normal.',
      },
    },
    systemDesks: [{ id: DESK_ID, title: DESK_TITLE, toggleTitle: 'Abrir ou fechar o Navegador', icon: 'app-window' }],
    // Below the explorer (order 10) on the left bar.
    pads: [{ id: PAD_ID, title: 'Browser', icon: 'globe-simple', defaultSide: 'left', scope: 'global', order: 20 }],
  },
}
