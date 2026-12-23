// Which files of the manifest an install updates from: the zip of its system, and the `-node` one when it carries its own
// Node (resources/node, app/main/bundled-node.ts): the other one would leave the machine without it. The app layer of the
// same system and variant (`…-app.zip`, scripts/app-layer.mjs) is the smaller download, when the runtime serves (stage.ts).
import type { AppLayer, Asset } from './manifest.ts'

/** electron-builder's ${os} in artifactName (electron-builder.yml). */
const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { win32: 'win', darwin: 'mac', linux: 'linux' }

export interface Target { node: boolean; platform?: NodeJS.Platform; arch?: string }

function named<T extends Asset>(assets: readonly T[], { node, platform = process.platform, arch = process.arch }: Target, suffix: string): T | undefined {
  const os = OS_NAMES[platform]
  if (os === undefined) return undefined
  const end = `-${os}-${arch}${node ? '-node' : ''}${suffix}.zip`
  return assets.find(a => a.name.toLowerCase().endsWith(end))
}

export const pickAsset = (assets: readonly Asset[], target: Target): Asset | undefined => named(assets, target, '')

export const pickLayer = (layers: readonly AppLayer[], target: Target): AppLayer | undefined => named(layers, target, '-app')
