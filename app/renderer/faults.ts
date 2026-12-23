// Imported first by the window's entry: its errors and unhandled rejections go to main's fault registry.
import { pageFault, watchPageErrors, type PageFault } from '../shared/fault-page.ts'

const send = (f: PageFault): void => { window.tether.reportFault(f) }

watchPageErrors(window, send)

/** An extension whose activation threw in the window. */
export function reportActivationFault(ext: string, error: unknown): void {
  try { send(pageFault('load', error, ext)) } catch { /* see watchPageErrors */ }
}
