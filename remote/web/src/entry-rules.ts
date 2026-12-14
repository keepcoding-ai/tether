// Which version of the entry page (the pairing screen) this device gets, pure so a test runs it. screens.ts draws the plan.
//   install  iPhone or iPad in a browser: the home screen first (the installed app may not inherit what was paired in the
//            browser), then pairing inside it; pairing right here stays possible, below.
//   code     the app installed on an iPhone or iPad (the camera opens the browser, never the app), or anyone who just tried
//            a code: the 15 digits are the way, and the field comes with the steps.
//   camera   everyone else: the QR of the computer, with the code under it.
import type { PairNotice } from './screens.ts'

export interface EntryEnv {
  ua: string
  /** `navigator.maxTouchPoints`: an iPad says it is a Mac, but no Mac has a touch screen. */
  touchPoints: number
  /** The page runs as the installed app (display-mode standalone, or Safari's own `navigator.standalone`). */
  installed: boolean
}

export type EntryDevice = 'ios' | 'android' | 'desktop'

export interface EntryPlan {
  device: EntryDevice
  path: 'install' | 'code' | 'camera'
  /** The QR reaches this very page or app: it may be offered as a way. */
  camera: boolean
  /** The person is in the middle of it (a code just failed): the brand steps back and the field comes up. */
  compact: boolean
}

/** The notices that answer a code the person has just sent. */
const AFTER_CODE: ReadonlySet<PairNotice> = new Set<PairNotice>(['bad-code', 'used-code', 'unreachable', 'not-accepted'])

export function entryDevice(e: Pick<EntryEnv, 'ua' | 'touchPoints'>): EntryDevice {
  if (/iPhone|iPad|iPod/.test(e.ua) || (/Macintosh/.test(e.ua) && e.touchPoints > 1)) return 'ios'
  return /Android/.test(e.ua) ? 'android' : 'desktop'
}

export function entryPlan(e: EntryEnv, notice?: PairNotice): EntryPlan {
  const device = entryDevice(e)
  const compact = notice !== undefined && AFTER_CODE.has(notice)
  const inIosApp = device === 'ios' && e.installed
  const path = compact || inIosApp ? 'code' : device === 'ios' ? 'install' : 'camera'
  return { device, path, camera: !inIosApp, compact }
}

/** The name of Safari's share item that puts the page on the home screen: the phone says it in its own language, not the page's. */
export function homeScreenItem(language: string): { text: string; lang: 'en' | 'pt-BR' } {
  return /^en(?:-|$)/i.test(language) ? { text: 'Add to Home Screen', lang: 'en' } : { text: 'Adicionar à Tela de Início', lang: 'pt-BR' }
}

/** The keyboard's height over the page, from the window and the visual viewport; 0 while what shrank is only a browser bar. */
export function keyboardInset(innerHeight: number, visibleHeight: number): number {
  const gone = Math.round(innerHeight - visibleHeight)
  return gone > 120 ? gone : 0
}

/** How far to scroll so the form, down to its button, ends above the keyboard, without pushing its top off the screen. */
export function scrollToShow(form: { top: number; bottom: number }, seen: { top: number; height: number }, margin = 12): number {
  const over = form.bottom + margin - (seen.top + seen.height)
  if (over <= 0) return 0
  return Math.round(Math.max(0, Math.min(over, form.top - seen.top - margin)))
}
