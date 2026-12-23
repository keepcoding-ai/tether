// A hands for the tests: answers `agents`, `login` and `logout` as the real one writes them (soul-cli 0.2.9), from the plan in
// FAKE_HANDS_PLAN (a JSON file): { "<command>": { out, err, code, wait, hang } }. `err` may be a list of pieces, written apart;
// `wait` names a file: the last piece and the end come only when it exists. With no command and an agent (`-H <address>
// -a <id>`) it is a conversation: it reports its start, writes the arguments it got, one per line, and stays. Each run adds a line to <plan>.log.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const plan = process.env.FAKE_HANDS_PLAN
const args = process.argv.slice(2)
appendFileSync(`${plan}.log`, JSON.stringify({
  pid: process.pid, args, cwd: process.cwd(), configDir: process.env.HANDS_CONFIG_DIR, noUpdate: process.env.SOUL_CLI_NO_UPDATE,
  report: process.env.HANDS_SESSION_EVENTS, shared: process.env.HANDS_SHARED_FOLDERS,
}) + '\n')
const talking = !['agents', 'login', 'logout'].includes(args[0]) && args.includes('-a')
if (talking) {
  const report = process.env.HANDS_SESSION_EVENTS
  const sessionId = `fake-hands-${process.pid}`
  if (report) appendFileSync(report, JSON.stringify({ v: 1, ts: new Date().toISOString(), slotId: process.env.HANDS_SLOT_ID, agent: 'hands', kind: 'start', source: 'startup', sessionId, title: 'fake hands', cwd: process.cwd(), resume: { cwd: process.cwd(), args: ['-r', sessionId] } }) + '\n')
  process.stdout.write(`HANDS-FAKE TALK\r\n${args.map((a) => `arg: ${a}\r\n`).join('')}`)
  process.stdin.resume()
  await new Promise(() => { setInterval(() => {}, 1000) })
}
const step = JSON.parse(readFileSync(plan, 'utf8'))[args[0]] ?? { err: 'hands: no plan\n', code: 1 }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pieces = [step.err ?? ''].flat()
const last = pieces.length > 1 ? pieces.pop() : ''
for (const p of pieces) { process.stderr.write(p); await sleep(20) }
while (step.hang || (step.wait && !existsSync(step.wait))) await sleep(20)
process.stderr.write(last)
process.stdout.write(step.out ?? '')
process.exitCode = step.code ?? 0
