// Ratchet: finding links in a text has one place, the link piece (app/shared/linkify.ts over links.ts and text-paths.ts, drawn
// by `ui.links.linkify`). No other source of the app, of an extension or of the remote web may scan a text for links on its own:
// not by calling the detectors (the VS Code parser, the URL, channel, path and speech-address finders), and not by a regex of its
// own that hunts URLs, `@name`, `#name` or `name#N` along a text. An anchored check of one whole value (`/^https?:\/\//`) is not
// detection and is left alone. Comments are left out of the search; third-party bundles (vendor) and builds too.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const ROOTS = ['app', 'extensions', join('remote', 'web')]
const SKIP = new Set(['node_modules', 'dist', 'dist-bench', 'vendor'])
const SOURCE = /\.(ts|mts|js|mjs|cjs)$/

/** The piece itself: where links are found. */
const PIECE = new Set([
  'app/shared/links.ts',
  'app/shared/linkify.ts',
  'app/shared/text-paths.ts',
  'app/shared/vscode-terminal-link-parsing.ts',
  'app/shared/vscode-terminal-link-detector.ts',
])

/** Files that still find links by themselves ("path": the reason). Shrink it; never grow it without a reason. */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  'app/renderer/terminal-links.ts': "the terminal's adapter: xterm's link provider over the piece's finders",
  'app/renderer/monaco-links.ts': "the note editor's adapter: Monaco's link provider over the VS Code parser",
  'app/renderer/note-md-links.ts': "the markdown note editor's adapter: CodeMirror over the piece's finders",
  'app/renderer/channel-links.ts': 'the core door to the channels: `#name` of the channels it serves',
  'extensions/channels/renderer/channel-pane.ts': 'the speech still assembles the finders itself (URL, path, address); adopting ui.links.linkify is a step of its own',
  'extensions/channels/renderer/mentions.ts': "channelSpans keeps the chat's own `#name` rule (it differs from the core's after . / \\ & = ?): pending a decision",
}

const DETECTORS = /(?<![\w.])(?:detectLinks|detectUrlLinks|detectChannelRefs|pathCandidates|speechRefSpans)\s*\(/

/** A regex literal and its flags (crude, over code with comments taken off). */
const REGEX_LITERAL = /(?<![\w)\]$])\/((?:\\.|\[(?:\\.|[^\]\n])*\]|[^/\n[\\])+)\/([dgimsuvy]*)/g

/** What a regex hunting links along a text looks like. */
const SCANS: readonly (readonly [RegExp, string])[] = [
  [/(?:https\?|tether)\)?:\\\/\\\//, 'a URL'],
  [/[@#]\(\[\\p\{L\}/, 'a `@name` or `#name`'],
  [/#\(\[1-9\]/, 'a `name#N`'],
]

const withoutComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{}(),])\/\/[^\n]*/g, '$1')

function detections(src: string): string[] {
  const code = withoutComments(src)
  const out = new Set<string>()
  if (DETECTORS.test(code)) out.add('calls a link finder')
  for (const m of code.matchAll(REGEX_LITERAL)) {
    const [, body, flags] = m
    // Anchored at the start: a check of one whole value, not a hunt along a text.
    if (body!.startsWith('^') || !flags!.includes('g') && !/matchAll|\.exec/.test(code)) continue
    for (const [re, what] of SCANS) if (re.test(body!)) out.add(`its own regex for ${what}`)
  }
  return [...out]
}

function* sources(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP.has(e.name)) yield* sources(join(dir, e.name)) }
    else if (e.isFile() && SOURCE.test(e.name)) yield join(dir, e.name)
  }
}

test('no link detection outside the piece: use ui.links.linkify (or app/shared/linkify.ts)', () => {
  const found = new Map<string, string[]>()
  let read = 0
  for (const root of ROOTS) {
    for (const file of sources(join(ROOT, root))) {
      read++
      const name = relative(ROOT, file).replaceAll('\\', '/')
      if (PIECE.has(name)) continue
      const hits = detections(readFileSync(file, 'utf8'))
      if (hits.length > 0) found.set(name, hits)
    }
  }
  assert.ok(read > 300, `the search saw the sources (${read} files)`)
  const fresh = [...found].filter(([file]) => !(file in EXCEPTIONS)).map(([file, hits]) => `${file}: ${hits.join(', ')}`)
  assert.deepEqual(fresh, [], 'find links with ui.links.linkify (app/renderer/linkify-dom.ts) or app/shared/linkify.ts')
  assert.deepEqual(Object.keys(EXCEPTIONS).filter(f => !found.has(f)), [], 'an exception that finds no link any more: take it off the list')
})

test('the search sees each way of finding links, and not an anchored check', () => {
  for (const bad of [
    'for (const p of detectLinks(text, os)) {}',
    'const u = detectUrlLinks(line)',
    "const URL = /(?:https?|tether):\\/\\/[^\\s]+/gi",
    'const M = /(^|\\s)@([\\p{L}\\p{N}_-]+)/gu',
    'const C = /(^|[^\\p{L}])#([\\p{L}\\p{N}_-]+)/gu',
    'const S = /([\\p{L}\\p{N}]+)#([1-9][0-9]*)/gu',
  ]) assert.notDeepEqual(detections(bad), [], bad)
  for (const good of [
    'if (/^https?:\\/\\//i.test(url)) open(url)',
    'const hex = /^#([0-9a-f]{2})$/i.exec(s)',
    '// detectLinks(text) in a comment',
    'const n = a / b / c',
    "shown = shown.replace(/tether-file:\/\/[^/?#]*\/?/gi, '')",
  ]) assert.deepEqual(detections(good), [], good)
})

// The gesture of a card that opens a target (click opens, Alt peeks, Ctrl peeks large) has one rule: app/shared/card-gesture.ts.
// No other source reads altKey/ctrlKey/metaKey into an `alt:` / `ctrl:` of how to open: ask `cardHow(ev)`.
const HOW_BY_HAND = /\balt\s*:\s*[\w.?]+\.altKey|\bctrl\s*:\s*[\w.?]+\.(?:ctrlKey|metaKey)/

test('no card reads the modifier keys by hand to open a target: use cardHow (app/shared/card-gesture.ts)', () => {
  const found: string[] = []
  for (const root of ROOTS) {
    for (const file of sources(join(ROOT, root))) {
      const name = relative(ROOT, file).replaceAll('\\', '/')
      if (name === 'app/shared/card-gesture.ts') continue
      if (HOW_BY_HAND.test(withoutComments(readFileSync(file, 'utf8')))) found.push(name)
    }
  }
  assert.deepEqual(found, [], 'read the keys of a card click with cardHow(ev)')
  for (const bad of ['open(id, { alt: ev.altKey, ctrl: ev.ctrlKey || ev.metaKey })', 'x({ ctrl: e.metaKey })']) assert.ok(HOW_BY_HAND.test(bad), bad)
  for (const good of ['open(id, cardHow(ev))', 'if (ev.altKey) solo(id)', "{ alt: false, ctrl: false }"]) assert.ok(!HOW_BY_HAND.test(good), good)
})
