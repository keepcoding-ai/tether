// The methods of `window.tether` that belong to the machine and never leave this page (list 4 of the asks): each gets the
// answer of a tether that has nothing to say, so the renderer goes on. None of them sends anything.
import type { TetherApi } from '../../../../app/shared/api.ts'
import { NOTHING_OUTSIDE } from '../../../../app/shared/extension-install.ts'

/** What the person reads when an act of the machine is asked from afar. */
export const ON_THE_PC = 'Isto só se faz no computador.'

const no = async (): Promise<{ ok: false; message: string }> => ({ ok: false, message: ON_THE_PC })
const mute = (): (() => void) => () => {}
const quiet = (): void => {}
const refuse = async (): Promise<never> => { throw new Error(ON_THE_PC) }

export const nothing = {
  reportFault: (fault: unknown) => { console.error('fault', fault) }, listFaults: async () => [], handFault: no,
  panelVisible: quiet,
  loadLayout: async () => null, saveLayout: refuse, backupLayout: async () => {}, onFlushLayout: mute,
  waitingSlots: async () => [], onWaitingSlots: mute, giveWaitingFolder: no,
  recentFolders: async () => [], rememberFolder: async () => {}, pickFolder: async () => null, pickFile: async () => null,
  saveProfile: no, deleteProfile: no, onOpenProfiles: mute,
  listDerivedAgents: async () => ({ agents: [] }), saveDerivedAgent: no, deleteDerivedAgent: no, saveOriginalAgent: no,
  getHandsAccount: async () => ({ state: 'out' as const }), listHandsAgents: refuse, signInHands: refuse, cancelHandsSignIn: async () => {}, signOutHands: refuse, onHandsAccount: mute,
  command: quiet, houseAct: async () => ({ started: false, why: ON_THE_PC }),
  pendingTetherLink: async () => undefined, linkAssociation: async () => ({ isMine: false, mine: '' }), associateLinks: async () => ({ isMine: false, mine: '' }), onTetherLink: mute,
  openPath: no, showInFolder: no, pathForFile: () => '',
  onOpenTerminalTheme: mute, onAsk: mute, answer: quiet, standaloneDialog: async () => null, answerStandalone: quiet, standaloneSize: quiet,
  onFocusSlot: mute, onOpenDrawer: mute, closeWindow: quiet,
  inspectFile: async () => ({ kind: 'missing' as const }), openFileExternal: no, resolveTerminalLink: async () => null,
  surfacePlace: quiet, surfaceRelease: quiet, onSurfaceEvent: mute, surfaceCapture: async () => null, surfaceFreeze: async () => false,
  externalExtensionsSync: () => [], externalStep: async () => {}, externalReady: quiet, externalError: quiet,
  listMainExtensions: async () => ({ manifests: [], choices: { enabled: [], disabled: [] }, failed: [] }),
  outsideExtensions: { list: async () => NOTHING_OUTSIDE, inspect: refuse, ask: no, confirm: no, cancel: async () => {} },
  setExtensionEnabled: refuse, turnOnExtension: async () => ({ ok: false as const, why: 'next-start' as const }), onExtensionTurnedOn: mute,
  handsBySignIn: async () => false, claudeForHands: async () => false,
  settingsFile: refuse, settingsOpen: no,
  osToast: quiet, onOpenTarget: mute, targetsReady: quiet, toastReport: quiet,
  perfGet: refuse, perfHistory: refuse, perfReport: quiet,
  updateGet: async () => ({ current: '', kind: 'unknown' as never, notes: [] }), updateCheck: refuse, updateClaim: async () => false, onUpdate: mute,
  updateApply: async () => ({ ok: false as const, code: 'afar', message: ON_THE_PC }), updateCancel: async () => false, updateClose: async () => {}, updateAskPending: async () => undefined, onUpdateAsk: mute,
  setActiveDesk: quiet, offerFunctions: quiet, onFunctionCall: mute, functionResult: quiet,
} satisfies Partial<TetherApi>
