// One code path for the screen and the agents: the boards' requests (daemon/requests.ts) and verbs (daemon/verbs.ts) both go
// through daemon/ops.ts, and neither touches the store's writes itself. The agents' verbs add no `open` (tetherd cannot open a
// pane), and the skill `board` ships and names the four verbs, the focus command and the three pads.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const read = (...p: string[]): string => readFileSync(join(ROOT, ...p), 'utf8')
const requests = read('extensions', 'boards', 'daemon', 'requests.ts')
const verbs = read('extensions', 'boards', 'daemon', 'verbs.ts')
const ops = read('extensions', 'boards', 'daemon', 'ops.ts')

test('requests and verbs both import ops.ts and neither calls the store\'s writes', () => {
  for (const [name, src] of [['requests', requests], ['verbs', verbs]] as const) {
    assert.match(src, /from '\.\/ops\.ts'/, name)
    assert.doesNotMatch(src, /\.store\.(create|set|remove)\(/, `${name} writes the store itself`)
  }
  assert.match(ops, /store\.create\(/)
  assert.match(ops, /store\.set\(/)
  assert.match(ops, /store\.remove\(/)
})

test('the screen\'s record operations and the verbs use the same ones: create, list, read, set', () => {
  for (const op of ['createBoard', 'listBoards', 'readBoardRecord', 'setBoard']) {
    assert.match(requests, new RegExp(`\\b${op}\\b`), `requests ${op}`)
    assert.match(verbs, new RegExp(`\\b${op}\\b`), `verbs ${op}`)
  }
})

test('the daemon registers the verbs next to the requests; there is no open verb', () => {
  const daemon = read('extensions', 'boards', 'daemon.ts')
  assert.match(daemon, /registerBoardVerbs\(api, ready\)/)
  assert.doesNotMatch(verbs, /name: 'open'/)
  assert.doesNotMatch(verbs, /name: 'remove'/)
})

test('the skill board ships, belongs to the boards extension, and names the four verbs, the focus command and the pads', () => {
  const text = read('extensions', 'skills', 'library', 'board', 'SKILL.md')
  assert.match(text, /^---\nname: board\nextension: boards\n/)
  for (const v of ['boards_create', 'boards_list', 'boards_read', 'boards_set']) assert.ok(text.includes(v), v)
  assert.match(text, /node "\$TETHER_CLI" focus tether:\/\/board\/\S+ --pad desk/)
  for (const pad of ['desk', 'panel', 'global']) assert.ok(text.includes(`--pad ${pad}`), pad)
  assert.match(text, /quadro/i)
  assert.match(text, /kanban/i)
})
