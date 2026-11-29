// The efforts extension: units of work any agent and the person carry together. The truth lives in tetherd, under
// <home>/efforts/ (daemon/store.ts); each effort has an owner agent and a channel of its own (daemon/channel.ts). No lock:
// anyone may do anything, and every change goes into the effort's Activity with who did it. The verbs' namespace is `efforts`
// (the agent sees mcp__tether__efforts_create, runs `tether efforts create`). Ids never change.
import type { ExtensionManifest, GestureContribution, PaneTypeContribution } from '../types.ts'

export const EXT_ID = 'efforts'
/** The namespace of the verbs (VerbContribution.ns), distinct from the id. */
export const VERB_NS = 'efforts'

/** The Workbench's pane: id `efforts:workbench`, one instance. Saved in layout.json: the names never change. */
export const WORKBENCH_PREFIX = 'efforts:'
export const WORKBENCH_PANE_ID = 'efforts:workbench'
export const WORKBENCH_COMPONENT = 'efforts-workbench'
export const WORKBENCH_TAB = 'efforts-workbench-tab'
export const WORKBENCH_TITLE = 'Workbench'

/** The effort's own pane: id `effort:<id>`, one per effort. Saved in layout.json: the names never change. */
export const EFFORT_PREFIX = 'effort:'
export const EFFORT_TYPE = 'efforts-effort'
export const EFFORT_COMPONENT = 'efforts-effort'
export const EFFORT_TAB = 'efforts-effort-tab'

/** The commands' ids. Ids never change: keybindings.json names them. */
export const CMD = { openWorkbench: 'efforts.open-workbench' } as const

/** The mouse gestures' ids and surfaces. Ids never change: keybindings.json names them. */
export const GESTURE = {
  /** A card or row of an effort (Kanban, Lista, Mural, Painel, the Regência's effort rows). */
  cardSurface: 'efforts.card',
  cardOpen: 'efforts.card.open',
  cardPeek: 'efforts.card.peek',
  cardPeekLarge: 'efforts.card.peek-large',
  /** A label chip of the filter bar. */
  chipSurface: 'efforts.label-chip',
  chipToggle: 'efforts.label-chip.toggle',
  chipSolo: 'efforts.label-chip.solo',
  chipSoloMiddle: 'efforts.label-chip.solo-middle',
} as const

export const GESTURES: readonly GestureContribution[] = [
  { command: GESTURE.cardOpen, title: 'Abrir o effort na guia', group: 'Efforts: cartão', surface: GESTURE.cardSurface, gesture: 'Click' },
  { command: GESTURE.cardPeek, title: 'Espiar o effort', group: 'Efforts: cartão', surface: GESTURE.cardSurface, gesture: 'Alt+Click' },
  { command: GESTURE.cardPeekLarge, title: 'Espiar o effort ampliado', group: 'Efforts: cartão', surface: GESTURE.cardSurface, gesture: 'Ctrl+Click' },
  { command: GESTURE.chipToggle, title: 'Ligar ou desligar o label, somando aos outros', group: 'Efforts: filtro de labels', surface: GESTURE.chipSurface, gesture: 'Click' },
  { command: GESTURE.chipSolo, title: 'Deixar só este label', group: 'Efforts: filtro de labels', surface: GESTURE.chipSurface, gesture: 'Alt+Click' },
  { command: GESTURE.chipSoloMiddle, title: 'Deixar só este label (botão do meio)', group: 'Efforts: filtro de labels', surface: GESTURE.chipSurface, gesture: 'MiddleClick' },
]

/** How a card gesture opens the effort: the tab, the small peek, the large peek (the shape the open paths already take). */
export function cardHowOf(command: string | undefined): { alt: boolean; ctrl: boolean } | undefined {
  if (command === GESTURE.cardOpen) return { alt: false, ctrl: false }
  if (command === GESTURE.cardPeek) return { alt: true, ctrl: false }
  if (command === GESTURE.cardPeekLarge) return { alt: false, ctrl: true }
  return undefined
}

/** The pane type as layout.json knows it (declared, so a saved Workbench keeps its place with the extension off). */
export const WORKBENCH_LAYOUT: PaneTypeContribution = {
  id: 'efforts-workbench', placement: 'main-area', idPrefix: WORKBENCH_PREFIX, component: WORKBENCH_COMPONENT, tabComponent: WORKBENCH_TAB,
  optionsOf: p => ({ id: p.id, component: WORKBENCH_COMPONENT, tabComponent: WORKBENCH_TAB, title: WORKBENCH_TITLE, params: p.params ?? {} }),
}

/** The effort's tab as layout.json knows it; everything is rebuilt from the params `{effortId}` (the title is read again on load). */
export const EFFORT_LAYOUT: PaneTypeContribution = {
  id: EFFORT_TYPE, placement: 'main-area', idPrefix: EFFORT_PREFIX, component: EFFORT_COMPONENT, tabComponent: EFFORT_TAB,
  optionsOf: p => ({ id: p.id, component: EFFORT_COMPONENT, tabComponent: EFFORT_TAB, title: p.title ?? 'Effort', params: p.params ?? {} }),
}

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Efforts',
  description: 'Frentes de trabalho que agentes e você tocam juntos: cada uma com dono, estado, agora e próximo, decisões, anexos, atividades e um canal próprio.',
  hosts: ['daemon', 'renderer', 'main'],
  optional: true,
  requires: ['channels'],
  contributes: {
    paneTypes: [WORKBENCH_LAYOUT, EFFORT_LAYOUT],
    gestures: GESTURES,
    commands: [{ command: CMD.openWorkbench, title: 'Abrir a Workbench', category: 'Efforts', icon: 'squares-four' }],
  },
}
