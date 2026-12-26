// The record the suites of the verbs and the operations open: today's, or the one that travels when the file that runs them says so
// (ext.issues-*-travels.test.ts put `ISSUES_RECORD=travels` and import the same suites). Same calls, same options, so no suite is
// written twice. What only one of them can answer, because it reads its files, is a test with `todayOnly`.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { idOfPath, TEXT, VISION } from '../../extensions/issues/parts-rules.ts'
import { visionPieces } from '../../extensions/issues/vision-rules.ts'
import { openIssuesStore as openToday, type IssuesStore, type StoreOptions } from '../../extensions/issues/daemon/store.ts'
import { openWorkflows as openTodaysWorkflows, type Workflows } from '../../extensions/issues/daemon/workflows.ts'
import { guarded } from '../../extensions/issues/daemon/secret-guard.ts'
import { openSyncedIssuesStore } from '../../extensions/issues/daemon/synced/store.ts'
import { openSyncedWorkflows } from '../../extensions/issues/daemon/synced/workflows.ts'
import { memoryMachine, type MemoryMachine } from './synced-memory.ts'

export const TRAVELS = process.env.ISSUES_RECORD === 'travels'
/** `test(name, todayOnly, fn)`: it looks at the files of today's record. */
export const todayOnly = { skip: TRAVELS ? 'reads the files of today\'s record' : false }

const machines = new Map<string, { m: MemoryMachine; last: number }>()
/** Opened again over the same home, it is the same folder. */
function of(home: string): { m: MemoryMachine; last: number } {
  let x = machines.get(home)
  if (!x) machines.set(home, x = { m: memoryMachine('machine-a'), last: 0 })
  return x
}

export function openIssuesStore(o: StoreOptions): IssuesStore {
  if (!TRAVELS) return openToday(o)
  const x = of(o.home)
  return guarded(openSyncedIssuesStore({ ...o, synced: x.m.restart(), numbers: { next: () => ++x.last } }))
}

export function openWorkflows(o: Parameters<typeof openTodaysWorkflows>[0]): Workflows {
  return TRAVELS ? openSyncedWorkflows({ ...o, synced: of(o.home).m.synced }) : openTodaysWorkflows(o)
}

/** All that is written of an issue's own properties (`issue`) or of its items, as text, to compare before and after. */
export async function textOnDisk(home: string, id: string, which: 'issue' | 'items'): Promise<string> {
  if (!TRAVELS) return readFile(join(home, 'issues', id, which === 'issue' ? 'ISSUE.md' : 'items.json'), 'utf8')
  const { synced } = of(home).m
  const isItem = (path: string): boolean => /^[a-z]+\d/.test(idOfPath(path) ?? '')
  const files = (await synced.list(`registros/${id}`)).map((f) => f.path.slice(`registros/${id}/`.length)).filter((p) => !p.startsWith('atividade/') && isItem(p) === (which === 'items'))
  return (await Promise.all(files.map(async (p) => `${p}\n${await synced.readText(`registros/${id}/${p}`)}`))).join('\n')
}

/** A part of an issue in the folder that travels, as it is there; one taken out stays, marked `removed`. */
export async function partOf(home: string, id: string, path: string): Promise<Record<string, any>> {
  return JSON.parse(await of(home).m.synced.readText(`registros/${id}/${path}`)) as Record<string, any>
}
/** The paths of what an issue has in one folder of the record that travels (`partes`, `blocos`, `anexos`). */
export async function pathsOf(home: string, id: string, folder: string): Promise<string[]> {
  return (await of(home).m.synced.list(`registros/${id}/${folder}`)).map((f) => f.path.slice(`registros/${id}/`.length))
}
/** The description as the carrying of an older issue puts it there: in the parts it is cut in, with its words as they were. */
export function writeDescription(home: string, id: string, text: string): void {
  const { before, vision, after } = visionPieces(text)
  const put = (path: string, more: object): void => of(home).m.edit(`registros/${id}/${path}`, (part) => JSON.stringify({ ...JSON.parse(part) as object, ...more }))
  put(TEXT, { before, after })
  put(VISION, { text: vision })
}
