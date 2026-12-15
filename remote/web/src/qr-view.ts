// The two controls of the QR work, drawn in the entry's own words (qr-rules.ts holds the rules, qr-scan.ts the camera):
//   scanControl  the "Ler o QR" button under the code, its one-line status, and the camera's full-screen sheet
//   copyControl  the "Copiar os números" button of the SAS screen; says "Copiado" and shows the digits nowhere else
import { h } from './dom.ts'
import { COPY_TEXT, pairFragmentOf, SCAN_TEXT, type ScanFail } from './qr-rules.ts'
import { startScan, type Scan } from './qr-scan.ts'

/** The button with its status line. `onFragment` takes the `#pair=` fragment of a QR that passed the rule, as a link opened would. */
export function scanControl(onFragment: (fragment: string) => void): HTMLElement {
  const line = h('p', { class: 'fine qr-line', role: 'status', 'aria-live': 'polite' })
  const button = h('button', { type: 'button', class: 'btn btn--primary qr-open' }, SCAN_TEXT.button)
  const say = (text: string): void => { line.textContent = text }
  button.addEventListener('click', () => {
    say('')
    openSheet({ onFragment, onFail: (why: ScanFail) => say(SCAN_TEXT.fail[why]) })
  })
  return h('div', { class: 'qr-scan' }, button, line)
}

function openSheet(o: { onFragment: (fragment: string) => void; onFail: (why: ScanFail) => void }): void {
  const video = h('video', { class: 'qr-video', 'aria-hidden': 'true' })
  video.muted = true
  video.playsInline = true
  const hint = h('p', { class: 'qr-hint', role: 'status', 'aria-live': 'polite' }, SCAN_TEXT.starting)
  const cancel = h('button', { type: 'button', class: 'btn btn--quiet qr-cancel' }, SCAN_TEXT.cancel)
  const sheet = h('div', { class: 'qr-sheet', role: 'dialog', 'aria-label': SCAN_TEXT.title },
    h('h2', { class: 'qr-title' }, SCAN_TEXT.title),
    h('div', { class: 'qr-frame' }, video, h('span', { class: 'qr-aim', 'aria-hidden': 'true' })),
    hint, cancel)
  let scan: Scan | undefined
  const close = (): void => {
    scan?.stop()
    document.removeEventListener('keydown', onKey)
    sheet.remove()
  }
  const onKey = (ev: KeyboardEvent): void => { if (ev.key === 'Escape') close() }
  cancel.addEventListener('click', close)
  document.addEventListener('keydown', onKey)
  document.body.append(sheet)
  cancel.focus()
  scan = startScan(video, {
    onText: (text) => {
      const fragment = pairFragmentOf(text)
      // A QR that is not a pairing link is not repeated back: the line only says it is not the Tether's.
      if (fragment === undefined) { hint.textContent = SCAN_TEXT.notPairing; return }
      close()
      o.onFragment(fragment)
    },
    onFail: (why) => { close(); o.onFail(why) },
  })
  video.addEventListener('playing', () => { hint.textContent = SCAN_TEXT.hint }, { once: true })
}

/** The copy button: `digits` goes to the clipboard and nowhere else; the label turns to "Copiado" for two seconds. */
export function copyControl(digits: string): HTMLElement {
  const label = h('span', { class: 'qr-copy-label', role: 'status', 'aria-live': 'polite' }, COPY_TEXT.copy)
  const button = h('button', { type: 'button', class: 'btn btn--quiet qr-copy' }, label)
  let back = 0
  button.addEventListener('click', () => {
    void (async () => {
      let ok = false
      try { await navigator.clipboard.writeText(digits); ok = true } catch { ok = false }
      label.textContent = ok ? COPY_TEXT.copied : COPY_TEXT.failed
      clearTimeout(back)
      back = window.setTimeout(() => { label.textContent = COPY_TEXT.copy }, 2000)
    })()
  })
  return h('div', { class: 'qr-copy-row' }, button)
}
