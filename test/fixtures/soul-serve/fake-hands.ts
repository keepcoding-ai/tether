// A stand-in for the headless `hands`: opens (or, with -r, reopens) the session on the fake serve, prints the `init` line and
// stays until its stdin closes. A file `init-again` in its folder makes it reopen the session and print another `init`.
import { appendFileSync, existsSync, readFileSync, watch } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const value = (flag: string): string | undefined => { const i = args.indexOf(flag); return i < 0 ? undefined : args[i + 1] }
appendFileSync('hands.jsonl', JSON.stringify({ pid: process.pid, args }) + '\n')
if (existsSync('no-hands')) { process.stderr.write('hands: refused\n'); process.exit(1) }

const origin = value('-H')!
const key = JSON.parse(readFileSync(join(value('--config-dir')!, 'hosts.json'), 'utf8')).hosts[`local:${new URL(origin).port}`].key
let id = value('-r') ?? ''
async function open(): Promise<void> {
  const r = await fetch(`${origin}/fake/hands?resume=${id}`, { headers: { Authorization: `Bearer ${key}` } })
  if (!r.ok) { process.stderr.write('No conversation found\n'); process.exit(1) }
  id = ((await r.json()) as { id: string }).id
  process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: id, model: 'general', permissionMode: 'default', tools: ['HandsRead'] }) + '\n')
}
await open()
watch('.', (_e, name) => { if (name === 'init-again') void open() })
process.stdin.on('end', () => process.exit(1))
process.stdin.resume()
