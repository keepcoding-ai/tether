// Types of the vendored jsQR 1.4.0 (jsQR.js, Apache-2.0, LICENSE next to it): only what the client uses.
declare function jsQR(data: Uint8ClampedArray, width: number, height: number, options?: { inversionAttempts?: 'dontInvert' | 'onlyInvert' | 'attemptBoth' | 'invertFirst' }): { data: string } | null
export default jsQR
