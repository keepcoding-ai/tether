// Which file of the manifest an install updates from: the zip of its system, and the `-node` one when it carries its own
// Node (resources/node, app/main/bundled-node.ts): the other one would leave the machine without it.
import type { Asset } from './manifest.ts'

/** electron-builder's ${os} in artifactName (electron-builder.yml). */
const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { win32: 'win', darwin: 'mac', linux: 'linux' }

export function pickAsset(assets: readonly Asset[], { node, platform = process.platform, arch = process.arch }: { node: boolean; platform?: NodeJS.Platform; arch?: string }): Asset | undefined {
  const os = OS_NAMES[platform]
  if (os === undefined) return undefined
  const end = `-${os}-${arch}${node ? '-node' : ''}.zip`
  return assets.find(a => a.name.toLowerCase().endsWith(end))
}
