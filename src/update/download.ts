// Downloads a manifest asset to <root>/staging/<v>.part. An interrupted download keeps the .part and the next call asks for the
// rest (Range); the size and SHA-256 of the signed manifest decide whether the file is the asset.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, stat } from 'node:fs/promises'
import { errorCode } from '../exec/atomic-write-async.ts'
import { moveAside, partPath, stagingDir } from './layout.ts'
import type { Asset } from './manifest.ts'

/** How long the server may send nothing before the download is given up (and resumed by the next call). */
export const IDLE_TIMEOUT_MS = 60_000

export type DownloadErrorCode = 'network' | 'http' | 'timeout' | 'hash'

export class DownloadError extends Error {
  readonly code: DownloadErrorCode
  constructor(code: DownloadErrorCode, message: string) {
    super(message)
    this.name = 'DownloadError'
    this.code = code
  }
}

export interface DownloadOptions {
  root: string
  version: string
  asset: Asset
  fetch?: typeof globalThis.fetch
  idleMs?: number
}

/** Bytes of the file at `path`; undefined when there is none. */
export async function sizeOf(path: string): Promise<number | undefined> {
  try { return (await stat(path)).size } catch (e) {
    if (errorCode(e) === 'ENOENT') return undefined
    throw e
  }
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * The verified .part of the asset. A file of the wrong size or hash is set aside and downloaded once more, from the start;
 * a second one is an error. The caller holds the update lock.
 */
export async function downloadAsset(options: DownloadOptions): Promise<string> {
  const { root, version, asset } = options
  const part = partPath(root, version)
  await mkdir(stagingDir(root), { recursive: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    if (await fill(part, options) && await sha256Of(part) === asset.sha256.toLowerCase()) return part
    await moveAside(root, part)
  }
  throw new DownloadError('hash', `o arquivo ${asset.name} não confere com o manifesto (tamanho ou SHA-256), mesmo depois de baixar de novo`)
}

/**
 * Completes the .part up to the asset's size. False: what is on disk, or what the server has, cannot be the asset.
 * An interruption throws and leaves the .part.
 */
async function fill(part: string, { asset, fetch = globalThis.fetch, idleMs = IDLE_TIMEOUT_MS }: DownloadOptions): Promise<boolean> {
  const onDisk = await sizeOf(part)
  if (onDisk !== undefined && onDisk >= asset.size) return onDisk === asset.size
  let have = onDisk ?? 0
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => abort.abort(), idleMs)
  }
  try {
    arm()
    const headers: Record<string, string> = { 'accept-encoding': 'identity' }
    if (have > 0) headers.range = `bytes=${have}-`
    const response = await fetch(asset.url, { signal: abort.signal, headers })
    if (response.status === 416 && have > 0) return false
    if (!response.ok) throw new DownloadError('http', `o download respondeu HTTP ${response.status}`)
    if (response.status === 206) {
      const range = /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(response.headers.get('content-range') ?? '')
      if (!range || Number(range[1]) !== have || (range[2] !== '*' && Number(range[2]) !== asset.size)) return false
    } else {
      have = 0 // the server ignored the range: the whole file again
      const length = response.headers.get('content-length')
      if (length !== null && Number(length) !== asset.size) return false
    }
    const file = await open(part, have > 0 ? 'a' : 'w')
    try {
      for await (const chunk of response.body ?? []) {
        arm()
        have += chunk.byteLength
        if (have > asset.size) return false
        await file.writeFile(chunk)
      }
    } finally { await file.close() }
    if (have < asset.size) throw new DownloadError('network', `o download parou em ${have} de ${asset.size} bytes; ele continua de onde parou`)
    return true
  } catch (e) {
    if (e instanceof DownloadError) throw e
    if (abort.signal.aborted) throw new DownloadError('timeout', `o download ficou ${idleMs / 1000} s sem receber nada; ele continua de onde parou`)
    if ((e as { syscall?: unknown }).syscall !== undefined) throw e // the disk, not the network
    throw new DownloadError('network', `o download foi interrompido (${(e as Error).message}); ele continua de onde parou`)
  } finally {
    clearTimeout(timer)
    abort.abort() // drops a body left unread
  }
}
