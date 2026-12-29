// `npm run ext-api:types`: the types of the extension API for who writes an extension with only the installed tether, in one file
// (OUT). From ROOTS it follows every type of the house they reach, through imports and re-exports, with TypeScript's parser alone
// (no type checker), and copies each declaration with its comments. What an extension from outside cannot use is left out (OMIT,
// KEEP), and the types of packages become the short declarations of EXTERNALS. A type that is not found, a form this file does
// not know or a name that would stand for two types is an error.
//
// The file carries a digest of its surface: the tokens of the declarations, without comments. A surface that changed under the
// same EXTENSION_API (app/shared/ext-manifest.ts) is refused, here and by test/unit/ext.api-types.test.ts.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { EXTENSION_API } from '../app/shared/ext-manifest.ts'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
export const OUT = 'extensions/skills/library/tether-dev/references/api/tether-ext.d.ts'
const COMMAND = 'npm run ext-api:types'

const ROOTS = [
  ['extensions/types.ts', 'ExtensionManifest'],
  ['app/renderer/ext-api.ts', 'TetherUi'],
  ['app/main/ext-api.ts', 'TetherMain'],
  ['src/daemon/ext-api.ts', 'TetherDaemon'],
]

const PRODUCT = 'only the tether\'s own extensions'
const IN_MANIFEST = 'a function, and manifest.json is data: the tether makes its own from the names above'
/** Members left out, by declaration: the path of each and why, which stays in its place as a comment (nothing for 'internal'). */
const OMIT = {
  'extensions/types.ts#ExtensionManifest': { devOnly: PRODUCT, retired: PRODUCT, daemonWhen: PRODUCT, live: PRODUCT, 'contributes.migrations': PRODUCT },
  'extensions/types.ts#PadContribution': { shortTitle: PRODUCT },
  'extensions/types.ts#PaneTypeContribution': { owns: IN_MANIFEST, optionsOf: IN_MANIFEST, fileOfParams: IN_MANIFEST, showsOfParams: IN_MANIFEST },
  'app/renderer/ext-api.ts#TetherUi': { 'agents.register': 'it describes an agent engine, which only the tether\'s own extensions register' },
  'src/daemon/ext-api.ts#TetherDaemon': { 'agents.register': PRODUCT, doctor: PRODUCT, traces: PRODUCT, mcpSwap: 'internal' },
  'src/daemon/protocol.ts#SlotState': { lostMcp: 'internal' },
  'src/daemon/door/types.ts#DoorApi': { users: 'internal' },
  'src/daemon/door/types.ts#DoorAgentDesks': { actOn: 'internal', commanderOf: 'internal' },
  'src/core/event.ts#SlotMeta': { usedByAgents: 'internal' },
  'src/daemon/procs.ts#ProcCard': { recipeBy: 'internal' },
  'src/agents/registry.ts#AgentContribution': {
    adapter: 'internal', attention: 'internal', defaultProfiles: 'internal', skills: 'internal', channelConfirm: 'internal', rondaPlan: 'internal',
  },
}
/**
 * Unions of messages cut down to what an extension is answered: the variants, by their `t`, and the members that stay. tetherd's
 * answers to the app's own requests are not part of the API.
 */
const KEEP = {
  'src/daemon/protocol.ts#Reply': {
    variants: ['ok', 'error'],
    members: ['t', 'id', 'procs', 'proc', 'events', 'ports', 'memory', 'note', 'problems', 'resources', 'names', 'released', 'code', 'message'],
  },
}

/** What the API uses of the packages, by what an extension meets of it. A `[member: string]: any` says the real object has more. */
const EXTERNALS = {
  'dockview-core': {
    AddPanelOptions: `
/** dockview's options of a new pane (the common ones). */
export interface AddPanelOptions {
  id: string
  /** The \`component\` and \`tabComponent\` its pane type declares. */
  component: string
  tabComponent?: string
  title?: string
  params?: Record<string, any>
  renderer?: 'onlyWhenVisible' | 'always'
  /** Added without coming to the front. */
  inactive?: boolean
  position?: { direction?: 'left' | 'right' | 'above' | 'below' | 'within'; referencePanel?: string | IDockviewPanel; index?: number }
}`,
    IDockviewPanel: `
/** A live pane as dockview holds it (the common members). */
export interface IDockviewPanel {
  readonly id: string
  readonly title: string | undefined
  readonly params: Record<string, any> | undefined
  readonly api: PanePanelApi
  setTitle(title: string): void
  [member: string]: any
}`,
    IContentRenderer: `
/** The content of a pane: what \`PaneType.create\` answers. */
export interface IContentRenderer {
  readonly element: HTMLElement
  /** Called once, right after \`create\`: the pane's id is \`parameters.api.id\`. */
  init(parameters: PaneInitParameters): void
  onShow?(): void
  onHide?(): void
  update?(event: { params: Record<string, any> }): void
  layout?(width: number, height: number): void
  focus?(): void
  dispose?(): void
}`,
    '': `
/** dockview's api of one pane (the common members). */
export interface PanePanelApi {
  readonly id: string
  readonly isActive: boolean
  readonly isVisible: boolean
  setTitle(title: string): void
  setActive(): void
  updateParameters(params: Record<string, any>): void
  close(): void
  [member: string]: any
}

/** What \`IContentRenderer.init\` gets (the common members). */
export interface PaneInitParameters {
  readonly title: string
  readonly params: Record<string, any>
  readonly api: PanePanelApi
  [member: string]: any
}`,
  },
  electron: {
    BrowserWindow: `
/** Electron's BrowserWindow (the common members; the rest is in Electron's documentation). */
export interface BrowserWindow {
  readonly webContents: WebContents
  isDestroyed(): boolean
  isVisible(): boolean
  isFocused(): boolean
  show(): void
  focus(): void
  [member: string]: any
}`,
    WebContents: `
/** Electron's WebContents (the common members; the rest is in Electron's documentation). */
export interface WebContents {
  readonly id: number
  loadURL(url: string, options?: Record<string, any>): Promise<void>
  getURL(): string
  getTitle(): string
  isDestroyed(): boolean
  on(event: string, listener: (...args: any[]) => void): any
  once(event: string, listener: (...args: any[]) => void): any
  off(event: string, listener: (...args: any[]) => void): any
  executeJavaScript(code: string, userGesture?: boolean): Promise<any>
  [member: string]: any
}`,
    NativeImage: `
/** Electron's NativeImage (the common members; the rest is in Electron's documentation). */
export interface NativeImage {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  toDataURL(): string
  toPNG(): Uint8Array
  [member: string]: any
}`,
  },
}
/** What a declaration of EXTERNALS needs of its package besides itself. */
const EXTERNAL_NEEDS = { 'dockview-core': ['', 'IDockviewPanel'], electron: ['WebContents'] }

/** The types of JavaScript and of the page the API may name. */
const GLOBALS = new Set([
  'Array', 'Awaited', 'Date', 'Error', 'Exclude', 'Extract', 'Iterable', 'Map', 'NonNullable', 'Omit', 'Parameters', 'Partial', 'Pick', 'Promise', 'Readonly',
  'ReadonlyArray', 'ReadonlyMap', 'ReadonlySet', 'Record', 'Required', 'ReturnType', 'Set', 'Uint8Array',
  'Blob', 'DocumentFragment', 'DragEvent', 'Element', 'File', 'HTMLAnchorElement', 'HTMLButtonElement', 'HTMLElement', 'HTMLUListElement', 'KeyboardEvent',
  'MouseEvent', 'Node', 'SVGSVGElement',
])

/** What no file of the skill may say: names of the author's own tree. */
const FORBIDDEN = /\bmind\/|\.systems\/|atrium|core-ui/i
/** An agent's name in the examples of the comments. */
const EXAMPLE_NAMES = [[/\bAtrium\b/g, 'Ana']]

/** A source file of the tether, as a comment names it: with its folder ('app/shared/links.ts', 'door/keys.ts') or alone ('icons.ts'). */
const PLACE = String.raw`(?:(?:[\w<>-]+\/)+[\w.-]+\.(?:ts|mjs|css)|[\w-]+(?:\.[\w-]+)*\.(?:ts|mjs))\b`
/** The space between two words of a comment, a new line and its `*` included. */
const GAP = String.raw`(?:\s|\n[ \t]*\*(?!\/))`
/**
 * The comments speak to who has only the installed tether, so none sends the reader to a source file. What a sentence said through
 * one is said through the API here; a parenthesis that only names places goes by ONLY_PLACES. Whatever is left is an error (HOUSE).
 */
const REWORDS = [
  [/\b([Aa]n|[Aa] Phosphor) icon name of app\/renderer\/icons\.ts/g, '$1 icon name (`IconName`)'],
  [/ of icons\.ts \(IconName\)\. Not imported:.*?(?=\s*\*\/)/gs, ' (`IconName`)'],
  [/\(an IconName of icons\.ts\)/g, '(an `IconName`)'],
  [/\(emblem-rules\.ts `Emblem`, /g, '('],
  [/ The pure rule is app\/shared\/linkify\.ts\./g, ''],
  [/ See link-bits\.ts\./g, ''],
  [/: src\/daemon\/proc-problems\.ts\)/g, ')'],
  [/: userDir\(\) of src\/core\/paths\.ts/g, ''],
  [/^\/\*\* app\/dist \(/g, '/** The folder of the app\'s own built files ('],
  [/\(agent door, door\/types\.ts\)/g, '(the agent door)'],
  [/\(app\/shared\/agent-info\.ts slotTitle: /g, '('],
  [/\(extensions\/types\.ts RemoteUse\)/g, '(`RemoteUse`)'],
  [new RegExp(String.raw`[,;] ${PLACE}(?: \x60?\w+\x60?)?\)`, 'g'), ')'],
  [/as main\.ts finds it/g, 'as the window finds it'],
  [/What an extension declares: `extensions\/<id>\/ipc\.ts` exports one, both sides import it\./g, 'The channels between the window half and the app half of an extension: one type, that both halves name.'],
  [/\(app\/renderer\/link-kinds\.ts registerLinkKind\('effort', …\)\)/g, '(`links.registerKind(\'effort\', …)`)'],
  [/ \(RR\d+ [A-Z]-\d+\)/g, ''],
  [/\(structurally the same as ext-api\.ts ContextMenuEntry, [^)]*\)/g, '(the same shape as `ContextMenuEntry`)'],
  [/ \(pure table in door\/keys\.ts\)/g, ''],
  [/ as agent-identity-rules\.ts `IdentityInput` takes it \([^)]*\)/g, ', from which its emblem or its letter is drawn'],
  [/ \(arch\.remote-use\)/g, ''],
]
const ONLY_PLACES = new RegExp(String.raw`${GAP}*\(${PLACE}(?:(?:,|${GAP})+(?:${PLACE}|\x60?\w+\x60?))*\)`, 'g')
/** What no line of the file may say: a source file, a folder of the repository, one of its scripts or its tests. */
const HOUSE = new RegExp(String.raw`(?<![\w/.-])(?:app|src|extensions|test|docs|scripts)\/|(?<![\w.-])(?!tether-ext\.d\.ts)${PLACE}|\bnpm run\b|\barch\.[a-z]`)

const fail = message => { throw new Error(`ext-api:types: ${message}`) }

// ---------- the modules ----------

/** The last parse of each file: the test generates many times over the same texts. */
const parses = new Map()

/** The parsed sources, each with its declarations, imports and exports by name. */
function moduleReader(sourceOf) {
  const modules = new Map()
  const read = file => {
    const known = modules.get(file)
    if (known) return known
    const text = sourceOf(file).replace(/\r\n/g, '\n')
    const last = parses.get(file)
    const source = last?.text === text ? last : ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    parses.set(file, source)
    const m = { file, text, source, decls: new Map(), imports: new Map(), exports: new Map(), stars: [] }
    const declare = (name, node) => { m.decls.set(name, [...(m.decls.get(name) ?? []), node]) }
    for (const s of source.statements) {
      if (ts.isImportDeclaration(s)) {
        const from = s.moduleSpecifier.text
        const clause = s.importClause
        if (clause?.name) m.imports.set(clause.name.text, { from, name: 'default' })
        const named = clause?.namedBindings
        if (named && ts.isNamespaceImport(named)) m.imports.set(named.name.text, { from, name: '*' })
        else for (const e of named?.elements ?? []) m.imports.set(e.name.text, { from, name: (e.propertyName ?? e.name).text })
      } else if (ts.isExportDeclaration(s)) {
        const from = s.moduleSpecifier?.text
        if (!s.exportClause) m.stars.push(from)
        else if (ts.isNamedExports(s.exportClause)) for (const e of s.exportClause.elements) m.exports.set(e.name.text, { from, name: (e.propertyName ?? e.name).text })
      } else if (ts.isVariableStatement(s)) {
        for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name)) declare(d.name.text, d)
      } else if (s.name && ts.isIdentifier(s.name)) declare(s.name.text, s)
    }
    modules.set(file, m)
    return m
  }
  const at = (file, from) => posix.normalize(posix.join(posix.dirname(file), from))
  /** Where the name `name` of `file` is declared: { file, name }, { from, name } of a package, or undefined. */
  const find = (file, name) => {
    const m = read(file)
    if (m.decls.has(name)) return { file, name }
    const i = m.imports.get(name)
    return i && follow(file, i)
  }
  const follow = (file, { from, name }) => (from.startsWith('.') ? findExport(at(file, from), name) : { from, name })
  const findExport = (file, name) => {
    const m = read(file)
    const e = m.exports.get(name)
    if (e) return e.from === undefined ? find(file, e.name) : follow(file, e)
    if (m.decls.has(name)) return { file, name }
    for (const from of m.stars) {
      const found = from.startsWith('.') ? findExport(at(file, from), name) : undefined
      if (found) return found
    }
    return undefined
  }
  return { read, find }
}

// ---------- one declaration ----------

/** The member at `path` ('contributes.migrations') of a declaration, through the object types on the way. */
function memberAt(node, path, where) {
  let members = node.members
  let found
  for (const name of path.split('.')) {
    found = members?.find(m => m.name && ts.isIdentifier(m.name) && m.name.text === name)
    if (!found) fail(`${where} não tem mais ${path}`)
    members = found.type && ts.isTypeLiteralNode(found.type) ? found.type.members : undefined
  }
  return found
}

/** Where a member starts with the comments that are its own: a comment at the end of the line before is the previous one's. */
function startOf(text, node) {
  return ts.getTrailingCommentRanges(text, node.pos)?.at(-1)?.end ?? node.pos
}

const indentOf = (text, node, source) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', node.getStart(source)) + 1))[0]

/** What the file leaves out of a declaration: the edits that take it away, and its nodes, which are not followed. */
function cut(where, node, m) {
  const edits = []
  const gone = new Set()
  const drop = (n, note) => {
    gone.add(n)
    edits.push({ start: startOf(m.text, n), end: n.end, text: note === undefined ? '' : `\n${indentOf(m.text, n, m.source)}// ${note}` })
  }
  for (const [path, why] of Object.entries(OMIT[where] ?? {})) drop(memberAt(node, path, where), why === 'internal' ? undefined : `\`${path.split('.').at(-1)}\`: ${why}.`)
  const keep = KEEP[where]
  if (keep) {
    if (!ts.isTypeAliasDeclaration(node) || !ts.isUnionTypeNode(node.type)) fail(`${where} não é mais uma união`)
    const left = new Set([...keep.variants.map(v => `t: '${v}'`), ...keep.members])
    for (const variant of node.type.types) {
      const t = ts.isTypeLiteralNode(variant) ? memberAt(variant, 't', where).type.getText(m.source) : undefined
      if (t === undefined || !left.delete(`t: ${t}`)) fail(`${where}: variante não prevista (${t})`)
      for (const member of variant.members) {
        const name = member.name?.getText(m.source)
        if (keep.members.includes(name)) left.delete(name)
        else drop(member)
      }
    }
    if (left.size) fail(`${where} não tem mais ${[...left].join(', ')}`)
  }
  return { edits, gone }
}

/** A class as the interface of its public members: an extension gets instances, it makes none. */
function publicOf(where, node, m) {
  const edits = []
  const gone = new Set()
  const swap = (start, end, text = '') => { edits.push({ start, end, text }) }
  const keyword = node.getChildren(m.source).find(c => c.kind === ts.SyntaxKind.ClassKeyword)
  swap(keyword.getStart(m.source), keyword.end, 'interface')
  for (const h of node.heritageClauses ?? []) {
    if (h.token !== ts.SyntaxKind.ImplementsKeyword) fail(`${where}: uma classe que estende outra não é tratada`)
    gone.add(h)
    swap(h.pos, h.end)
  }
  const HIDDEN = [ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword, ts.SyntaxKind.StaticKeyword]
  for (const member of node.members) {
    const signature = ts.isMethodDeclaration(member) || ts.isPropertyDeclaration(member)
    if (!signature || ts.isPrivateIdentifier(member.name) || member.modifiers?.some(mod => HIDDEN.includes(mod.kind))) {
      if (ts.isAccessor(member)) fail(`${where}: um get ou set não é tratado`)
      gone.add(member)
      swap(startOf(m.text, member), member.end)
      continue
    }
    const name = `${where}.${member.name.getText(m.source)}`
    if (!member.type) fail(`${name}: falta escrever o tipo`)
    for (const mod of member.modifiers ?? []) if (mod.kind !== ts.SyntaxKind.ReadonlyKeyword) fail(`${name}: ${mod.getText(m.source)} não é tratado`)
    if (member.type.end < member.end) swap(member.type.end, member.end)
    if (member.body) gone.add(member.body)
    if (member.initializer) gone.add(member.initializer)
    for (const p of member.parameters ?? []) {
      if (!p.type) fail(`${name}(${p.name.getText(m.source)}): falta escrever o tipo`)
      if (!p.initializer) continue
      gone.add(p.initializer)
      swap(p.name.end, p.name.end, '?')
      swap(p.type.end, p.initializer.end)
    }
  }
  return { edits, gone }
}

/** The literal of `const X = … as const`, for a type that reads it. */
function constantOf(decl, where) {
  const value = decl && ts.isVariableDeclaration(decl) ? decl.initializer : undefined
  if (!value || !ts.isAsExpression(value) || value.type.getText() !== 'const') fail(`${where}: typeof de algo que não é uma constante "as const"`)
  return value.expression
}

/** A union of texts, in lines of a length one can read. */
function unionOf(values) {
  const lines = ['']
  for (const v of values.map(v => `| '${v}'`)) {
    if (lines.at(-1).length + v.length > 150) lines.push('')
    lines[lines.length - 1] += `${lines.at(-1) ? ' ' : ''}${v}`
  }
  return lines.length === 1 ? lines[0].slice(2) : `\n${lines.map(l => `  ${l}`).join('\n')}`
}

/** The comments that touch a declaration from above; a section's title and the head of the file are not its own. */
function commentsOf(text, node, source) {
  const out = []
  let next = node.getStart(source)
  for (const c of (ts.getLeadingCommentRanges(text, node.pos) ?? []).reverse()) {
    if (c.pos === 0 || /\n\s*\n/.test(text.slice(c.end, next))) break
    next = c.pos
    if (!/^\/[/*]+\s*(?:eslint|@ts-)/.test(text.slice(c.pos, c.end))) out.unshift(text.slice(c.pos, c.end))
  }
  return out
}

/** The tokens of a text that parses, comments included. */
function tokensOf(text) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text)
  const out = []
  /** The depth of braces each open template is at: the `}` there goes on with its text. */
  const templates = []
  let depth = 0
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.OpenBraceToken) depth++
    else if (kind === ts.SyntaxKind.TemplateHead) templates.push(depth)
    else if (kind === ts.SyntaxKind.CloseBraceToken) {
      if (templates.at(-1) === depth) {
        kind = scanner.reScanTemplateToken(false)
        if (kind === ts.SyntaxKind.TemplateTail) templates.pop()
      } else depth--
    }
    out.push({ kind, pos: scanner.getTokenStart(), text: scanner.getTokenText() })
  }
  return out
}
const isComment = kind => kind === ts.SyntaxKind.SingleLineCommentTrivia || kind === ts.SyntaxKind.MultiLineCommentTrivia
/** What does not tell one surface from another: comments, space, and a separator, which may be a comma, a semicolon or the end of a line. */
const isNoise = kind => isComment(kind) || [ts.SyntaxKind.WhitespaceTrivia, ts.SyntaxKind.NewLineTrivia, ts.SyntaxKind.SemicolonToken, ts.SyntaxKind.CommaToken].includes(kind)

/** A comment without what the skill may not say: an example's name is another, a source file is not named, a sentence about the author's tree goes. */
function cleanComment(comment) {
  const text = [...EXAMPLE_NAMES, ...REWORDS, [ONLY_PLACES, '']].reduce((t, [from, to]) => t.replace(from, to), comment)
  if (!FORBIDDEN.test(text)) return text
  const [, open, body, close] = /^(\/\*+[ \t]*(?:\n[ \t]*\*[ \t]?)?)([\s\S]*?)(\s*\*\/)$/.exec(text) ?? /^(\/\/\s*)(.*)()$/.exec(text)
  // Each sentence comes with the space, and the line's `*`, before it.
  const left = body.split(/(?<=[.!?])(?=\s)/).filter(sentence => !FORBIDDEN.test(sentence)).join('')
  return left.trim() === '' ? '' : `${open}${left.replace(/^\s*(?:\*\s+)?/, '')}${close}`
}

function cleanComments(text) {
  let out = ''
  let from = 0
  for (const t of tokensOf(text)) {
    if (!isComment(t.kind)) continue
    out += text.slice(from, t.pos) + cleanComment(t.text)
    from = t.pos + t.text.length
  }
  return out + text.slice(from)
}

// ---------- the types the roots reach ----------

/** Every declaration reached, with the edits its copy takes; the names of the packages and of JavaScript it uses. */
function collect(sourceOf) {
  const { read, find } = moduleReader(sourceOf)
  /** `<file>#<name>` → the declaration, in the order they were reached. */
  const reached = new Map()
  const packages = new Map()
  const globals = new Set()
  const queue = []
  const want = r => {
    const key = `${r.file}#${r.name}`
    if (!reached.has(key)) { reached.set(key, { ...r, pieces: [] }); queue.push(key) }
    return key
  }

  const explore = (key, node, m) => {
    const isClass = ts.isClassDeclaration(node)
    if (!isClass && !ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node)) fail(`${key} não é um tipo que eu saiba copiar (${ts.SyntaxKind[node.kind]})`)
    const { edits, gone } = isClass ? publicOf(key, node, m) : cut(key, node, m)
    /** The names to write, once every one is known. */
    const names = []
    const swap = (n, text, surface = text) => { edits.push({ start: n.getStart(m.source), end: n.end, text, surface }) }
    const constant = query => {
      const r = find(m.file, query.exprName.getText(m.source))
      return constantOf(r?.file === undefined ? undefined : read(r.file).decls.get(r.name)?.[0], `${key}: ${query.getText(m.source)}`)
    }
    const refer = (id, scope) => {
      if (!ts.isIdentifier(id)) fail(`${key}: ${id.getText(m.source)} é um nome dentro de outro, que eu não sei copiar`)
      if (scope.has(id.text)) return
      const r = find(m.file, id.text)
      const at = { start: id.getStart(m.source), end: id.end, scope }
      if (!r) {
        if (!GLOBALS.has(id.text)) fail(`tipo não achado: ${id.text} em ${key}`)
        globals.add(id.text)
      } else if (r.from !== undefined) {
        if (!EXTERNALS[r.from]?.[r.name]) fail(`${key} usa ${r.name} de ${r.from}, que não está em EXTERNALS`)
        packages.set(r.from, (packages.get(r.from) ?? new Set()).add(r.name))
        names.push({ ...at, text: r.name })
      } else names.push({ ...at, key: want(r) })
    }
    const walk = (n, outer) => {
      if (gone.has(n)) return
      const params = (n.typeParameters ?? []).map(t => t.name.text)
      if (ts.isMappedTypeNode(n)) params.push(n.typeParameter.name.text)
      if (ts.isConditionalTypeNode(n)) {
        const look = x => { if (ts.isInferTypeNode(x)) params.push(x.typeParameter.name.text); ts.forEachChild(x, look) }
        look(n.extendsType)
      }
      const scope = params.length ? new Set([...outer, ...params]) : outer
      // `typeof LIST[number]` and `keyof typeof TABLE`: the texts of the constant.
      if (ts.isIndexedAccessTypeNode(n) && ts.isTypeQueryNode(n.objectType) && n.indexType.kind === ts.SyntaxKind.NumberKeyword) {
        const list = constant(n.objectType)
        if (!ts.isArrayLiteralExpression(list) || !list.elements.every(ts.isStringLiteral)) fail(`${key}: a constante não é uma lista de textos`)
        swap(n, unionOf(list.elements.map(e => e.text)))
        return
      }
      if (ts.isTypeOperatorNode(n) && n.operator === ts.SyntaxKind.KeyOfKeyword && ts.isTypeQueryNode(n.type)) {
        const table = constant(n.type)
        if (!ts.isObjectLiteralExpression(table) || !table.properties.every(p => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))) fail(`${key}: a constante não é uma tabela de nomes`)
        // The names of a table (the icons) come and go with no change of the API: for the surface they are texts.
        swap(n, unionOf(table.properties.map(p => p.name.text)), 'string')
        return
      }
      if (ts.isTypeQueryNode(n) || ts.isImportTypeNode(n) || ts.isComputedPropertyName(n)) fail(`${key}: ${n.getText(m.source)} não é uma forma que eu saiba copiar`)
      if (ts.isTypeReferenceNode(n)) refer(n.typeName, scope)
      else if (ts.isExpressionWithTypeArguments(n)) refer(n.expression, scope)
      ts.forEachChild(n, child => walk(child, scope))
    }
    walk(node, new Set())
    return { node, m, edits, names }
  }

  for (const [file, name] of ROOTS) want({ file, name })
  while (queue.length) {
    const key = queue.shift()
    const r = reached.get(key)
    const m = read(r.file)
    for (const node of m.decls.get(r.name) ?? fail(`tipo não achado: ${key}`)) r.pieces.push(explore(key, node, m))
  }
  return { reached, packages, globals }
}

/** One name for each declaration: its own, or, when another file has the same or a type of outside does, with its file's after it. */
function namesOf(reached, outside) {
  const roots = new Set(ROOTS.map(([file, name]) => `${file}#${name}`))
  const times = new Map()
  for (const r of reached.values()) times.set(r.name, (times.get(r.name) ?? 0) + 1)
  const pascal = file => basename(file, '.ts').replace(/(?:^|[-.])(\w)/g, (_, c) => c.toUpperCase())
  const taken = new Set(outside)
  const out = new Map()
  for (const [key, r] of reached) {
    const name = !roots.has(key) && (times.get(r.name) > 1 || taken.has(r.name)) ? `${r.name}Of${pascal(r.file)}` : r.name
    if (taken.has(name)) fail(`dois tipos com o nome ${name} (${key})`)
    taken.add(name)
    out.set(key, name)
  }
  return out
}

// ---------- the file ----------

/** The d.ts as it should be now: { text, surface, version }. `sourceOf` gives the text of a file of the repository. */
export function generate(sourceOf = file => readFileSync(join(ROOT, file), 'utf8')) {
  const { reached, packages, globals } = collect(sourceOf)
  const external = [...packages].map(([from, used]) => ({ from, text: [...new Set([...used, ...EXTERNAL_NEEDS[from]])].map(name => EXTERNALS[from][name].trim()).join('\n\n') }))
  const nameOf = namesOf(reached, [...globals, ...external.flatMap(e => [...e.text.matchAll(/^export interface (\w+)/gm)].map(x => x[1]))])

  const copy = ({ node, m, edits, names }, name, forSurface) => {
    const all = edits.map(e => ({ ...e, text: forSurface ? e.surface ?? e.text : e.text }))
    for (const { start, end, text, key, scope } of names) {
      const to = text ?? nameOf.get(key)
      if (scope.has(to)) fail(`${name}: ${to} é também um parâmetro de tipo`)
      all.push({ start, end, text: to })
    }
    all.push({ start: node.name.getStart(m.source), end: node.name.end, text: name })
    all.sort((a, b) => a.start - b.start || a.end - b.end)
    let out = ''
    let from = node.modifiers?.end ?? node.getStart(m.source)
    for (const e of all) {
      if (e.start < from) fail(`${name}: duas trocas no mesmo lugar`)
      out += m.text.slice(from, e.start) + e.text
      from = e.end
    }
    return `export ${(out + m.text.slice(from, node.end)).trim()}`
  }
  const files = new Map()
  const surfaces = external.map(e => [e.from, e.text])
  for (const [key, r] of reached) {
    const name = nameOf.get(key)
    for (const piece of r.pieces) {
      const text = cleanComments([...commentsOf(piece.m.text, piece.node, piece.m.source), copy(piece, name, false)].join('\n')).trim()
      files.set(r.file, [...(files.get(r.file) ?? []), { at: piece.node.pos, name, text }])
      surfaces.push([name, copy(piece, name, true)])
    }
  }
  surfaces.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const tokens = surfaces.flatMap(([, text]) => tokensOf(text).filter(t => !isNoise(t.kind)).map(t => t.text))
  const surface = createHash('sha256').update(tokens.join(' ')).digest('hex').slice(0, 16)
  const version = `${EXTENSION_API.major}.${EXTENSION_API.minor}`

  const head = [
    `// Generated from the tether: never edit it. What an extension from outside gets: \`ExtensionManifest\` (manifest.json),`,
    '// `TetherUi` (the `activate` of renderer.js), `TetherMain` (main.js) and `TetherDaemon` (daemon.js), with every type they reach.',
    `// Extension API ${version} (manifest.json: "engines": { "tether": "^${version}" }), surface ${surface}.`,
    '// In a .js that starts with `// @ts-check`: `/** @param {import(\'./tether-ext\').TetherUi} ui */`.',
  ]
  const part = (title, texts) => `// ---------- ${title} ----------\n\n${texts.join('\n\n')}`
  const text = `${[
    head.join('\n'),
    ...external.map(e => part(`of the package ${e.from}: only what an extension meets of it`, [e.text])),
    ...[...files.values()].map(pieces => {
      pieces.sort((a, b) => a.at - b.at)
      return part(titleOf([...new Set(pieces.map(p => p.name))]), pieces.map(p => p.text))
    }),
  ].join('\n\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n')}\n`
  const said = text.split('\n').find(line => FORBIDDEN.test(line))
  if (said !== undefined) fail(`uma linha fala da árvore do autor: ${said.trim()}`)
  const cited = text.split('\n').find(line => HOUSE.test(line))
  if (cited !== undefined) fail(`uma linha cita o código do tether, que quem lê não tem: diga pela API, no comentário ou em REWORDS: ${cited.trim()}`)
  return { text, surface, version }
}

/** The title of a part: the types it brings, a root first, a few by name. */
function titleOf(names) {
  const isRoot = name => ROOTS.some(([, root]) => root === name)
  const list = [...names.filter(isRoot), ...names.filter(name => !isRoot(name))]
  return list.length > 4 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more` : list.join(', ')
}

/**
 * What is wrong with the file there is, beside what it should be: nothing, or the sentence that says what to do. `refused`: it may
 * not be written over, because the surface changed and the version did not go up. `existing` undefined: there is none yet.
 */
export function problemOf(existing, fresh) {
  const run = `rode \`${COMMAND}\``
  if (existing === undefined) return { refused: false, message: `falta ${OUT}: ${run}.` }
  const text = existing.replace(/\r\n/g, '\n')
  if (text === fresh.text) return undefined
  const was = /^\/\/ Extension API (\d+)\.(\d+) .*, surface ([0-9a-f]{16})\.$/m.exec(text)
  if (!was) return { refused: true, message: `${OUT} não diz mais a versão e a superfície que tinha: volte-o pelo git e ${run}.` }
  const [major, minor] = fresh.version.split('.').map(Number)
  const wentUp = major > Number(was[1]) || (major === Number(was[1]) && minor > Number(was[2]))
  if (was[3] !== fresh.surface && !wentUp) {
    return { refused: true, message: `a API das extensões mudou e a versão dela continua ${fresh.version}: em app/shared/ext-manifest.ts (EXTENSION_API), suba \`minor\` se só acrescentou, ou \`major\` (e \`minor\` volta a 0) se mudou ou tirou algo, e ${run}.` }
  }
  return { refused: false, message: `${OUT} está velho: ${run}.` }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const fresh = generate()
    const path = join(ROOT, OUT)
    const problem = problemOf(existsSync(path) ? readFileSync(path, 'utf8') : undefined, fresh)
    if (problem?.refused) fail(problem.message)
    if (problem) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, fresh.text)
    }
    console.log(`${OUT}: ${problem ? 'escrito' : 'já estava em dia'} (API ${fresh.version}, superfície ${fresh.surface}, ${Math.round(fresh.text.length / 1024)} KB)`)
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    process.exitCode = 1
  }
}
