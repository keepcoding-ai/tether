// The CLI's source of derived agents (src/agents/derived.ts) for the lazy agent loader (load.ts): <home>/agents.json read
// synchronously, as the CLI reads profiles.json. Imported for the side effect, next to load-sync.ts. Electron main does not
// import it: it reads the file asynchronously and hands the list to syncDerivedAgents.
import { readDerivedAgents } from './derived-sync.ts'
import { setDerivedAgentsSource } from './load.ts'

setDerivedAgentsSource((home) => readDerivedAgents(home).agents)
