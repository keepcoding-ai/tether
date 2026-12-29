// Test soul of `--show --hidden`: stands in for chat-talk-158/show-soul.mjs with no model (same arguments, same lines of JSON).
// It wraps the sould's made-up-soul.mjs, taken from the checkout at SOULD below, an absolute path of this machine.
//
//   node test/flights/chat-rule.ts --show [--hidden] --soul-up test/flights/fake-soul-up.mjs
// FAKE_SOUL_UP=news  after `ready`, every 10 s: {left:70}, {stall:3.4}, {left:0}
// FAKE_SOUL_UP=die   20 s after `ready`: {why} and it leaves
// FAKE_SOUL_UP=busy  {why} at the hour of the copy
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { crc32, deflateSync } from 'node:zlib'

const SOULD = 'C:/atrium/.tmp/wt/sould-chat-rule'
const { values: args } = parseArgs({ options: { endpoint: { type: 'string' }, key: { type: 'string' }, 'tether-id': { type: 'string' }, out: { type: 'string' }, 'max-calls': { type: 'string' }, minutes: { type: 'string' } } })
const mode = process.env.FAKE_SOUL_UP ?? ''
const out = resolve(args.out), work = join(out, 'soul'), files = join(out, 'files')
process.stdout.on('error', () => {})
const emit = line => process.stdout.write(`${JSON.stringify(line)}\n`)

let child, isLeaving = false
/** Ends the made-up soul (it hears no gentle signal on Windows) and leaves. */
async function leave(code, why) {
  if (isLeaving) return
  isLeaving = true
  if (child && child.exitCode === null && child.signalCode === null) {
    const gone = new Promise(done => child.once('exit', done))
    child.kill()
    await gone
  }
  if (why) emit({ why })
  process.stdout.write('', () => process.exit(code))
}

function png() {
  const w = 300, h = 180, raw = Buffer.alloc(h * (1 + w * 3))
  const colors = [[220, 40, 40], [40, 170, 60], [40, 90, 220]]
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(colors[Math.floor(x / 100)], y * (1 + w * 3) + 1 + x * 3)
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), b = Buffer.alloc(body.length + 8)
    b.writeUInt32BE(data.length, 0); body.copy(b, 4); b.writeUInt32BE(crc32(body), body.length + 4)
    return b
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 2], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
function pdf() {
  const stream = 'BT /F1 18 Tf 40 700 Td (O numero da encomenda e 12345.) Tj ET'
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`]
  let body = '%PDF-1.4\n'
  const offsets = objects.map((o, i) => { const at = body.length; body += `${i + 1} 0 obj\n${o}\nendobj\n`; return at })
  const xref = body.length
  return `${body}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
}

function go() {
  child = spawn(process.execPath, [join(SOULD, 'tests/agents/made-up-soul.mjs'), '--endpoint', args.endpoint, '--key', args.key, '--id', args['tether-id'], '--work', work, '--think', '1500', '--name', 'Prova', '--obey'],
    { cwd: SOULD, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let text = '', isReady = false
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => {
    appendFileSync(join(out, 'made-up.log'), chunk)
    if (isReady) return
    text += chunk
    if (/ up as /.test(text)) { isReady = true; emit({ ready: true }); void news() }
  })
  child.on('error', () => void leave(1, 'O soul não conseguiu subir.'))
  child.on('exit', () => void leave(1, isReady ? 'O soul parou sozinho no meio da prova.' : 'O soul não conseguiu subir.'))
}
async function news() {
  if (mode === 'news') for (const line of [{ left: 70 }, { stall: 3.4 }, { left: 0 }]) { await sleep(10_000); if (!isLeaving) emit(line) }
  if (mode === 'die') { await sleep(20_000); await leave(1, 'O soul parou sozinho no meio da prova.') }
}

if (mode === 'busy') await leave(1, 'O soul de origem está ocupado agora (1 em andamento, 0 na fila); tente de novo daqui a pouco.')
else {
  mkdirSync(work, { recursive: true })
  mkdirSync(files, { recursive: true })
  const id = randomUUID()
  writeFileSync(join(work, 'identity-id'), id)
  writeFileSync(join(files, 'foto.png'), png())
  writeFileSync(join(files, 'documento.pdf'), pdf())
  const input = createInterface({ input: process.stdin })
  input.on('line', line => { if (line.trim() === 'go' && !child) go() })
  input.on('close', () => void leave(0))
  setTimeout(() => void leave(0), Number(args.minutes ?? 180) * 60_000).unref()
  emit({ soul: { id, name: 'Prova' }, files })
}
