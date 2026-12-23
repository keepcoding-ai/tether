// electron-builder's afterPack: what came with the Electron of node_modules (electronDist) and is not to be shipped. The files
// patterns of electron-builder.yml do not reach those.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

export default async function afterPack({ appOutDir }) {
  await rm(join(appOutDir, 'debug.log'), { force: true }) // Chromium writes it next to electron.exe
}
