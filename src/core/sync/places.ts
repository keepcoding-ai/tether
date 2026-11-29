// Places: how a folder travels between machines (the pure rules are in places-core.ts, re-exported here). This half reads and
// writes the machine-local map <tetherHome>/places.json with the synchronous fs, so only the CLI and Electron main import it;
// the tetherd loop imports places-core.ts and reads the file through its own io.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parsePlaceMap, PLACES_FILE, stringifyPlaceMap, type PlaceMap } from './places-core.ts'

export * from './places-core.ts'

/** The machine-local file: not synced, since its folders only mean something here. */
export function placesPath(home: string): string {
  return join(home, PLACES_FILE) // a disk path of this machine, so the host's own join is the right one
}

export function readPlaceMap(home: string): PlaceMap {
  try {
    return parsePlaceMap(readFileSync(placesPath(home), 'utf8'))
  } catch {
    return {}
  }
}

export function writePlaceMap(home: string, map: PlaceMap): void {
  const file = placesPath(home)
  mkdirSync(home, { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, stringifyPlaceMap(map))
  renameSync(tmp, file)
}
