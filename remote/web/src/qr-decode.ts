// The QR decoder of Safari on iOS (no BarcodeDetector there): jsQR, vendored, in a script of its own (qr.js) that the page
// loads only when "Ler o QR" is tapped (qr-scan.ts), so the first load does not carry it.
import jsQR from '../vendor/jsqr/jsQR.js'

/** The text of the first QR in the picture, or `undefined`. */
export function decodeQr(data: Uint8ClampedArray, width: number, height: number): string | undefined {
  return jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data
}
