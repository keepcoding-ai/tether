// Staged rollout: the manifest's `rollout` (0 to 100) says which share of the machines is offered the version. Each machine
// has a random id, made once in <TETHER_HOME>/update/machine-id; its hash picks a bucket from 0 to 99 that never changes.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { errorCode, retryBusy, writeAtomicPatient } from '../exec/atomic-write-async.ts'

export const machineIdPath = (home: string): string => join(home, 'update', 'machine-id')

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export async function machineId(home: string): Promise<string> {
  const path = machineIdPath(home)
  const read = async (): Promise<string | undefined> => {
    try { return (await retryBusy(() => readFile(path, 'utf8'))).trim() } catch (e) {
      if (errorCode(e) === 'ENOENT') return undefined
      throw e
    }
  }
  const found = await read()
  if (found !== undefined && ID.test(found)) return found
  const id = randomUUID()
  await mkdir(dirname(path), { recursive: true })
  if (found !== undefined) await writeAtomicPatient(`${path}.${process.pid}.tmp`, path, id) // left half written
  else {
    try { await writeFile(path, id, { flag: 'wx' }) } catch (e) {
      if (errorCode(e) !== 'EEXIST') throw e
      return (await read()) ?? id
    }
  }
  return id
}

export const rolloutBucket = (id: string): number => createHash('sha256').update(id).digest().readUInt32BE(0) % 100

/** Whether this machine is among those a manifest with `rollout` offers its version to. Absent: all of them. */
export async function inRollout(home: string, rollout: number | undefined): Promise<boolean> {
  if (rollout === undefined || rollout >= 100) return true
  return rolloutBucket(await machineId(home)) < rollout
}
