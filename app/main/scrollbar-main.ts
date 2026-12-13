// Gives every page the app does not author (HTML preview guest, browser tabs, extension panels, extra windows) the tether's thin
// scrollbar, as user-origin CSS. The app window itself has it from styles.css. Call once per Electron process that creates
// web contents: the browser extension runs in its own process (extensions/browser/process-child.ts) and calls it too.
import { app, nativeTheme, type WebContents } from 'electron'
import { ScrollbarKeeper, type ScrollbarScheme } from '../shared/scrollbar-laf.ts'

const schemeNow = (): ScrollbarScheme => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')

/** `skip` names the contents that already carry the look (the app window). */
export function installScrollbarLaf(skip: (contents: WebContents) => boolean = () => false): void {
  const keeper = new ScrollbarKeeper(schemeNow())
  app.on('web-contents-created', (_e, contents) => {
    if (skip(contents)) return
    // DevTools frontends and the like are not pages to restyle.
    if (contents.getType() === 'remote') return
    keeper.track(contents)
  })
  nativeTheme.on('updated', () => keeper.setScheme(schemeNow()))
}
