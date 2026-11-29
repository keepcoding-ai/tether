// Compares two V8 heap snapshots of the relay (`run.ts --heap-diff`): sums self size and count per constructor or
// node type in each, and prints the rows that grew the most.
//
//   node remote/relay/bench/heap-diff.ts <before.heapsnapshot> <after.heapsnapshot> [--top 20] [--names Peer,Map]
//   node remote/relay/bench/heap-diff.ts --retainers <snapshot.heapsnapshot> "Peer (object)"
//
// Objects and closures are keyed by constructor or function name; strings, numbers and the like by their type alone
// (their "name" is their content); every other V8 node type by type and name.
import { readFileSync } from 'node:fs'

interface HeapSnapshot {
  snapshot: { meta: { node_fields: string[]; node_types: (string | string[])[] } }
  nodes: number[]
  strings: string[]
}

interface Row { size: number; count: number }

const BY_TYPE_ONLY = new Set(['string', 'concatenated string', 'sliced string', 'number', 'bigint', 'symbol', 'heap number'])

function keyOf(type: string, name: string): string {
  if (type === 'object' || type === 'closure' || type === 'native') return `${name} (${type})`
  if (BY_TYPE_ONLY.has(type)) return `(${type})`
  return `(${type}) ${name.length > 60 ? `${name.slice(0, 60)}…` : name}`
}

function aggregate(path: string): { rows: Map<string, Row>; total: Row } {
  const s = JSON.parse(readFileSync(path, 'utf8')) as HeapSnapshot
  const fields = s.snapshot.meta.node_fields
  const width = fields.length
  const iType = fields.indexOf('type')
  const iName = fields.indexOf('name')
  const iSize = fields.indexOf('self_size')
  const types = s.snapshot.meta.node_types[iType]
  if (iType < 0 || iName < 0 || iSize < 0 || !Array.isArray(types)) throw new Error(`${path}: formato de retrato desconhecido`)
  const rows = new Map<string, Row>()
  const total: Row = { size: 0, count: 0 }
  const nodes = s.nodes
  for (let i = 0; i < nodes.length; i += width) {
    const key = keyOf(types[nodes[i + iType]!] ?? '?', s.strings[nodes[i + iName]!] ?? '')
    const size = nodes[i + iSize]!
    const row = rows.get(key)
    if (row) { row.size += size; row.count++ } else rows.set(key, { size, count: 1 })
    total.size += size
    total.count++
  }
  return { rows, total }
}

/**
 * Who holds the objects keyed `key` in one snapshot: count per retainer (its key and the edge name). Answers "what
 * keeps these alive" for a row that grew; weak edges are left out, since they keep nothing.
 */
function retainers(path: string, key: string): Map<string, number> {
  const s = JSON.parse(readFileSync(path, 'utf8')) as HeapSnapshot & {
    edges: number[]
    snapshot: { meta: { edge_fields: string[]; edge_types: (string | string[])[] } }
  }
  const nf = s.snapshot.meta.node_fields
  const ef = s.snapshot.meta.edge_fields
  const nTypes = s.snapshot.meta.node_types[nf.indexOf('type')] as string[]
  const eTypes = s.snapshot.meta.edge_types[ef.indexOf('type')] as string[]
  const iType = nf.indexOf('type')
  const iName = nf.indexOf('name')
  const iEdges = nf.indexOf('edge_count')
  const eType = ef.indexOf('type')
  const eName = ef.indexOf('name_or_index')
  const eTo = ef.indexOf('to_node')
  const nodeKey = (i: number): string => keyOf(nTypes[s.nodes[i + iType]!] ?? '?', s.strings[s.nodes[i + iName]!] ?? '')
  const out = new Map<string, number>()
  let edge = 0
  for (let i = 0; i < s.nodes.length; i += nf.length) {
    const count = s.nodes[i + iEdges]!
    for (let k = 0; k < count; k++, edge += ef.length) {
      const to = s.edges[edge + eTo]!
      if (nodeKey(to) !== key) continue
      const type = eTypes[s.edges[edge + eType]!] ?? '?'
      if (type === 'weak') continue
      const raw = s.edges[edge + eName]!
      const name = type === 'element' || type === 'hidden' ? `[${type}]` : (s.strings[raw] ?? String(raw))
      const r = `${nodeKey(i)} .${name}`
      out.set(r, (out.get(r) ?? 0) + 1)
    }
  }
  return out
}

function main(argv: readonly string[]): void {
  const held = argv.indexOf('--retainers')
  if (held >= 0) {
    const [file, key] = [argv[held + 1], argv[held + 2]]
    if (!file || !key) throw new Error('uso: heap-diff.ts --retainers <retrato.heapsnapshot> "<chave, ex.: Peer (object)>"')
    const rows = [...retainers(file, key)].sort((a, b) => b[1] - a[1]).slice(0, 20)
    process.stdout.write(`quem segura ${key}:\n`)
    for (const [r, n] of rows) process.stdout.write(`${String(n).padStart(8)}  ${r}\n`)
    return
  }
  const files = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1]?.startsWith('--')))
  const flag = (name: string): string | undefined => { const i = argv.indexOf(`--${name}`); return i < 0 ? undefined : argv[i + 1] }
  if (files.length !== 2) throw new Error('uso: heap-diff.ts <antes.heapsnapshot> <depois.heapsnapshot> [--top 20] [--names A,B]')
  const top = Number(flag('top') ?? 20)
  const names = flag('names')?.split(',').map(s => s.trim()).filter(Boolean)
  const a = aggregate(files[0]!)
  const b = aggregate(files[1]!)
  const keys = new Set([...a.rows.keys(), ...b.rows.keys()])
  const diff = [...keys].map(k => {
    const x = a.rows.get(k) ?? { size: 0, count: 0 }
    const y = b.rows.get(k) ?? { size: 0, count: 0 }
    return { key: k, dSize: y.size - x.size, dCount: y.count - x.count, before: x, after: y }
  })
  const pick = names
    ? diff.filter(d => names.some(n => d.key === n || d.key.startsWith(`${n} (`)))
    : diff.sort((p, q) => q.dSize - p.dSize).slice(0, top)
  const kib = (n: number): string => (n / 1024).toFixed(1)
  const pad = (s: string, n: number): string => s.padStart(n)
  process.stdout.write(`heap: ${kib(a.total.size)} KiB em ${a.total.count} nós → ${kib(b.total.size)} KiB em ${b.total.count} nós ` +
    `(${kib(b.total.size - a.total.size)} KiB, ${b.total.count - a.total.count} nós)\n\n`)
  process.stdout.write(`${pad('Δ KiB', 10)} ${pad('Δ nós', 9)} ${pad('KiB antes', 11)} ${pad('KiB depois', 11)} ${pad('nós antes', 10)} ${pad('nós depois', 10)}  construtor / tipo\n`)
  for (const d of pick) {
    process.stdout.write(`${pad(kib(d.dSize), 10)} ${pad(String(d.dCount), 9)} ${pad(kib(d.before.size), 11)} ${pad(kib(d.after.size), 11)} ` +
      `${pad(String(d.before.count), 10)} ${pad(String(d.after.count), 10)}  ${d.key}\n`)
  }
}

main(process.argv.slice(2))
