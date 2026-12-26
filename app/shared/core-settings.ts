// The core's own settings as configuration-registry properties (app/shared/vscode-configuration-registry.ts): the node with
// prefix '' whose keys are top-level paths of settings.json (`theme`, `ui.deskLine`…), next to the extensions' nodes.
// Origin: https://github.com/microsoft/vscode, commit 7faf984945fefaceb533ca1d851697a2e72e4e68
//   src/vs/workbench/browser/workbench.contribution.ts (the workbench registers its own settings as a configuration node
//     with titles, descriptions, enum descriptions and order, like any contribution)
// Adapted: only what the settings page edits as a value. `terminal` (its own dialog), `confirmations` (remembered answers) and `ui.menus` (the menu marks)
// stay out: they are objects the core writes whole. Defaults and enums come from ui-settings.ts / theme.ts, so the readers
// there (normalizeUi, normalizeTheme) and the registry cannot drift (a unit test holds that too). Pure.
import type { ConfigurationNode } from './vscode-configuration-registry.ts'
import { DEFAULT_UI, DIM_LEVELS, FIXED_DESK_LABELS, TEXT_SCALE_MAX, TEXT_SCALE_MIN, TEXT_SCALE_STEP } from './ui-settings.ts'
import { DEFAULT_OS_NOTIFY, OS_NOTIFY_LEVELS } from './os-notify.ts'
import { DEFAULT_THEME, THEME_LABEL, THEME_SETTINGS } from './theme.ts'
import { DEFAULT_SUSPEND, SUSPEND_ENABLED_KEY, SUSPEND_IDLE_KEY, SUSPEND_IDLE_MAX, SUSPEND_IDLE_MIN } from './suspend-settings.ts'
import { PLAIN_CLICK_CHOICES, PLAIN_CLICK_DEFAULT, PLAIN_CLICK_KEY, PLAIN_CLICK_LABELS } from './link-settings.ts'
import { DRAWER_COUNT, DRAWER_DEFAULT_KEY, DRAWER_MODE_DEFAULT, DRAWER_MODE_KEY, DRAWER_MODE_LABELS, DRAWER_MODES, DRAWER_NUMBERS, defaultDrawerName, drawerNameKey } from './drawer-settings.ts'
import { UPDATE_CHANNEL_DEFAULT, UPDATE_CHANNEL_KEY, UPDATE_URL_DEFAULT, UPDATE_URL_KEY } from './update-settings.ts'
import { RETENTION_DEFAULT_DAYS, RETENTION_KEY, RETENTION_MAX_DAYS, RETENTION_MIN_DAYS } from './resource-life.ts'

export const CORE_SETTINGS: ConfigurationNode = {
  id: 'core',
  prefix: '',
  title: 'Aparência',
  order: 0,
  properties: {
    'theme': {
      type: 'string', default: DEFAULT_THEME, enum: THEME_SETTINGS, enumLabels: THEME_SETTINGS.map(t => THEME_LABEL[t]),
      title: 'Tema', description: 'Claro, escuro ou automático (segue o sistema operacional).', section: 'Tema', order: 0,
    },
    'ui.deskLine': {
      type: 'boolean', default: DEFAULT_UI.deskLine, title: 'Linha da mesa',
      description: 'Uma linha fina na cor da mesa ativa ao longo do topo da mesa.', section: 'Janela', order: 10,
    },
    'ui.tabBorder': {
      type: 'boolean', default: DEFAULT_UI.tabBorder, title: 'Contorno do painel em foco',
      description: 'O painel em foco ganha um contorno em forma de pasta na cor da mesa (na gaveta, na cor da gaveta).', section: 'Janela', order: 11,
    },
    'ui.dimUnfocused': {
      type: 'boolean', default: DEFAULT_UI.dimUnfocused, title: 'Escurecer painéis sem foco',
      description: 'Os quadros sem foco ficam velados em direção ao fundo da mesa.', section: 'Janela', order: 12,
    },
    'ui.dimLevel': {
      type: 'string', default: DEFAULT_UI.dimLevel, enum: DIM_LEVELS, enumLabels: ['Fraco', 'Médio', 'Forte'],
      title: 'Intensidade do escurecimento', description: 'Só vale com "Escurecer painéis sem foco" ligado.', section: 'Janela', order: 13,
    },
    'ui.fixedDeskLabel': {
      type: 'string', default: DEFAULT_UI.fixedDeskLabel, enum: FIXED_DESK_LABELS, enumLabels: ['Ícone', 'Ícone e nome'],
      title: 'Mesas fixas', description: 'Como a Gaveta e as mesas do sistema aparecem na barra de mesas.', section: 'Janela', order: 14,
    },
    'ui.tabClose': {
      type: 'boolean', default: DEFAULT_UI.tabClose, title: 'Botão de fechar nas guias',
      description: 'O × em cada guia. Desligado, a guia fecha pelo menu do botão direito.', section: 'Janela', order: 15,
    },
    'ui.padsFollowFocus': {
      type: 'boolean', default: DEFAULT_UI.padsFollowFocus, title: 'Prancheta acompanha o painel/mesa',
      description: 'Fecha ao sair do painel ou mesa e reabre ao voltar.', section: 'Janela', order: 16,
    },
    [DRAWER_DEFAULT_KEY]: {
      type: 'integer', default: 1, min: 1, max: DRAWER_COUNT, title: 'Gaveta padrão',
      description: 'A gaveta que Ctrl+` abre e volta (a estrela no menu das gavetas).', section: 'Gavetas', order: 17,
    },
    [DRAWER_MODE_KEY]: {
      type: 'string', default: DRAWER_MODE_DEFAULT, enum: [...DRAWER_MODES], enumLabels: [...DRAWER_MODE_LABELS],
      title: 'Gavetas na barra de mesas', description: 'Menu: um raio (a gaveta em uso) e a seta com a lista. Em linha: um raio por gaveta com algo dentro.', section: 'Gavetas', order: 18,
    },
    ...Object.fromEntries(DRAWER_NUMBERS.map(n => [drawerNameKey(n), {
      type: 'string' as const, default: defaultDrawerName(n), title: `Nome da gaveta ${n}`, description: 'Também se renomeia no menu das gavetas.', section: 'Gavetas', order: 18 + n / 10,
    }])),
    'ui.zoom': {
      type: 'integer', default: DEFAULT_UI.zoom, min: TEXT_SCALE_MIN, max: TEXT_SCALE_MAX, title: 'Zoom da interface (%)',
      description: `A janela inteira cresce ou encolhe, em passos de ${TEXT_SCALE_STEP}%. Vale na hora, sem reiniciar. Atalhos: Ctrl+K Ctrl+= (aumentar), Ctrl+K Ctrl+- (diminuir) e Ctrl+K Ctrl+0 (100%).`, section: 'Texto', order: 5,
    },
    'ui.chatTextScale': {
      type: 'integer', default: DEFAULT_UI.chatTextScale, min: TEXT_SCALE_MIN, max: TEXT_SCALE_MAX, title: 'Tamanho do texto do chat (%)',
      description: `Só o texto das falas e o campo de digitação dos canais, em passos de ${TEXT_SCALE_STEP}%. Vale na hora, sem reiniciar. Atalhos: Ctrl+K Shift+= (aumentar), Ctrl+K Shift+- (diminuir) e Ctrl+K Shift+0 (100%).`, section: 'Texto', order: 6,
    },
    'notifications.os': {
      type: 'string', default: DEFAULT_OS_NOTIFY, enum: OS_NOTIFY_LEVELS, enumLabels: ['Todas', 'Só quando esperam você', 'Desligadas'],
      title: 'Notificações do sistema', description: 'Avisos do Windows quando um agente termina ou espera você e o Tether não está em primeiro plano.', section: 'Notificações', order: 20,
    },
    [PLAIN_CLICK_KEY]: {
      type: 'string', default: PLAIN_CLICK_DEFAULT, enum: [...PLAIN_CLICK_CHOICES], enumLabels: [...PLAIN_CLICK_LABELS],
      title: 'Clique simples num endereço', description: 'O que um clique simples faz num endereço (http) dentro das falas de um canal. Também se escolhe com a estrela no menu do link (botão direito). Sem escolha sua, o clique simples abre na visão rápida. Em notas e terminais o clique simples é do texto.', section: 'Links', order: 25,
    },
    [SUSPEND_ENABLED_KEY]: {
      type: 'boolean', default: DEFAULT_SUSPEND.enabled, title: 'Suspender guias ociosas',
      description: 'Uma guia de agente parada há muito tempo, que você não está usando, é suspensa para economizar recursos: o Tether guarda o motor e a guia fica no lugar, com a última tela. Ela retoma sozinha ao ser usada ou quando alguém fala com o agente.',
      section: 'Desempenho', order: 30,
      houseEffect: 'It decides whether the idle agent panes of the whole house have their engine stopped by themselves, to be resumed on use.',
    },
    [SUSPEND_IDLE_KEY]: {
      type: 'number', default: DEFAULT_SUSPEND.idleMinutes, min: SUSPEND_IDLE_MIN, max: SUSPEND_IDLE_MAX, title: 'Suspender depois de (minutos)',
      description: 'Quanto tempo sem turno e sem uso antes de suspender a guia. Só vale com "Suspender guias ociosas" ligado.', section: 'Desempenho', order: 31,
      houseEffect: 'It decides how soon every idle agent pane of the house has its engine stopped. A low value stops many at once.',
    },
    [RETENTION_KEY]: {
      type: 'integer', default: RETENTION_DEFAULT_DAYS, min: RETENTION_MIN_DAYS, max: RETENTION_MAX_DAYS, title: 'Guardar o que os agentes fecham ou apagam (dias)',
      description: 'Guias do navegador, sessões de uso do computador e processos de fundo que os agentes fecharam, ou mandaram para a sua reserva ao apagar, somem sozinhos depois desses dias.',
      section: 'Recursos dos agentes', order: 40,
      houseEffect: 'A lower number erases for good, for every agent and the person, the closed tabs, computer sessions and processes older than that.',
    },
    [UPDATE_CHANNEL_KEY]: {
      type: 'string', default: UPDATE_CHANNEL_DEFAULT, title: 'Canal de atualizações',
      description: 'De qual canal vem o aviso de versão nova: stable (o padrão) ou beta.', section: 'Atualizações', order: 45,
      houseEffect: 'It chooses which versions of the tether this computer is offered: the code everyone in the house runs after an update.',
    },
    [UPDATE_URL_KEY]: {
      type: 'string', default: UPDATE_URL_DEFAULT, title: 'Endereço do canal',
      description: 'Onde está o manifesto assinado do canal; <channel> vira o nome do canal.', section: 'Atualizações', order: 46,
      secret: true, // the address of a private channel carries its access token
      houseEffect: 'It chooses the address the tether looks for its new versions at: the person and every agent depend on what is offered from there.',
    },
  },
}
