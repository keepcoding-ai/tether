// E2E fixture (app.browser-embed-client.test.ts): the browser process's recipe for a tab's window (extensions/browser/
// process-child.ts EmbeddedStage), reduced to the part that decides its client area. A frameless carrier created with the
// options given as JSON in argv[2] is embedded as a child window (app/main/win32-embed.ts embed) of a never-shown parent and
// placed in physical px; its window and client rectangles are printed as one JSON line. Windows only.
const { app, BaseWindow, BrowserWindow } = require('electron')
const koffi = require('koffi')

const u = koffi.load('user32.dll')
const SetParent = u.func('intptr_t __stdcall SetParent(intptr_t, intptr_t)')
const SetWindowPos = u.func('int __stdcall SetWindowPos(intptr_t, intptr_t, int, int, int, int, uint32_t)')
const GetWindowLongPtrW = u.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t, int)')
const SetWindowLongPtrW = u.func('intptr_t __stdcall SetWindowLongPtrW(intptr_t, int, intptr_t)')
const GetWindowRect = u.func('int __stdcall GetWindowRect(intptr_t, _Out_ int32_t *rect)')
const GetClientRect = u.func('int __stdcall GetClientRect(intptr_t, _Out_ int32_t *rect)')
const ClientToScreen = u.func('int __stdcall ClientToScreen(intptr_t, _Inout_ int32_t *pt)')
const hwndOf = b => Number(b.length >= 8 ? b.readBigUInt64LE(0) : BigInt(b.readUInt32LE(0)))

app.whenReady().then(async () => {
  const options = JSON.parse(process.argv[2] ?? '{}')
  const parent = new BrowserWindow({ width: 1200, height: 800, show: false })
  const carrier = new BaseWindow({ ...options, show: false, width: 1, height: 1 })
  const child = hwndOf(carrier.getNativeWindowHandle())
  // The same style change as win32-embed.ts embed().
  const style = Number(GetWindowLongPtrW(child, -16))
  SetWindowLongPtrW(child, -16, ((style | 0x40000000 | 0x04000000) & ~0x80000000 & ~0x00C00000 & ~0x00040000) >>> 0)
  SetParent(child, hwndOf(parent.getNativeWindowHandle()))
  const out = []
  for (const [w, h] of [[900, 600], [1125, 704], [640, 480]]) {
    SetWindowPos(child, 0, 40, 30, w, h, 0x0004 | 0x0010 | 0x0040)
    await new Promise(r => setTimeout(r, 200))
    const win = new Int32Array(4), client = new Int32Array(4), origin = new Int32Array(2)
    GetWindowRect(child, win); GetClientRect(child, client); ClientToScreen(child, origin)
    out.push({ window: { width: win[2] - win[0], height: win[3] - win[1] }, client: { x: origin[0] - win[0], y: origin[1] - win[1], width: client[2], height: client[3] } })
  }
  process.stdout.write(`EMBED ${JSON.stringify(out)}\n`)
  app.quit()
})
