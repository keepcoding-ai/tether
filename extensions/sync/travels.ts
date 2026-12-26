// The one setting of everything the person creates: what is of hers goes to her other machines, or stays here. It is of the sync, not
// of any kind of thing that travels, so each extension that has something to carry reads it from here and needs no other of them.
// Which kinds travel so far is said in the setting's own words (manifest.ts): a kind that starts to travel is added there. Pure.
import { readExtensionsSettings, settingReaderOf } from '../../app/shared/vscode-configuration-registry.ts'
import { EXT_ID, manifest, TRAVEL_KEY } from './manifest.ts'

/** Whether what she creates travels, from the value `extensions` of settings.json as it is now. Good also with the sync's own extension off. */
export const travelsOn = (extensions: unknown): boolean =>
  settingReaderOf(manifest.contributes!.settings!, readExtensionsSettings(extensions).values[EXT_ID]).get(TRAVEL_KEY) === true
