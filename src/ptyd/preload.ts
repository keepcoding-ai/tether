// Side effects the pane host needs before anything else loads: imported first by src/ptyd/main.ts, so ES module
// evaluation order runs it before node-pty is required (through ../procd/host.ts -> ../daemon/pty.ts).
import { installConoutWorkerLimits } from './conout-worker-limits.ts'

installConoutWorkerLimits()
