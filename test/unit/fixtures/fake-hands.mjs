// A hands for the tests: answers `agents`, `login` and `logout` as the real one writes them (soul-cli 0.2.9), from the plan in
// FAKE_HANDS_PLAN (a JSON file): { "<command>": { out, err, code, wait, hang } }. `err` may be a list of pieces, written apart;
// `wait` names a file: the last piece and the end come only when it exists. Each run adds a line to <plan>.log.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const plan = process.env.FAKE_HANDS_PLAN
const args = process.argv.slice(2)
appendFileSync(`${plan}.log`, JSON.stringify({
  pid: process.pid, args, cwd: process.cwd(), configDir: process.env.HANDS_CONFIG_DIR, noUpdate: process.env.SOUL_CLI_NO_UPDATE,
  report: process.env.HANDS_SESSION_EVENTS, shared: process.env.HANDS_SHARED_FOLDERS,
}) + '\n')
const step = JSON.parse(readFileSync(plan, 'utf8'))[args[0]] ?? { err: 'hands: no plan\n', code: 1 }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pieces = [step.err ?? ''].flat()
const last = pieces.length > 1 ? pieces.pop() : ''
for (const p of pieces) { process.stderr.write(p); await sleep(20) }
while (step.hang || (step.wait && !existsSync(step.wait))) await sleep(20)
process.stderr.write(last)
process.stdout.write(step.out ?? '')
process.exitCode = step.code ?? 0
