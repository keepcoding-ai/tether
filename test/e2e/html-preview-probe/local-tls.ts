// A TLS server on localhost for the preview's network tests. Its certificate is made here, lives only in this process's memory
// and is accepted only by the test session that asks for it (setCertificateVerifyProc).
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'

function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const size = body.length < 128 ? Buffer.from([body.length]) : body.length < 256 ? Buffer.from([0x81, body.length]) : Buffer.from([0x82, body.length >> 8, body.length & 255])
  return Buffer.concat([Buffer.from([tag]), size, body])
}
const SEQ = 0x30

/** A self-signed EC certificate, just enough of X.509 for a server nobody verifies. */
function certificate(): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const ecdsaSha256 = der(SEQ, der(0x06, Buffer.from('2a8648ce3d040302', 'hex')))
  const name = der(SEQ, der(0x31, der(SEQ, der(0x06, Buffer.from('550403', 'hex')), der(0x0c, Buffer.from('localhost')))))
  const validity = der(SEQ, der(0x17, Buffer.from('260101000000Z')), der(0x17, Buffer.from('451231235959Z')))
  const tbs = der(SEQ, der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, Buffer.from([1])), ecdsaSha256, name, validity, name, publicKey.export({ type: 'spki', format: 'der' }))
  const signature = der(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey))
  const body = der(SEQ, tbs, ecdsaSha256, signature).toString('base64').replace(/.{64}/g, '$&\n')
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert: `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n` }
}

let made: { key: string; cert: string } | undefined

/** A 1x1 PNG: what every `.png` address answers. */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex')

export interface LocalTls {
  port: number
  /** Everything that reached the server, from the bare TCP connection up. */
  seen: { tcp: number; requests: number; sockets: number }
  /** WebSockets open right now. */
  held(): number
  close(): void
}

/**
 * Answers every request with text and script that carry `net-ok` (or the page of `pages` named by its path), and accepts
 * every WebSocket. On 127.0.0.1: the names the tests map to this machine are mapped there.
 */
export async function localTls(pages: Record<string, string> = {}): Promise<LocalTls> {
  made ??= certificate()
  const seen = { tcp: 0, requests: 0, sockets: 0 }
  const open = new Set<{ destroy(): void }>()
  const server = createServer(made, (req, res) => {
    seen.requests++
    const page = Object.hasOwn(pages, req.url ?? '') ? pages[req.url!] : undefined
    if (page !== undefined) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page); return }
    if (req.url?.split('?')[0]!.endsWith('.png')) { res.writeHead(200, { 'content-type': 'image/png', 'cross-origin-resource-policy': 'cross-origin' }); res.end(PNG); return }
    res.writeHead(200, { 'content-type': 'text/javascript', 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' })
    res.end("globalThis.__mark = 'net-ok'")
  })
  server.on('connection', c => { seen.tcp++; open.add(c); c.on('close', () => open.delete(c)); c.on('error', () => {}) })
  const upgraded = new Set<{ destroy(): void }>()
  server.on('upgrade', (req, socket) => {
    seen.sockets++
    upgraded.add(socket)
    socket.on('close', () => upgraded.delete(socket))
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.on('error', () => {})
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  })
  await new Promise<void>((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok) })
  return { port: (server.address() as AddressInfo).port, seen, held: () => upgraded.size, close: () => { for (const c of [...open, ...upgraded]) c.destroy(); server.close() } }
}
