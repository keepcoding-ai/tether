// One-shot general test: `npm run test:geral`.
// Runs `npm run check` (typecheck + unit) and a short e2e smoke, in an env with no TETHER_* vars
// (so CLI/tetherd tests never inherit the panel). Prints a per-stage scoreboard; exits non-zero on any failure.
import { spawnSync } from 'node:child_process'

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TETHER_')))
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const e2eFiles = ['smoke', 'proc', 'killall', 'ptyd.survive'].map(n => `test/e2e/${n}.test.ts`)

const stages = [
  ['check (typecheck + unit)', npm, ['run', 'check']],
  ['e2e smoke', process.execPath, ['--test', '--test-concurrency=1', ...e2eFiles]],
]

const board = []
for (const [name, cmd, args] of stages) {
  console.log(`\n=== ${name} ===`)
  const t = Date.now()
  const r = spawnSync(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' && cmd === npm })
  board.push({ name, ok: r.status === 0, secs: Math.round((Date.now() - t) / 1000) })
}

console.log('\n=== placar ===')
for (const b of board) console.log(`${b.ok ? 'PASS' : 'FAIL'}  ${b.name}  (${b.secs}s)`)
process.exit(board.every(b => b.ok) ? 0 : 1)
