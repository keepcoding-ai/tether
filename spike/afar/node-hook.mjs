// Spike: lets plain Node load the app's main-side modules. `.svg` becomes its text and `electron` a stub whose every member is inert.
import { register } from 'node:module'
const STUB = `
const inert = name => new Proxy(function () {}, {
  get: (_t, k) => k === 'then' ? undefined : k === Symbol.toPrimitive ? () => name : inert(name + '.' + String(k)),
  apply: () => { throw new Error('electron.' + name + ' não existe fora do Electron') },
})
const quiet = { registerSchemesAsPrivileged() {}, handle() {}, isPackaged: false, on() {}, once() {}, whenReady: async () => {}, getPath: () => '' }
const loose = name => new Proxy(quiet, { get: (t, k) => k in t ? t[k] : inert(name + '.' + String(k)) })
export const app = loose('app'), protocol = loose('protocol'), ipcMain = loose('ipcMain')
export const clipboard = inert('clipboard'), dialog = inert('dialog'), nativeImage = inert('nativeImage'), session = inert('session'), shell = inert('shell')
export const net = inert('net'), screen = inert('screen'), Menu = inert('Menu'), Tray = inert('Tray'), BrowserWindow = inert('BrowserWindow'), BaseWindow = inert('BaseWindow')
export const WebContentsView = inert('WebContentsView'), globalShortcut = inert('globalShortcut'), nativeTheme = inert('nativeTheme'), Notification = inert('Notification'), webContents = inert('webContents')
export default { app, protocol, ipcMain, clipboard, dialog, nativeImage, session, shell }
`
register('data:text/javascript,' + encodeURIComponent(`
import { readFileSync } from 'node:fs'
const STUB = ${JSON.stringify(STUB)}
export async function resolve(s, c, next) { return s === 'electron' ? { url: 'stub:electron', shortCircuit: true } : next(s, c) }
export async function load(url, context, next) {
  if (url === 'stub:electron') return { format: 'module', shortCircuit: true, source: STUB }
  if (url.endsWith('.svg')) return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(readFileSync(new URL(url), 'utf8')) }
  return next(url, context)
}`))
