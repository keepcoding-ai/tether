// The random id of this machine (this home), made once in <TETHER_HOME>/update/machine-id and never sent by the sync. The folder
// is the updater's, who asked for it first (src/update/rollout.ts); the extensions read the same one (api.synced.machine).
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { errorCode, retryBusy, writeAtomicPatient } from '../exec/atomic-write-async.ts'

export const machineIdPath = (home: string): string => join(home, 'update', 'machine-id')

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** How long a file without a whole id may still be another process writing it (the app and tetherd ask at the same start). */
const SETTLE_MS = 300

export async function machineId(home: string): Promise<string> {
  const path = machineIdPath(home)
  const read = async (): Promise<string | undefined> => {
    try { return (await retryBusy(() => readFile(path, 'utf8'))).trim() } catch (e) {
      if (errorCode(e) === 'ENOENT') return undefined
      throw e
    }
  }
  const settled = async (): Promise<string | undefined> => {
    let found = await read()
    for (let waited = 0; found !== undefined && !ID.test(found) && waited < SETTLE_MS; waited += 50) {
      await new Promise((r) => setTimeout(r, 50))
      found = await read()
    }
    return found
  }
  const id = randomUUID()
  let found = await settled()
  if (found === undefined) {
    await mkdir(dirname(path), { recursive: true })
    try { await writeFile(path, id, { flag: 'wx' }); return id } catch (e) {
      if (errorCode(e) !== 'EEXIST') throw e
    }
    found = await settled()
  }
  if (found !== undefined && ID.test(found)) return found
  await writeAtomicPatient(`${path}.${process.pid}.tmp`, path, id) // left half written
  return id
}
