// File and folder paths written in a speech: the rule lives in the core now (app/shared/text-paths.ts, used by linkify.ts on
// every surface). This thin re-export keeps the importers of the old place working.
export {
  cachedPathResolver,
  candidateOnDisk,
  isAbsoluteCandidate,
  MAX_PATHS_PER_SPEECH,
  pathCandidates,
  pathTarget,
  type PathCandidate,
  type PathHit,
} from '../../../app/shared/text-paths.ts'
