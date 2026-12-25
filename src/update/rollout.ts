// Staged rollout: the manifest's `rollout` (0 to 100) says which share of the machines is offered the version. Each machine
// has a random id (src/core/machine-id.ts); its hash picks a bucket from 0 to 99 that never changes.
import { createHash } from 'node:crypto'
import { machineId } from '../core/machine-id.ts'

export { machineId, machineIdPath } from '../core/machine-id.ts'

export const rolloutBucket = (id: string): number => createHash('sha256').update(id).digest().readUInt32BE(0) % 100

/** Whether this machine is among those a manifest with `rollout` offers its version to. Absent: all of them. */
export async function inRollout(home: string, rollout: number | undefined): Promise<boolean> {
  if (rollout === undefined || rollout >= 100) return true
  return rolloutBucket(await machineId(home)) < rollout
}
