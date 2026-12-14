// The "Aparelhos" screen as layout.json knows it (pure: the manifest declares it, so a saved tab keeps its place with the
// extension off). It is the remote access' own screen, for a tether without the Regency: the top bar icon opens it in the
// peek card; with the Regency on, the icon still goes to its "Sistema › Aparelhos". Ids never change.
import type { PaneTypeContribution } from '../types.ts'

export const DEVICES_COMPONENT = 'remote-devices'
export const DEVICES_TAB = 'remote-devices-tab'
export const DEVICES_PREFIX = 'remote-devices:'
export const DEVICES_TITLE = 'Aparelhos'

export const DEVICES_LAYOUT: PaneTypeContribution = {
  id: 'remote.devices', placement: 'main-area', idPrefix: DEVICES_PREFIX, component: DEVICES_COMPONENT, tabComponent: DEVICES_TAB, remote: 'item',
  remoteTitle: 'Aparelhos', remoteIcon: 'device-mobile',
  optionsOf: p => ({ id: p.id, component: DEVICES_COMPONENT, tabComponent: DEVICES_TAB, title: DEVICES_TITLE, params: {} }),
}
