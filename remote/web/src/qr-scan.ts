// The camera inside the app: opens the rear camera into a <video>, reads a frame about every 150 ms (BarcodeDetector where
// the browser has it, jsQR from qr.js where it has not, as on Safari of iOS), and gives back the text of the first QR.
// The camera is turned off by `stop()` and whenever the page hides. Nothing read is logged.
import { scanFailOf, type ScanFail } from './qr-rules.ts'

interface Detector { detect(src: CanvasImageSource): Promise<Array<{ rawValue: string }>> }
declare const BarcodeDetector: (new (o: { formats: string[] }) => Detector) | undefined

type DecodeModule = typeof import('./qr-decode.ts')
let decodeModule: Promise<DecodeModule> | undefined
/** qr.js, once: a script of this origin next to app.js (the CSP's script-src 'self'). */
function loadDecoder(): Promise<DecodeModule> {
  decodeModule ??= import(/* the decoder's own script */ new URL('qr.js', document.baseURI).href) as Promise<DecodeModule>
  decodeModule.catch(() => { decodeModule = undefined })
  return decodeModule
}

export interface Scan {
  /** Turns the camera off; safe to call twice. */
  stop(): void
}

export interface ScanHandlers {
  onText: (text: string) => void
  onFail: (why: ScanFail) => void
}

const SIDE = 640

/** Starts the camera into `video`. `onText` may come more than once (a QR the person does not want): the caller decides. */
export function startScan(video: HTMLVideoElement, h: ScanHandlers): Scan {
  let stopped = false
  let stream: MediaStream | undefined
  let timer = 0
  const stop = (): void => {
    stopped = true
    clearTimeout(timer)
    stream?.getTracks().forEach((t) => t.stop())
    stream = undefined
    video.srcObject = null
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pagehide', stop)
  }
  const onVisibility = (): void => { if (document.hidden) stop() }
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', stop)

  void (async () => {
    if (!navigator.mediaDevices?.getUserMedia) { h.onFail('unsupported'); stop(); return }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } })
      if (stopped) { s.getTracks().forEach((t) => t.stop()); return }
      stream = s
      video.srcObject = s
      await video.play()
    } catch (e) {
      stop()
      h.onFail(scanFailOf(e instanceof Error ? e.name : ''))
      return
    }
    let detector: Detector | undefined
    try { detector = typeof BarcodeDetector === 'function' ? new BarcodeDetector({ formats: ['qr_code'] }) : undefined } catch { detector = undefined }
    let decode: DecodeModule['decodeQr'] | undefined
    if (!detector) {
      try { decode = (await loadDecoder()).decodeQr } catch { stop(); h.onFail('failed'); return }
    }
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const tick = async (): Promise<void> => {
      if (stopped) return
      let text: string | undefined
      try {
        if (video.readyState >= 2 && video.videoWidth > 0) {
          if (detector) text = (await detector.detect(video))[0]?.rawValue
          else if (ctx && decode) {
            const k = Math.min(1, SIDE / Math.max(video.videoWidth, video.videoHeight))
            canvas.width = Math.round(video.videoWidth * k)
            canvas.height = Math.round(video.videoHeight * k)
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
            text = decode(img.data, img.width, img.height)
          }
        }
      } catch { /* a frame that cannot be read is skipped */ }
      if (stopped) return
      if (text) h.onText(text)
      if (!stopped) timer = window.setTimeout(() => void tick(), text ? 1200 : 150)
    }
    void tick()
  })()
  return { stop }
}
