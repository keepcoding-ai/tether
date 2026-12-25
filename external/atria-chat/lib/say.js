// @ts-check
// One turn with the being: a POST whose answer is an SSE stream.
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { StringDecoder } from 'node:string_decoder'

/**
 * Feeds on raw chunks, calls back once per event.
 * @param {(event: string, payload: any) => void} onEvent
 */
export function sseReader(onEvent) {
  const decoder = new StringDecoder('utf8')
  let buffer = ''
  /** @param {string} block */
  const handle = block => {
    let event = 'message'
    const data = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    if (!data.length) return
    let payload
    try { payload = JSON.parse(data.join('\n')) } catch { payload = { text: data.join('\n') } }
    onEvent(event, payload ?? {})
  }
  return (/** @type {Buffer} */ chunk) => {
    buffer = (buffer + decoder.write(chunk)).replace(/\r\n/g, '\n')
    let end
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      handle(block)
    }
  }
}

/** @param {import('node:http').IncomingMessage} res */
async function failure(res) {
  const chunks = []
  let size = 0
  for await (const chunk of res) {
    chunks.push(chunk)
    if ((size += chunk.length) > 2000) break
  }
  const body = Buffer.concat(chunks).toString('utf8').trim().slice(0, 500)
  return new Error(`O sould recusou a mensagem (HTTP ${res.statusCode})${body ? `: ${body}` : ''}`)
}

/**
 * Resolves with what "done" carried. node:http has no idle timeout: a queued turn may stay silent for many minutes.
 * @param {{ url: string, text: string, sessionId?: string, signal?: AbortSignal, onDelta(text: string): void }} turn
 * @returns {Promise<{ sessionId?: unknown }>}
 */
export async function say({ url, text, sessionId, signal, onDelta }) {
  const target = new URL(`${url}/beings/atria/say`)
  const data = JSON.stringify({ text, sessionId })
  const request = target.protocol === 'https:' ? httpsRequest : httpRequest
  /** @type {import('node:http').IncomingMessage} */
  const res = await new Promise((resolve, reject) => {
    const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }
    const req = request(target, { method: 'POST', headers, signal, agent: false }, resolve)
    req.on('error', (/** @type {NodeJS.ErrnoException} */ err) => reject(new Error(`Não consegui falar com o sould em ${url} (${err.code || err.message})`)))
    req.end(data)
  })
  const status = res.statusCode ?? 0
  if (status < 200 || status >= 300) throw await failure(res)

  /** @type {{ sessionId?: unknown } | undefined} */
  let finished
  /** @type {Error | undefined} */
  let failed
  const read = sseReader((event, payload) => {
    if (finished || failed) return
    if (event === 'delta' && typeof payload.text === 'string') onDelta(payload.text)
    else if (event === 'done') finished = payload
    else if (event === 'error') failed = new Error(String(payload.message || 'A resposta falhou.'))
  })
  try {
    for await (const chunk of res) {
      read(chunk)
      if (finished || failed) break
    }
  } catch (err) {
    throw new Error(`A conexão com o sould caiu no meio da resposta (${/** @type {Error} */ (err).message})`)
  }
  if (failed) throw failed
  if (!finished) throw new Error('A resposta terminou antes do fim.')
  return finished
}
