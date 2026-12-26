// Preload: exposes the TetherApi (app/shared/api.ts) to the renderer through contextBridge.
// Built as CommonJS (app/dist/preload.cjs) because the renderer runs sandboxed.
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Event as DaemonEvent, Notice } from '../../src/daemon/protocol.ts'
import type { ConnectionState, HandsAccountState, TetherApi } from '../shared/api.ts'
import type { AskRequest, Confirmations } from '../shared/dialog.ts'
import type { FontSizeCommand } from '../shared/font.ts'
import type { TerminalAppearance } from '../shared/terminal-theme.ts'
import type { ThemeState } from '../shared/theme.ts'
import type { UiSettings } from '../shared/ui-settings.ts'
import type { KeybindingsFileState } from '../shared/keybindings.ts'
import type { ExtSettingChange } from '../shared/api.ts'
import type { SettingsError } from '../shared/settings-file.ts'
import type { AttentionState } from '../shared/os-notify.ts'
import type { ToastTarget } from '../shared/toast-target.ts'
import type { UpdateView } from '../shared/update-notice.ts'
import { copyOutcome } from '../shared/clipboard-write.ts'
import { extChannel } from '../shared/ext-ipc.ts'
import { FAULT_HAND_REQUEST, faultHandResult } from '../shared/fault-hand.ts'
import type { FunctionCall } from '../shared/functions.ts'
import type { SurfaceEvent } from '../shared/surface-panel-rules.ts'

function on<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_e: unknown, value: T): void => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

// Heartbeat (E4.0): the main pings, the preload answers on the renderer's own thread, so a busy page delays the pong.
ipcRenderer.on('perf:ping', (_e, seq: number) => ipcRenderer.send('perf:pong', seq))

const api: TetherApi = {
  reportFault: fault => ipcRenderer.send('faults:record', fault),
  listFaults: () => ipcRenderer.invoke('faults:list'),
  handFault: (sig, target, seen) => ipcRenderer.invoke('tether:request', { t: 'ext-request', ext: 'core', name: FAULT_HAND_REQUEST, args: { sig, target, seen } }).then(faultHandResult),
  request: body => ipcRenderer.invoke('tether:request', body),
  notice: (notice: Notice) => ipcRenderer.send('tether:notice', notice),
  onEvent: listener => on<DaemonEvent>('tether:event', listener),
  onConnection: listener => on<ConnectionState>('tether:connection', listener),
  getConnection: () => ipcRenderer.invoke('tether:connection'),
  panelVisible: (slotId, visible) => ipcRenderer.send('panel:visible', slotId, visible),
  reconnect: () => ipcRenderer.send('tether:reconnect'),
  loadLayout: () => ipcRenderer.invoke('layout:load'),
  waitingSlots: () => ipcRenderer.invoke('layout:waiting-slots'),
  onWaitingSlots: listener => on<void>('tether:waiting-slots', () => listener()),
  giveWaitingFolder: (slotId, folder) => ipcRenderer.invoke('layout:give-waiting-folder', slotId, folder),
  saveLayout: layout => ipcRenderer.invoke('layout:save', layout),
  onFlushLayout: listener => on<number>('tether:flush-layout', id => { void Promise.resolve().then(listener).catch(() => {}).finally(() => ipcRenderer.send('tether:layout-flushed', id)) }),
  backupLayout: (version?: 1 | 2 | 3) => ipcRenderer.invoke('layout:backup', version ?? 1),
  recentFolders: () => ipcRenderer.invoke('recent:list'),
  rememberFolder: async folder => { await ipcRenderer.invoke('tether:request', { t: 'habit', folder }) },
  pickFolder: initial => ipcRenderer.invoke('folder:pick', initial),
  pickFile: initial => ipcRenderer.invoke('file:pick', initial),
  listProfiles: () => ipcRenderer.invoke('profiles:list'),
  saveProfile: profile => ipcRenderer.invoke('profiles:save', profile),
  deleteProfile: profileId => ipcRenderer.invoke('profiles:delete', profileId),
  onOpenProfiles: listener => on<void>('tether:open-profiles', () => listener()),
  listDerivedAgents: () => ipcRenderer.invoke('derived-agents:list'),
  saveDerivedAgent: agent => ipcRenderer.invoke('derived-agents:save', agent),
  deleteDerivedAgent: id => ipcRenderer.invoke('derived-agents:delete', id),
  saveOriginalAgent: edit => ipcRenderer.invoke('derived-agents:save-original', edit),
  getHandsAccount: () => ipcRenderer.invoke('hands-account:get'),
  listHandsAgents: () => ipcRenderer.invoke('hands-account:agents'),
  signInHands: address => ipcRenderer.invoke('hands-account:sign-in', address),
  cancelHandsSignIn: () => ipcRenderer.invoke('hands-account:cancel'),
  signOutHands: () => ipcRenderer.invoke('hands-account:sign-out'),
  onHandsAccount: listener => on<HandsAccountState>('tether:hands-account', listener),
  command: cmd => ipcRenderer.send('tether:command', cmd),
  houseAct: (act, ask) => ipcRenderer.invoke('tether:house-act', act, ask),
  openExternal: url => ipcRenderer.send('shell:open-external', url),
  pendingTetherLink: () => ipcRenderer.invoke('tether-link:pending'),
  linkAssociation: () => ipcRenderer.invoke('tether-link:association'),
  associateLinks: () => ipcRenderer.invoke('tether-link:associate'),
  onTetherLink: listener => on<string>('tether:link', listener),
  openPath: path => ipcRenderer.invoke('shell:open-path', path),
  showInFolder: path => ipcRenderer.invoke('shell:show-in-folder', path),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  writeClipboard: text => copyOutcome(ipcRenderer.invoke('clipboard:write', text)),
  pathForFile: file => { try { return webUtils.getPathForFile(file) } catch { return '' } },
  getTheme: () => ipcRenderer.invoke('theme:get'),
  setTheme: setting => ipcRenderer.send('theme:set', setting),
  onTheme: listener => on<ThemeState>('tether:theme', listener),
  onFontSizeCommand: listener => on<FontSizeCommand>('tether:font-size', listener),
  getTerminalAppearance: () => ipcRenderer.invoke('terminal:get'),
  setTerminalAppearance: appearance => ipcRenderer.send('terminal:set', appearance),
  onTerminalAppearance: listener => on<TerminalAppearance>('tether:terminal', listener),
  onOpenTerminalTheme: listener => on<void>('tether:open-terminal-theme', () => listener()),
  getUi: () => ipcRenderer.invoke('ui:get'),
  setUi: ui => ipcRenderer.send('ui:set', ui),
  onUi: listener => on<UiSettings>('tether:ui', listener),
  getConfirmations: () => ipcRenderer.invoke('confirmations:get'),
  rememberConfirmation: (situation, choice) => ipcRenderer.send('confirmations:remember', situation, choice),
  onConfirmations: listener => on<Confirmations>('tether:confirmations', listener),
  onAsk: listener => on<AskRequest>('tether:ask', listener),
  answer: (askId, answer) => ipcRenderer.send('dialog:answer', askId, answer),
  standaloneDialog: () => ipcRenderer.invoke('dialog:standalone'),
  answerStandalone: answer => ipcRenderer.send('dialog:standalone-answer', answer),
  standaloneSize: height => ipcRenderer.send('dialog:standalone-size', height),
  onFocusSlot: listener => on<string>('tether:focus-slot', listener),
  onOpenDrawer: listener => on<void>('tether:open-drawer', () => listener()),
  closeWindow: () => ipcRenderer.send('window:close'),
  inspectFile: path => ipcRenderer.invoke('file:inspect', path),
  openFileExternal: path => ipcRenderer.invoke('file:open-external', path),
  resolveTerminalLink: (cwd, candidates, opts) => ipcRenderer.invoke('terminallinks:resolve', cwd, candidates, opts),
  keybindingsRead: () => ipcRenderer.invoke('keybindings:read'),
  onKeybindingsChanged: listener => on<KeybindingsFileState>('tether:keybindings-changed', listener),
  // The bus names every channel through extChannel: an extension reaches only `ext:<its id>:…`, never a core channel.
  ext: {
    invoke: (id, channel, ...args) => ipcRenderer.invoke(extChannel(id, channel), ...args),
    send: (id, channel, ...args) => ipcRenderer.send(extChannel(id, channel), ...args),
    on: (id, channel, listener) => {
      const handler = (_e: unknown, ...args: unknown[]): void => listener(...args)
      const name = extChannel(id, channel)
      ipcRenderer.on(name, handler)
      return () => ipcRenderer.removeListener(name, handler)
    },
  },
  surfacePlace: msg => ipcRenderer.send('surface:place', msg),
  surfaceRelease: msg => ipcRenderer.send('surface:release', msg),
  onSurfaceEvent: listener => on<SurfaceEvent>('tether:surface-event', listener),
  surfaceCapture: msg => ipcRenderer.invoke('surface:capture', msg),
  surfaceFreeze: msg => ipcRenderer.invoke('surface:freeze', msg),
  windowsPtySync: () => ipcRenderer.sendSync('terminal:windows-pty-sync'),
  extSettingsSync: () => ipcRenderer.sendSync('extsettings:get-sync'),
  externalExtensionsSync: () => ipcRenderer.sendSync('extensions:external-sync'),
  externalStep: (phase, ids) => ipcRenderer.invoke('extensions:external-step', phase, ids),
  externalReady: failed => ipcRenderer.send('extensions:external-ready', failed),
  externalError: text => ipcRenderer.send('extensions:external-error', text),
  setExtSetting: (id, key, value) => ipcRenderer.send('extsettings:set', id, key, value),
  onExtSetting: listener => on<ExtSettingChange>('tether:ext-setting', listener),
  listMainExtensions: () => ipcRenderer.invoke('extensions:list'),
  outsideExtensions: {
    list: () => ipcRenderer.invoke('extensions:outside-list'),
    inspect: ask => ipcRenderer.invoke('extensions:outside-inspect', ask),
    ask: ask => ipcRenderer.invoke('extensions:outside-ask', ask),
    confirm: token => ipcRenderer.invoke('extensions:outside-confirm', token),
    cancel: token => ipcRenderer.invoke('extensions:outside-cancel', token),
  },
  setExtensionEnabled: (id, on) => ipcRenderer.invoke('extensions:set-enabled', id, on),
  turnOnExtension: (id, bySignIn) => ipcRenderer.invoke('extensions:turn-on', id, bySignIn),
  handsBySignIn: () => ipcRenderer.invoke('hands-account:by-sign-in'),
  claudeForHands: () => ipcRenderer.invoke('hands-account:claude'),
  settingsList: () => ipcRenderer.invoke('settings:list'),
  settingsSet: (key, value) => ipcRenderer.invoke('settings:set', key, value),
  settingsReset: key => ipcRenderer.invoke('settings:reset', key),
  settingsFile: () => ipcRenderer.invoke('settings:file'),
  settingsOpen: () => ipcRenderer.invoke('settings:open'),
  attentionGet: () => ipcRenderer.invoke('attention:get'),
  perfGet: since => ipcRenderer.invoke('perf:get', since),
  perfHistory: hours => ipcRenderer.invoke('perf:history', hours),
  perfReport: report => ipcRenderer.send('perf:renderer', report),
  attentionSeen: (slotId?: string) => ipcRenderer.send('attention:seen', slotId),
  attentionMute: choice => ipcRenderer.send('attention:mute', choice),
  osToast: req => ipcRenderer.send('toast:show', req),
  onOpenTarget: listener => on<ToastTarget>('tether:open-target', listener),
  targetsReady: () => ipcRenderer.send('toast:ready'),
  toastReport: line => ipcRenderer.send('toast:result', line),
  setActiveDesk: desk => ipcRenderer.send('desk:active', desk),
  onAttention: listener => on<AttentionState>('tether:attention', listener),
  updateGet: () => ipcRenderer.invoke('update:get'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateClaim: key => ipcRenderer.invoke('update:claim', key),
  onUpdate: listener => on<UpdateView>('tether:update', listener),
  updateApply: (mode, rollback) => ipcRenderer.invoke(rollback ? 'update:rollback' : 'update:apply', mode),
  updateCancel: () => ipcRenderer.invoke('update:cancel'),
  updateClose: key => ipcRenderer.invoke('update:close', key),
  updateAskPending: () => ipcRenderer.invoke('update:ask-pending'),
  onUpdateAsk: listener => on<'apply' | 'rollback'>('tether:update-ask', listener),
  offerFunctions: functions => ipcRenderer.send('functions:offer', functions),
  onFunctionCall: listener => on<FunctionCall>('tether:function-call', listener),
  functionResult: result => ipcRenderer.send('functions:result', result),
  onExtensionTurnedOn: listener => on<{ id: string; ids: string[] }>('tether:extension-turned-on', listener),
  onSettingsChanged: listener => on<string[]>('tether:settings-changed', listener),
  onSettingsErrors: listener => on<SettingsError[]>('tether:settings-errors', listener),
  onSettingsWriteFailed: listener => on<string>('tether:settings-write-failed', listener),
}

contextBridge.exposeInMainWorld('tether', api)
