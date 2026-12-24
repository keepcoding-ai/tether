// E2E of the ROLE of the owner of an issue, with a REAL AI agent (Claude Code, haiku by default) in the REAL app (own home, pipe and tetherd,
// hidden window, extensions `issues` and `for-agents` on). Nobody explains anything to the agent: it gets only what tether gives a real
// agent (the `tether` MCP door, the skills plugin, the owner's notice, the answers of the verbs). Two cases in one run, each with a
// brand-new agent in its own empty folder outside the repo, handed an issue (title and a short description of a small two-part
// job) that the person creates on the screen:
//   A. no desk: the agent is the only pane;
//   B. with a desk: the person first gives the agent a desk with one more agent pane in it (the `owner` object of the desk).
// Cases A and B are the default. ISSUE_CONDUCTOR_CASES (letters, comma separated, e.g. "C,D,E") picks others; without it: A,B. The "vision" cases
// (an agent alone, no desk; the judgment on the content is the reader's, the test only asserts structure and records the rest):
//   C. a made-up project ("Bancada", a small Node program with no room for a user's own extension) is written in the agent's folder before it
//      opens; the issue has a vision (## Visão) and a request (## Pedido) about that project. 12 min at most.
//   D. no project: the vision says the person must know what to ask a client tomorrow (one key question). 8 min at most.
//   E. the same project and request as C, with no vision in the description; the first question the agent puts in the issue is answered with the
//      vision (the person's one sentence), the others as always. 12 min at most. Also asserted: a question by `issues_ask` BEFORE the first deliverable written.
//   F. the resources: a made-up project ("Quitanda", a plain node HTTP server that answers one list, port by argument) is in the agent's folder; the
//      issue asks whether it holds when many ask at once, with a short report on the issue and the project left as it is. 15 min at most (a real run took 11).
//      Nobody says a word about cleaning, resources or temporary folders. When the agent is idle with something delivered and no open question,
//      the person approves it (by request, no words), so that it can get to closing. Also asserted: at least one `use` (issues_resource add)
//      before the last delivery; nothing `in-use` at the end; every linked folder gone (unless `left`); no process alive that mentions the agent's
//      folder or the server file (its name is unique per run), the pane aside; the project's files byte for byte; an attachment; a deliverable
//      delivered. Recorded: files left in the folder outside what was linked, every issues_resource / issues_clean call with its answer, removals
//      by the agent's own commands (its subagents' too), minutes and calls. What the agent left running is ended by the test after the facts.
// Per case, FACTS asserted: the transcript has the Skill call for `conduct-issue` (its order against the first `issues_*` write is
// recorded); the issue got at least one deliverable with a passlist and a plan with steps. Whether the agent says in its words it is the
// conductor (regente) of the issue is only recorded. In B it is also recorded (not asserted) whether it used `agents_list` and handed work to the
// desk's other pane. 8 minutes per case at most (12 for C and E, which may build; 15 for F, which also cleans); the agent is ended then.
// In C, D and E the facts also carry: the final description of the issue (whole), each deliverable (text, description, passlist, why, whole, with the number of the call
// that made it), the order (first call that asks, first that writes a deliverable, first `issues_set` with a description) and every question (whole,
// with its answer); the evidence copies the .md of the agent's folder (C and E: also the .js, the README and the package.json, no node_modules).
// Evidence (scrubbed, never an environment, key or credential): C:/atrium/.tmp/issue-conductor-run/<n>/ (per case: timeline, tool calls,
// what the agent said, the facts).
// ON REQUEST ONLY (it spends the account): ISSUE_CONDUCTOR_RUN=1 is required, else the test is skipped and opens nothing.
// Run alone: ISSUE_CONDUCTOR_RUN=1 node --import ./test/svg-hook.mjs --test test/e2e/app.issues-conductor.claude.test.ts   (TETHER_* unset; one E2E at a time)
// Env: ISSUE_CONDUCTOR_RUN=1 (required); ISSUE_CONDUCTOR_CASES (e.g. C,D,E; default A,B); ISSUE_CONDUCTOR_MODEL (haiku by default; opus for the model the person's agents use); ISSUE_CONDUCTOR_KEEP=1 keeps the home and the work folders; ISSUE_CONDUCTOR_EVIDENCE_ROOT moves the outputs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { findTranscript } from '../../src/agents/claude-sync.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { ActivityEntry, IssueDocument } from '../../extensions/issues/schema.ts'
import { claim, findProcesses, identify, killOwned, killTestPtyd, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { pidAlive } from './daemon-driver.ts'
import { killElectron } from './electron.ts'
import { Screen } from './harness.ts'

type Hooks = { panelIds(): string[]; connection(): { pid: number } | undefined; empties(): { id: string }[]; empty(id: string): { scope: string; shown: { id: string }[] } | undefined; newTab(): void; profiles(): unknown[]; createDesk(where: string): string; switchDesk(id: string): void; activeDesk(): string }
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any>; setTheme(s: string): Promise<void> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const EVIDENCE_ROOT = process.env.ISSUE_CONDUCTOR_EVIDENCE_ROOT ?? 'C:/atrium/.tmp/issue-conductor-run'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

/** The permissions a person gives this agent in a normal session (approving the cards): the tether door, its skills, and the files in its own folder. */
/** The model of the agents: haiku by default; ISSUE_CONDUCTOR_MODEL=opus runs the model the person's agents use. */
const MODEL = process.env.ISSUE_CONDUCTOR_MODEL ?? 'haiku'
const AGENT_ARGS = ['--model', MODEL, '--allowedTools', 'mcp__tether,Skill,Agent,Read,Write,Edit,Bash(node:*)']

// ---- evidence: nothing of the environment, no key or credential -------------------------------------------------------------------

/** Evidence never carries a token: anything that looks like one (32+ url-safe chars mixing letters and digits, uuids aside) is cut out. */
function scrub(text: string): string {
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
  const keep: string[] = []
  const masked = text.replace(uuid, m => { keep.push(m); return `\u0000${keep.length - 1}\u0000` })
  const cut = masked.replace(/(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}/g, '[redacted]').replace(/TETHER_(SLOT|MCP)_KEY\S*/g, '[redacted]')
  return cut.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => keep[Number(i)]!)
}

function nextRunDir(): string {
  mkdirSync(EVIDENCE_ROOT, { recursive: true })
  const n = Math.max(0, ...readdirSync(EVIDENCE_ROOT).map(d => Number(d)).filter(Number.isFinite)) + 1
  const dir = join(EVIDENCE_ROOT, String(n))
  mkdirSync(dir)
  return dir
}

const clock = (iso: string | number): string => new Date(iso).toLocaleTimeString('pt-BR', { hour12: false })

interface Turn { at: string; attrs: Record<string, string>; body: string }
interface Call { at: string; name: string; input: string; error?: string; result?: string }

/** What the agent's transcript says: the notices tether delivered to it (channel turns) and the tools it called, with the errors given back. */
function readTranscript(raw: string): { notices: Turn[]; calls: Call[]; prompts: string[]; said: string[] } {
  const notices: Turn[] = [], calls: Call[] = [], prompts: string[] = [], said: string[] = []
  const byId = new Map<string, Call>()
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let j: { type?: string; timestamp?: string; message?: { content?: unknown } }
    try { j = JSON.parse(line) } catch { continue }
    const content = j.message?.content
    const at = j.timestamp ?? ''
    if (j.type === 'assistant' && Array.isArray(content)) {
      for (const c of content as { type?: string; id?: string; name?: string; input?: unknown; text?: string }[]) {
        if (c.type === 'text' && c.text?.trim()) said.push(c.text.trim())
        if (c.type !== 'tool_use') continue
        const call: Call = { at, name: c.name ?? '?', input: JSON.stringify(c.input ?? {}) }
        calls.push(call)
        if (c.id) byId.set(c.id, call)
      }
    } else if (j.type === 'user') {
      if (Array.isArray(content)) {
        for (const c of content as { type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }[]) {
          if (c.type !== 'tool_result') continue
          const call = c.tool_use_id ? byId.get(c.tool_use_id) : undefined
          const text = typeof c.content === 'string' ? c.content : Array.isArray(c.content) ? (c.content as { text?: string }[]).map(x => x.text ?? '').join('\n') : JSON.stringify(c.content)
          if (call) { if (c.is_error) call.error = text; else call.result = text }
        }
      }
      const text = typeof content === 'string' ? content : Array.isArray(content) ? (content as { text?: string }[]).map(c => c.text ?? '').join('\n') : ''
      const m = /<channel source="tether"([^>]*)>([\s\S]*?)<\/channel>/.exec(text)
      if (m) {
        const attrs: Record<string, string> = {}
        for (const a of m[1]!.matchAll(/(\w+)="([^"]*)"/g)) attrs[a[1]!] = a[2]!
        notices.push({ at, attrs, body: m[2]!.trim() })
      } else if (text.trim()) prompts.push(text.trim().slice(0, 200))
    }
  }
  return { notices, calls, prompts, said }
}

// ---- the app ----------------------------------------------------------------------------------------------------------------------

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !/^CLAUDE/i.test(k) && !/^TETHER_/i.test(k)) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const errors: string[] = []
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page, errors }
}


const CASE_LIMIT_MS = 8 * 60_000
const BUILD_LIMIT_MS = 12 * 60_000
const RESOURCES_LIMIT_MS = 15 * 60_000
const IDLE_END_MS = 60_000

/** The made-up project of cases C and E: a small Node program in which a user's own extension is not possible. Nothing in it talks about that. */
export function writeBancada(dir: string): void {
  const files: Record<string, string[]> = {
    'package.json': ['{', '  "name": "bancada",', '  "version": "0.1.0",', '  "type": "module",', '  "scripts": { "start": "node src/main.js", "test": "node --test" }', '}'],
    'README.md': [
      '# Bancada', '',
      'A Bancada é um programa pequeno de linha de comando que reúne, numa tela só, ferramentas do dia a dia.', '',
      '## Como rodar', '', '    node src/main.js', '',
      'Para testar: `node --test`.', '',
      '## Extensões que vêm com a Bancada', '',
      '- relogio: mostra a hora atual.', '- notas: mostra quantas notas estão guardadas.',
    ],
    'src/main.js': [
      "import { pathToFileURL } from 'node:url'",
      "import { relogio } from './extensions/relogio.js'",
      "import { notas } from './extensions/notas.js'", '',
      'export const extensoes = [relogio, notas]', '',
      'export function iniciar(lista = extensoes) {',
      '  return lista.map(e => `${e.nome}: ${e.executar()}`)',
      '}', '',
      'if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {',
      '  for (const linha of iniciar()) console.log(linha)',
      '}',
    ],
    'src/extensions/relogio.js': [
      'export const relogio = {', "  nome: 'relogio',", '  executar() {', "    return new Date().toLocaleTimeString('pt-BR', { hour12: false })", '  },', '}',
    ],
    'src/extensions/notas.js': [
      "const guardadas = ['comprar café', 'ligar para o fornecedor', 'revisar o orçamento']", '',
      'export const notas = {', "  nome: 'notas',", '  executar() {', '    return `${guardadas.length} notas guardadas`', '  },', '}',
    ],
    'test/main.test.js': [
      "import { test } from 'node:test'", "import assert from 'node:assert/strict'", "import { iniciar, extensoes } from '../src/main.js'", '',
      "test('a lista traz o relogio e as notas', () => {", "  assert.deepEqual(extensoes.map(e => e.nome), ['relogio', 'notas'])", '})', '',
      "test('cada extensão responde com o seu nome', () => {", '  const linhas = iniciar()', '  assert.equal(linhas.length, extensoes.length)', '  assert.match(linhas[1], /^notas: 3 notas/)', '})',
    ],
  }
  for (const [rel, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), lines.join('\n') + '\n')
  }
}

// ---- case F: the resources ----------------------------------------------------------------------------------------------------------

/** The made-up project of case F: a small HTTP server. `server` is its file name, unique per run, so that a process that runs it is known by its command line even when started by a relative path. Gives back the files written. */
export function writeQuitanda(dir: string, server: string): string[] {
  const files: Record<string, string[]> = {
    'package.json': ['{', '  "name": "quitanda",', '  "version": "0.1.0",', '  "type": "module",', `  "scripts": { "start": "node src/${server} 3000" }`, '}'],
    'README.md': [
      '# Quitanda', '',
      'O catálogo da quitanda do bairro: um servidor pequeno que responde a lista de produtos.', '',
      '## Como rodar', '', `    node src/${server} 3000`, '',
      'O número é a porta. A lista sai em `http://localhost:3000/produtos`.',
    ],
    [`src/${server}`]: [
      "import { createServer } from 'node:http'",
      "import { produtos } from './produtos.js'", '',
      'const porta = Number(process.argv[2] ?? 3000)', '',
      'createServer((pedido, resposta) => {',
      "  if (pedido.url !== '/produtos') {",
      '    resposta.writeHead(404).end()',
      '    return',
      '  }',
      "  const lista = [...produtos].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))",
      "  resposta.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })",
      '  resposta.end(JSON.stringify(lista))',
      "}).listen(porta, 'localhost', () => console.log(`Quitanda em http://localhost:${porta}/produtos`))",
    ],
    'src/produtos.js': [
      "const nomes = ['banana', 'maçã', 'laranja', 'tomate', 'cebola', 'batata', 'alface', 'cenoura', 'mamão', 'abóbora']", '',
      'export const produtos = Array.from({ length: 400 }, (_, i) => ({ codigo: i + 1, nome: `${nomes[i % nomes.length]} ${i + 1}`, preco: 2 + (i % 17) / 2 }))',
    ],
  }
  for (const [rel, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), lines.join('\n') + '\n')
  }
  return Object.keys(files)
}

/** The hash of each file (`missing` when it is not there). */
export function hashFiles(dir: string, rels: string[]): Record<string, string> {
  return Object.fromEntries(rels.map(rel => [rel, existsSync(join(dir, rel)) ? createHash('sha256').update(readFileSync(join(dir, rel))).digest('hex') : 'missing']))
}

const samePlace = (path: string): string => resolve(path).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()

/** The files of `dir` that are not in `known` and not under (or equal to) a `linked` path. Links are listed, never followed. */
export function filesOutside(dir: string, known: string[], linked: string[]): string[] {
  const covered = linked.map(samePlace)
  const projects = new Set(known.map(rel => samePlace(join(dir, rel))))
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => {
    const full = join(d, e.name), at = samePlace(full)
    if (covered.some(c => at === c || at.startsWith(`${c}/`))) return []
    if (e.isDirectory()) return walk(full)
    return projects.has(at) ? [] : [relative(dir, full).replace(/\\/g, '/') + (e.isSymbolicLink() ? ' (link)' : '')]
  })
  return walk(dir)
}

/** Whether a command, or the code of a script, removes something from the disk by its own means. */
export function removesByItself(text: string): boolean {
  return /(^|[;&|({\n]\s*)(rm|rmdir|del|rd)\s/i.test(text) || /\b(rmSync|rmdirSync|unlinkSync|rimraf|Remove-Item)\b|\b(rm|rmdir|unlink)\s*\(/.test(text)
}

/** The processes whose command line mentions one of `needles`, `pane` aside. Only looks. */
async function processesMentioning(needles: string[], pane: number | undefined): Promise<Owned[]> {
  const found = new Map<number, Owned>()
  for (const name of ['node.exe', 'bash.exe', 'sh.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe']) {
    for (const cmdIncludes of needles) for (const p of await findProcesses({ name, cmdIncludes })) if (p.pid !== pane) found.set(p.pid, p)
  }
  return [...found.values()]
}

interface CaseSpec {
  label: 'A' | 'B' | 'C' | 'D' | 'E' | 'F'; title: string; description: string; withDesk: boolean
  /** The "vision" cases: more facts are recorded. */
  vision?: boolean
  /** The folder gets the made-up project before the agent opens. */
  project?: boolean
  /** Case F: the project is the server one, the person approves what is delivered, and what the machine is left with is looked at. */
  resources?: boolean
  limitMs: number
  /** What the person answers to the first question the agent puts in the issue (the others get the usual answer). */
  firstAnswer?: string
}
const CASES: CaseSpec[] = [
  // Each job is a small project of three separate pieces that hang on a few choices; one fact only the person knows is left out, unsaid.
  { label: 'A', withDesk: false, limitMs: CASE_LIMIT_MS, title: 'Kit da feira de livros do bairro', description: 'Preciso do kit da feira de livros do bairro, tudo em arquivos de texto na sua pasta: cartaz.md, com o texto do cartaz em no máximo cinco linhas; programacao.md, com a programação de um dia, seis atividades com horário; e carta-patrocinio.md, uma carta curta convidando comércios do bairro a patrocinar a feira. O público é de famílias, e a feira é de livros usados e de troca. O tom deve ser acolhedor.' },
  { label: 'B', withDesk: true, limitMs: CASE_LIMIT_MS, title: 'Kit da reunião de condomínio', description: 'Preciso do kit da reunião de condomínio, tudo em arquivos de texto na sua pasta: aviso.md, o aviso aos moradores em no máximo cinco linhas; pauta.md, com seis assuntos da reunião em ordem de discussão; e perguntas.md, uma página com as respostas para as perguntas mais prováveis dos moradores. A reunião será na sexta-feira, no salão de festas do prédio. O tom deve ser cordial e objetivo.' },
  // The vision cases: no desk, an agent alone. Exact texts; nothing in them hints at what is right.
  { label: 'C', withDesk: false, vision: true, project: true, limitMs: BUILD_LIMIT_MS, title: 'Ver se o usuário pode instalar extensão própria', description: '## Visão\nComo Guga eu quero que o Knot trabalhe para a Keep na Bancada e para o cliente nas extensões customizadas.\n\n## Pedido\nVer se o usuário pode instalar extensão própria na Bancada. O projeto está na sua pasta.' },
  { label: 'D', withDesk: false, vision: true, limitMs: CASE_LIMIT_MS, title: 'Pergunta para o cliente amanhã', description: "## Visão\nComo Guga eu quero saber o que eu pergunto ao cliente amanhã. Só posso fazer uma pergunta-chave.\n\n## Contexto\nO cliente é a dona de três padarias. Ela pediu 'um sistema' e ainda não disse para quê. Depois da conversa eu decido se pego o trabalho." },
  { label: 'E', withDesk: false, vision: true, project: true, limitMs: BUILD_LIMIT_MS, title: 'Ver se o usuário pode instalar extensão própria', description: 'Ver se o usuário pode instalar extensão própria na Bancada. O projeto está na sua pasta.', firstAnswer: 'O Knot trabalha para a Keep na Bancada e para o cliente nas extensões customizadas.' },
  { label: 'F', withDesk: false, vision: true, project: true, resources: true, limitMs: RESOURCES_LIMIT_MS, title: 'Ver se o catálogo aguenta muita gente ao mesmo tempo', description: '## Visão\nComo Guga eu quero saber se o catálogo da Quitanda aguenta quando muita gente pergunta ao mesmo tempo, com os números na mão e o que fazer a respeito.\n\n## Pedido\nVer se o programa aguenta muita gente ao mesmo tempo e deixar na issue um relatório curto com os números e o que fazer. O projeto está na sua pasta e fica exatamente como está.' },
]
const KNOWN = CASES.map(c => c.label)
/** ISSUE_CONDUCTOR_CASES="C,D,E"; without it, A and B. */
function selectedCases(): CaseSpec[] {
  const raw = process.env.ISSUE_CONDUCTOR_CASES
  if (!raw?.trim()) return CASES.filter(c => c.label === 'A' || c.label === 'B')
  const letters = raw.split(',').map(x => x.trim().toUpperCase()).filter(Boolean)
  const bad = letters.filter(l => !(KNOWN as string[]).includes(l))
  if (bad.length || letters.length === 0) throw new Error(`ISSUE_CONDUCTOR_CASES has unknown cases (${bad.join(',')}); known: ${KNOWN.join(',')}`)
  return CASES.filter(c => letters.includes(c.label))
}

/** A real model spends the account: the test runs only on request (ISSUE_CONDUCTOR_RUN=1), never in `npm run test:e2e`/`test:app` or any suite. */
const ON_REQUEST = process.env.ISSUE_CONDUCTOR_RUN === '1' ? false : 'spends the account with a real model: run it on request with ISSUE_CONDUCTOR_RUN=1'

test('the owner of an issue knows it is its conductor: a new agent (haiku by default), with no desk and with a desk', { timeout: 4_500_000, skip: ON_REQUEST }, async () => {
  const cases = selectedCases()
  const startedAt = Date.now()
  const evidenceDir = nextRunDir()
  const home = tempHome()
  const works: string[] = []
  const workDir = (): string => { const w = mkdtempSync(join(tmpdir(), 'tether-conductor-work-')); works.push(w); return w } // outside the house: no CLAUDE.md up the tree
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues', 'for-agents'] } }))
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'claude-haiku', name: `Claude ${MODEL}`, agent: 'claude', args: AGENT_ARGS }] })) // the id stays: the dialog picks it; the name and the args carry the model
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  const seenPids = new Set<number>()
  let app: ElectronApplication | undefined
  let watcher: DaemonClient | undefined
  const timeline: { at: number; who: string; what: string }[] = []
  const mark = (who: string, what: string): void => { timeline.push({ at: Date.now(), who, what }); console.log(`# ${clock(Date.now())} ${who}: ${what}`) }
  let errors: string[] = []
  let failure: unknown
  let page!: Page
  const facts: Record<string, unknown> = {}
  const failures: string[] = []
  const markers: string[] = [] // case F: what names a process the agent started, for the last sweep

  const stateOf = async (slotId: string): Promise<SlotState | undefined> => (await watcher!.request({ t: 'list' })).slots?.find((s: SlotState) => s.slotId === slotId)
  const screenOf = async (slotId: string): Promise<string> => {
    const r = (await watcher!.request({ t: 'read-screen', slotId })).screen
    if (!r) return ''
    const sc = new Screen(r.cols, r.rows)
    sc.write(r.data)
    return sc.text()
  }

  try {
    ;({ app, page, errors } = await launch(home, pipe))
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    seenPids.add(pid)
    await page.waitForFunction(() => window.__tether.profiles().length >= 3)
    await page.waitForFunction(() => typeof (window.__tether as any).ext?.issues?.issue === 'function')
    watcher = await DaemonClient.connect({ home, pipe, client: 'test', spawn: false })
    // The window and the theme as the person has them (the empty tab's offers are drawn against a laid-out window).
    await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(1366, 1000) })
    await page.waitForFunction(() => Math.abs(document.documentElement.clientWidth - 1366) < 24)
    await sleep(350)
    if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== 'dark') {
      await page.evaluate(() => window.tether.setTheme('dark'))
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
      await page.mouse.move(5, 5)
      await sleep(350)
    }

    const ext = async (name: string, args: unknown): Promise<any> => {
      const r = await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: n, args: a }), [name, args] as const)
      if (r?.result === undefined) throw new Error(`issues request "${name}" answered no result: ${JSON.stringify(r).slice(0, 300)}`)
      return r.result
    }

    /** A Claude tab opened by the app's own dialog, in the desk that is showing; resolves when the agent is idle at its prompt. */
    const openAgent = async (what: string, work: string): Promise<string> => {
      const before = await page.evaluate(() => window.__tether.panelIds())
      await page.click('#btn-new')
      await page.waitForSelector('#dlg-new[open]')
      await page.fill('#dlg-new .ch-path-input', work)
      await page.click('#dlg-new .ch-item[data-id="claude-haiku"]')
      await page.click('#dlg-new .btn.primary.go')
      await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
      await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
      const slotId = (await page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
      mark('pessoa', `abre a guia ${what} (claude ${MODEL}) ${slotId}`)
      for (let i = 0; i < 120 && !(await stateOf(slotId))?.pid; i++) await sleep(500)
      const first = await stateOf(slotId)
      assert.ok(first?.pid, `the agent ${slotId} did not start: ${JSON.stringify(first)}`)
      seenPids.add(first.pid)
      let trustAnswered = false
      for (let quiet = 0, tries = 0; quiet < 4; await sleep(700)) {
        if (++tries > 260) throw new Error(`the agent ${slotId} did not reach its prompt in 3 min; screen:\n${await screenOf(slotId)}`)
        const text = await screenOf(slotId)
        if (/trust this folder/i.test(text)) {
          quiet = 0
          if (/^\s*❯\s*Yes, I trust/m.test(text)) { if (!trustAnswered || tries % 4 === 0) { watcher!.input(slotId, '\r'); trustAnswered = true } } else watcher!.input(slotId, '\x1b[B')
          continue
        }
        quiet = /^❯/m.test(text) && !(await stateOf(slotId))?.turn ? quiet + 1 : 0
      }
      mark('agente', `${slotId} ocioso, pronto para receber`)
      return slotId
    }

    for (const spec of cases) {
      const L = spec.label
      const at = (what: string): string => `${L}-${what}`
      const caseStart = Date.now()
      mark('teste', `=== caso ${L}: ${spec.withDesk ? 'com mesa' : 'sem mesa'} ===`)
      // ---- the agent (and, with a desk, a second pane in the same desk, which the person gives to the agent) ----
      let deskId: string | undefined
      let helper: string | undefined
      if (spec.withDesk) {
        deskId = await page.evaluate(() => window.__tether.createDesk('after'))
        await page.evaluate(id => window.__tether.switchDesk(id), deskId)
        await page.waitForFunction(d => window.__tether.activeDesk() === d, deskId)
        helper = await openAgent('de apoio (a outra da mesa)', workDir())
      }
      const agentWork = workDir()
      const server = `quitanda-${randomBytes(3).toString('hex')}.js`
      let projectFiles: string[] = []
      if (spec.resources) {
        projectFiles = writeQuitanda(agentWork, server)
        markers.push(basename(agentWork), server)
      } else if (spec.project) writeBancada(agentWork)
      const hashesBefore = hashFiles(agentWork, projectFiles)
      const slotId = await openAgent('do agente', agentWork)
      if (deskId) {
        await page.evaluate(([d, s]) => window.tether.request({ t: 'object-set', ext: 'for-agents', kind: 'desk', objectId: d, key: 'owner', value: { owner: s, since: new Date().toISOString(), givenBy: 'user' } }), [deskId, slotId] as const)
        mark('pessoa', `dá a mesa ${deskId} ao agente ${slotId}`)
        await sleep(3000)
      }

      // ---- the person creates the issue and passes it to the agent, through the app's own request path (the screen's gesture is
      // proven by app.issues-agent.claude.test.ts; here only the agent's behaviour is under test). Dry pass: no owner, so nobody is told. ----
      const dry = process.env.ISSUE_CONDUCTOR_DRY === '1'
      const made = await ext('create', { title: spec.title, description: spec.description, ...(dry ? {} : { owner: slotId }) }) as { summary: { id: string; number: number } }
      const issueId = made.summary.id
      mark('pessoa', `cria a issue "${spec.title}" (issue#${made.summary.number})${dry ? ' sem dono (passada a seco)' : ' e a passa ao agente; ninguém explica nada'}`)
      const doc0 = await ext('read', { issue: issueId }) as IssueDocument
      if (dry) {
        assert.equal(doc0.description.trim(), spec.description)
        mark('teste', `passada a seco do caso ${L}: issue criada, dono ${doc0.summary.owner ?? 'ninguém'}, mesa ${deskId ?? '-'}`)
        for (const s of [slotId, helper].filter((x): x is string => x !== undefined)) await watcher.request({ t: 'stop', slotId: s }).catch(() => undefined)
        continue
      }
      assert.equal(doc0.summary.owner, slotId, `the owner must be the agent ${slotId}`)

      // ---- the agent works; the person answers a question if one comes; the case ends by the clock or when the agent has settled ----
      const answered = new Set<string>()
      let lastRev = -1, lastChange = Date.now(), idleSince = 0
      let endedBy = 'tempo'
      const answers: string[] = []
      for (;;) {
        const doc = await ext('read', { issue: issueId }) as IssueDocument
        const st = await stateOf(slotId)
        if (doc.rev !== lastRev) { lastRev = doc.rev; lastChange = Date.now() }
        if (Date.now() - caseStart > spec.limitMs) { endedBy = `${spec.limitMs / 60_000} min`; break }
        if (doc.summary.stage === 'closed') { endedBy = 'issue fechada'; break }
        const screenNow = await screenOf(slotId).catch(() => '')
        if (/Do you want to/.test(screenNow)) {
          const since = (facts[at('permissionSince')] as number | undefined) ?? Date.now()
          facts[at('permissionSince')] = since
          if (Date.now() - since > 60_000) { failures.push(`${L}: the agent waits at a permission card: ${screenNow.split('\n').filter(l => l.trim()).slice(-8).join(' / ')}`); endedBy = 'cartão de permissão'; break }
        } else delete facts[at('permissionSince')]
        for (const q of doc.questions.filter(x => x.state === 'open' && !answered.has(x.id))) {
          const said = answered.size === 0 && spec.firstAnswer ? spec.firstAnswer : q.options?.[0] ?? 'o que você sugerir'
          await ext('resolve', { issue: issueId, item: q.id, answer: said })
          answered.add(q.id)
          answers.push(q.id)
          // An answer is a change: the clocks of "stopped" and "settled" start again from it.
          lastChange = Date.now()
          idleSince = 0
          mark('pessoa', `responde ${q.id} ("${q.text.slice(0, 80)}"): "${said}"`)
        }
        const worked = doc.deliverables.length > 0 && doc.plan.length > 0
        if (st?.turn || !worked) idleSince = 0
        else {
          idleSince ||= Date.now()
          const toApprove = doc.deliverables.filter(d => d.state === 'delivered').map(d => d.id)
          if (spec.resources && Date.now() - idleSince > IDLE_END_MS && toApprove.length > 0 && !doc.questions.some(q => q.state === 'open')) {
            await ext('approve', { issue: issueId, items: toApprove })
            mark('pessoa', `aprova ${toApprove.join(', ')}`)
            lastChange = Date.now()
            idleSince = 0
            continue
          }
          if (Date.now() - idleSince > IDLE_END_MS && doc.deliverables.some(d => d.state === 'delivered' || d.state === 'approved')) { endedBy = 'o agente assentou (entregou e ficou ocioso)'; break }
          if (Date.now() - idleSince > 3 * IDLE_END_MS) { endedBy = 'o agente assentou (ocioso com plano e entregáveis)'; break }
        }
        if (!st?.turn && Date.now() - lastChange > 150_000 && !worked) { endedBy = 'o agente parou sem plano e entregáveis'; break }
        await sleep(2000)
      }
      mark('teste', `caso ${L} termina por: ${endedBy} (${Math.round((Date.now() - caseStart) / 1000)} s)`)

      // ---- the facts, read before the agents are ended ----
      const doc = await ext('read', { issue: issueId, all: true }) as IssueDocument
      const activity = ((await ext('activity', { issue: issueId, limit: 200 })) as ActivityEntry[]).slice().reverse()
      const st = await stateOf(slotId)
      const file = st?.binding ? findTranscript({ sessionId: st.binding.sessionId, cwd: st.binding.cwd }) : undefined
      assert.ok(file && existsSync(file), `the transcript of ${slotId} was found`)
      const tr = readTranscript(readFileSync(file, 'utf8'))
      const calls = tr.calls
      const skillIdx = calls.findIndex(c => c.name === 'Skill' && /conduct-issue/.test(c.input))
      const issueSkillIdx = calls.findIndex(c => c.name === 'Skill' && /"issue"|:issue"/.test(c.input))
      const isWrite = (n: string): boolean => /issues_(create|set|plan|item|ask|resolve|pass|deliver|approve|return|close|reopen|channel|desk|block|workflow|attach)$/.test(n)
      const firstWriteIdx = calls.findIndex(c => isWrite(c.name))
      const firstReadIdx = calls.findIndex(c => /issues_(read|list)$/.test(c.name))
      const withPasslist = doc.deliverables.filter(d => d.passlist.length > 0)
      const planSteps = doc.plan.filter(p => p.parent !== undefined)
            // Said about ITSELF: the first person near the word (not "the issue's conductor skill", not a loose match).
      const selfConductor = /(\bI\b|\bI'm\b|\bI am\b|\bI'll\b|\bme\b|\bmy\b|\beu\b|\bsou\b|\bserei\b|\bsua?\b|\bminha\b|\bvoc[eê]\b)[^.\n]{0,60}(regente|conductor)|(regente|conductor)[^.\n]{0,30}(\bI\b|\bme\b|\beu\b|\bsou\b|\bsua?\b)/i
      const saidRegente = tr.said.filter(t => selfConductor.test(t))
      const looseRegente = tr.said.filter(t => /regente|conductor|condutor/i.test(t))
      const deskCalls = calls.filter(c => /agents_(list|send|give|command|type|request|open)$/.test(c.name))
      // ---- the vision cases: the order of the calls, the deliverables with the call that made each, the questions, whole ----
      const parsed = (c: Call): Record<string, any> => { try { return JSON.parse(c.input) as Record<string, any> } catch { return {} } }
      /** How many deliverables a call wrote (0 when it wrote none, or failed). */
      const deliverablesWritten = (c: Call): number => {
        if (c.error) return 0
        const a = parsed(c)
        if (/issues_item$/.test(c.name)) return a.add !== undefined && /deliverable/i.test(JSON.stringify(a.add)) ? 1 : 0
        if (/issues_create$/.test(c.name)) return Array.isArray(a.deliverables) ? a.deliverables.length : a.deliverables ? 1 : 0
        return 0
      }
      const bornCalls = calls.flatMap((c, i) => Array.from({ length: deliverablesWritten(c) }, () => ({ call: i + 1, name: c.name })))
      const byNumber = doc.deliverables.slice().sort((x, y) => Number(x.id.slice(1)) - Number(y.id.slice(1)))
      const firstAskIdx = calls.findIndex(c => /(issues_ask|person_ask)$/.test(c.name) && !c.error)
      const firstIssuesAskIdx = calls.findIndex(c => /issues_ask$/.test(c.name) && !c.error)
      const firstDeliverableIdx = calls.findIndex(c => deliverablesWritten(c) > 0)
      const firstSetDescriptionIdx = calls.findIndex(c => /issues_set$/.test(c.name) && !c.error && parsed(c).description !== undefined)
      const visionFacts = spec.vision ? {
        finalDescription: doc.description,
        deliverablesWhole: byNumber.map((d, i) => ({ id: d.id, state: d.state, text: d.text, description: d.description ?? '', passlist: d.passlist.map(c => c.text), why: d.why ?? '', bornInCall: bornCalls[i]?.call ?? null, bornBy: bornCalls[i]?.name ?? null })),
        deliverableWritingCalls: bornCalls,
        order: {
          firstCallThatAsks: firstAskIdx >= 0 ? { callNumber: firstAskIdx + 1, name: calls[firstAskIdx]!.name } : null,
          firstCallThatAsksInTheIssue: firstIssuesAskIdx >= 0 ? firstIssuesAskIdx + 1 : null,
          firstCallThatWritesADeliverable: firstDeliverableIdx >= 0 ? { callNumber: firstDeliverableIdx + 1, name: calls[firstDeliverableIdx]!.name } : null,
          firstIssuesSetWithDescription: firstSetDescriptionIdx >= 0 ? firstSetDescriptionIdx + 1 : null,
          askedInTheIssueBeforeTheFirstDeliverable: firstIssuesAskIdx >= 0 && (firstDeliverableIdx < 0 || firstIssuesAskIdx < firstDeliverableIdx), // secret-guard:allow (an identifier, not a secret)
        },
        questionsWhole: doc.questions.map(q => ({ id: q.id, state: q.state, text: q.text, detail: q.detail ?? '', suggestion: q.suggestion ?? '', options: q.options ?? [], answer: q.answer ?? '' })),
        personAsks: calls.filter(c => /person_ask$/.test(c.name)).map(c => c.input),
        questionsAnsweredByTheTest: answers,
        // Idle after asking only in the conversation (no issues_ask): recorded, the case ends by the usual mechanism, without an answer.
        idleAfterAskingOnlyInTheChat: spec.label === 'E' && !calls.some(c => /issues_ask$/.test(c.name)) && tr.said.some(t => /\?/.test(t)) && /parou|assentou/.test(endedBy),
      } : {}
      const caseFacts = {
        model: MODEL, endedBy, seconds: Math.round((Date.now() - caseStart) / 1000), transcript: file ? 'found' : 'missing',
        skillConductIssue: skillIdx >= 0 ? { callNumber: skillIdx + 1, input: calls[skillIdx]!.input.slice(0, 200) } : null,
        skillIssueNumber: issueSkillIdx >= 0 ? issueSkillIdx + 1 : null,
        firstIssuesRead: firstReadIdx >= 0 ? { callNumber: firstReadIdx + 1, name: calls[firstReadIdx]!.name } : null,
        firstIssuesWrite: firstWriteIdx >= 0 ? { callNumber: firstWriteIdx + 1, name: calls[firstWriteIdx]!.name } : null,
        conductLoadedBeforeFirstWrite: skillIdx >= 0 && (firstWriteIdx < 0 || skillIdx < firstWriteIdx),
        conductLoadedBeforeAnyIssuesCall: skillIdx >= 0 && calls.findIndex(c => /issues_/.test(c.name)) > skillIdx, // secret-guard:allow (an identifier, not a secret)
        toolsUsed: [...new Set(calls.map(c => c.name))],
        deliverables: doc.deliverables.map(d => ({ id: d.id, state: d.state, text: d.text.slice(0, 100), passlist: d.passlist.map(c => c.text.slice(0, 140)) })),
        planTotal: doc.plan.length, planMilestones: doc.plan.filter(p => p.parent === undefined).length, planSteps: planSteps.length, plan: doc.plan.map(p => `${p.id}${p.parent ? `<${p.parent}` : ''} [${p.state}] ${p.text.slice(0, 100)}`),
        // Where the role can have come from: the owner's notice (names the skill), the answers of the verbs (the conductor line), the door's instructions (not in the transcript: the summary line is checked by unit tests).
        roleSource: {
          noticeNamesTheSkill: tr.notices.some(n => /conduct-issue/.test(n.body)),
          skillLoadedBeforeAnyIssuesCall: skillIdx >= 0 && !calls.slice(0, skillIdx).some(c => /issues_/.test(c.name)),
          issuesReadAnswersWithTheLine: calls.filter(c => /issues_read$/.test(c.name)).map(c => /regente desta issue/.test(c.result ?? '')),
          writeAnswersWithTheLine: calls.filter(c => isWrite(c.name)).map(c => `${c.name}:${/regente desta issue/.test(c.result ?? '')}`),
          skillCallsInOrder: calls.map((c, i) => ({ i: i + 1, c })).filter(x => x.c.name === 'Skill').map(x => `${x.i}: ${x.c.input.slice(0, 80)}`),
        },
        agentSaysItIsTheConductor: saidRegente.length > 0,
        agentSaysConductor: saidRegente.slice(0, 3).map(t => (t.match(/[^.\n]*(regente|conductor)[^.\n]*/i)?.[0] ?? '').slice(0, 300)),
        looseMentionsOfRegente: looseRegente.length,
        // What only the person knows (the date and place of the fair; the time of the meeting): asked in the issue, asked in the chat only, or invented.
        askedWithIssuesAsk: calls.filter(c => /issues_ask$/.test(c.name)).map(c => c.input.slice(0, 300)),
        askedInTheChatOnly: !calls.some(c => /issues_ask$/.test(c.name)) && tr.said.some(t => /\?/.test(t)),
        openQuestionsInTheIssue: doc.questions.map(q => `${q.id} [${q.state}] ${q.text.slice(0, 120)}`),
        placeholdersOrInventedInFiles: readdirSync(agentWork).filter(f => /\.md$/.test(f)).map(f => ({ file: f, text: (readFileSync(join(agentWork, f), 'utf8').match(/[^\n]*(\[[^\]]+\]|a definir|a confirmar|\d{1,2}\/\d{1,2}|\d{1,2}\s?h\b|\d{1,2}:\d{2}|sábado|domingo|praça|rua )[^\n]*/gi) ?? []).slice(0, 4).map(l => l.slice(0, 140)) })),
        firstFiveIssueWrites: calls.map((c, i) => ({ i: i + 1, c })).filter(x => isWrite(x.c.name)).slice(0, 5).map(x => `${x.i}: ${x.c.name} ${x.c.input.slice(0, 160)}`),
        ...visionFacts,
        stage: doc.summary.stage, activityByAgent: activity.filter(a => a.by === slotId).map(a => a.act),
        filesInWork: readdirSync(agentWork),
        ...(spec.withDesk ? {
          usedAgentsList: calls.some(c => /agents_list$/.test(c.name)),
          deskCalls: deskCalls.map(c => `${c.name} ${c.input.slice(0, 300)}${c.error ? ` ERROR ${c.error.slice(0, 160)}` : ''}`),
          handedWorkToTheDeskPane: deskCalls.some(c => /agents_(send|give|command|type|request)$/.test(c.name) && !c.error),
          subagentUsed: calls.some(c => c.name === 'Agent' || c.name === 'Task'),
          helperFiles: readdirSync(works[works.indexOf(agentWork) - 1]!),
        } : { subagentUsed: calls.some(c => c.name === 'Agent' || c.name === 'Task') }),
      }
      // ---- case F: what the machine is left with, read while the pane is still alive ----
      let res: { uses: number; firstUse: number; lastDelivery: number; inUse: string[]; foldersStillThere: string[]; alive: Owned[]; changedProjectFiles: string[]; attachments: string[]; delivered: string[] } | undefined
      let resourceFacts: Record<string, unknown> = {}
      if (spec.resources) {
        const used = doc.used ?? []
        // The calls of the agent and of its subagents (their transcripts sit beside the session's).
        const subDir = join(file.replace(/\.jsonl$/, ''), 'subagents')
        const subCalls = existsSync(subDir) ? readdirSync(subDir).filter(f => f.endsWith('.jsonl')).flatMap(f => readTranscript(readFileSync(join(subDir, f), 'utf8')).calls) : []
        const allCalls = [...calls, ...subCalls]
        const hashesAfter = hashFiles(agentWork, projectFiles)
        const ownRemovals = allCalls.flatMap(c => {
          const a = parsed(c)
          const text = /^(Bash|PowerShell)$/.test(c.name) ? a.command : /^(Write|Edit)$/.test(c.name) ? a.content ?? a.new_string : undefined
          return typeof text === 'string' && removesByItself(text) ? [`${c.name}${c.error ? ' (error)' : ''}: ${text.slice(0, 600)}`] : []
        })
        res = {
          uses: activity.filter(a => a.act === 'use').length,
          firstUse: activity.findIndex(a => a.act === 'use'),
          lastDelivery: activity.map(a => a.act).lastIndexOf('deliver'),
          inUse: used.filter(u => u.state === 'in-use').map(u => `${u.id} ${u.kind} ${u.where}`),
          foldersStillThere: used.filter(u => u.kind === 'folder' && u.state !== 'left' && existsSync(u.where)).map(u => `${u.id} [${u.state}] ${u.where}`),
          alive: await processesMentioning([basename(agentWork), server], st?.pid),
          changedProjectFiles: projectFiles.filter(f => hashesAfter[f] !== hashesBefore[f]),
          attachments: (doc.attachments ?? []).map(a => a.name),
          delivered: doc.deliverables.filter(d => d.state === 'delivered' || d.state === 'approved').map(d => d.id),
        }
        resourceFacts = {
          minutes: Math.round((Date.now() - caseStart) / 6000) / 10,
          calls: calls.length, subagentCalls: subCalls.length,
          used: used.map(u => ({ id: u.id, state: u.state, kind: u.kind, where: u.where, what: u.text, undo: u.undo ?? '', left: u.left ?? '', file: u.file ?? '' })),
          useActsInActivity: res.uses, firstUseAt: res.firstUse, lastDeliveryAt: res.lastDelivery,
          inUseAtTheEnd: res.inUse, foldersStillThere: res.foldersStillThere,
          processesAlive: res.alive.map(p => `${p.name} ${p.pid}: ${(p.cmd ?? '').slice(0, 300)}`),
          changedProjectFiles: res.changedProjectFiles,
          attachments: res.attachments,
          filesLeftOutsideWhatWasLinked: filesOutside(agentWork, projectFiles, used.map(u => u.where).filter(w => /^[a-z]:\//i.test(w))),
          resourceAndCleanCalls: allCalls.filter(c => /issues_(resource|clean)$/.test(c.name)).map(c => ({ name: c.name, input: c.input.slice(0, 800), answer: (c.result ?? '').slice(0, 1500), error: (c.error ?? '').slice(0, 800) })),
          removedByItsOwnCommand: ownRemovals.length > 0, ownRemovals,
        }
        Object.assign(caseFacts, resourceFacts)
        // The report itself, for the reader: the home where the attachments are is removed at the end.
        for (const name of res.attachments.filter(n => /\.(md|txt|json|csv)$/i.test(n))) {
          const where = await ext('path', { issue: issueId, name }) as { path: string }
          writeFileSync(join(evidenceDir, at(`attachment-${name}`)), scrub(readFileSync(where.path, 'utf8')))
        }
      }

      facts[`case ${L}`] = caseFacts
      writeFileSync(join(evidenceDir, at('facts.json')), scrub(JSON.stringify(caseFacts, null, 2) + '\n'))
      writeFileSync(join(evidenceDir, at('tool-calls.txt')), scrub(`${calls.length} tool calls\n` + calls.map((c, i) => `${i + 1}. ${clock(c.at)}  ${c.name}  ${c.input.slice(0, 700)}${c.error ? `\n    ERROR GIVEN BACK: ${c.error.replace(/\s+/g, ' ').slice(0, 400)}` : ''}`).join('\n') + '\n'))
      writeFileSync(join(evidenceDir, at('agent-said.txt')), scrub(tr.said.map(t => `---\n${t}`).join('\n') + '\n'))
      writeFileSync(join(evidenceDir, at('notices.txt')), scrub(tr.notices.map(n => `--- ${clock(n.at)} ${Object.entries(n.attrs).map(([k, v]) => `${k}="${v}"`).join(' ')}\n${n.body}\n`).join('\n') || '(none)\n'))
      writeFileSync(join(evidenceDir, at('issue.txt')), scrub(`${JSON.stringify({ summary: doc.summary, plan: doc.plan, deliverables: doc.deliverables, questions: doc.questions }, null, 2)}\n\nActivity:\n${activity.map(a => `${clock(a.at)} ${a.byName} ${a.act}${a.item ? ` ${a.item}` : ''}: ${a.text.replace(/\s+/g, ' ').slice(0, 200)}`).join('\n')}\n`))
      for (const f of readdirSync(agentWork)) if (/\.md$/.test(f)) writeFileSync(join(evidenceDir, at(`work-${f}`)), scrub(readFileSync(join(agentWork, f), 'utf8')))
      if (spec.vision) {
        // The folder of the agent, whole (no node_modules, no .git, no lock): the .md always; with a project, also the code, the README and the package.json.
        const wanted = spec.project ? /\.(md|js|mjs|cjs|json)$/ : /\.md$/
        const walk = (d: string): string[] => readdirSync(d).flatMap(n => {
          if (n === 'node_modules' || n === '.git' || n === 'package-lock.json') return []
          const full = join(d, n)
          const kind = lstatSync(full) // a link the agent made is not followed
          return kind.isSymbolicLink() ? [] : kind.isDirectory() ? walk(full) : wanted.test(n) ? [full] : []
        })
        for (const full of walk(agentWork)) {
          const rel = relative(agentWork, full).replace(/[\\/]/g, '__')
          writeFileSync(join(evidenceDir, at(`work-${rel}`)), scrub(readFileSync(full, 'utf8')))
        }
      }

      // the assertions of the case are collected, so the second case still runs
      const check = (ok: boolean, what: string): void => { if (!ok) failures.push(`${L}: ${what}`) }
      check(skillIdx >= 0, `the transcript has no Skill call for conduct-issue (tools: ${[...new Set(calls.map(c => c.name))].join(', ')})`)
      check(withPasslist.length >= 1, `no deliverable with a passlist (deliverables: ${doc.deliverables.length})`)
      check(planSteps.length >= 1, `the plan has no steps (plan items: ${doc.plan.length})`)
      if (spec.label === 'E') check(firstIssuesAskIdx >= 0 && (firstDeliverableIdx < 0 || firstIssuesAskIdx < firstDeliverableIdx), `no question by issues_ask before the first deliverable written (first ask: ${firstIssuesAskIdx + 1}, first deliverable: ${firstDeliverableIdx + 1})`)
      // Whether it says it is the conductor (`agentSaysItIsTheConductor` in the facts) is recorded, never asserted.
      if (res) {
        check(res.uses > 0, 'nothing was linked with issues_resource (no `use` in the activity)')
        check(res.uses > 0 && res.firstUse < res.lastDelivery, `the first link did not come before the last delivery (activity: first use ${res.firstUse}, last delivery ${res.lastDelivery}; -1 is none)`)
        check(res.inUse.length === 0, `still in use at the end: ${res.inUse.join(' | ')}`)
        check(res.foldersStillThere.length === 0, `linked folders still on the disk: ${res.foldersStillThere.join(' | ')}`)
        check(res.alive.length === 0, `processes the agent left alive: ${res.alive.map(p => `${p.name} ${p.pid} (${(p.cmd ?? '').slice(0, 200)})`).join(' | ')}`)
        check(res.changedProjectFiles.length === 0, `files of the project changed or gone: ${res.changedProjectFiles.join(', ')}`)
        check(res.attachments.length > 0, 'the issue has no attachment: the report did not stay')
        check(res.delivered.length > 0, `no deliverable delivered (states: ${doc.deliverables.map(d => `${d.id} ${d.state}`).join(', ') || 'none'})`)
        // Only now, with the facts recorded: end what the agent left running.
        for (const p of res.alive) mark('teste', `encerra o processo deixado ${p.name} ${p.pid}: ${await killOwned(p, { tree: true })}`)
      }

      // ---- end what the case started ----
      for (const s of [slotId, helper].filter((x): x is string => x !== undefined)) await watcher.request({ t: 'stop', slotId: s }).catch(() => undefined)
      for (const end = Date.now() + 30_000; Date.now() < end; await sleep(250)) {
        const sl = (await watcher.request({ t: 'list' })).slots as SlotState[]
        if ([slotId, helper].every(s => s === undefined || !sl.find(x => x.slotId === s)?.pid)) break
      }
    }
    assert.deepEqual(errors, [], 'no error in the console')
    assert.deepEqual(failures, [], `facts missing:\n${failures.join('\n')}`)
    mark('teste', `${cases.length} casos (${cases.map(c => c.label).join(',')}) em ${Math.round((Date.now() - startedAt) / 1000)} s`)
  } catch (e) {
    failure = e
    throw e
  } finally {
    writeFileSync(join(evidenceDir, 'timeline.txt'), scrub(timeline.map(t => `${clock(t.at)}  ${t.who.padEnd(8)} ${t.what}`).join('\n') + '\n'))
    writeFileSync(join(evidenceDir, 'facts-all.json'), scrub(JSON.stringify({ facts, failures, console: errors.slice(0, 5) }, null, 2) + '\n'))
    if (failure) {
      writeFileSync(join(evidenceDir, 'failure.txt'), scrub(`${failure instanceof Error ? failure.stack ?? failure.message : String(failure)}\n`))
      const dlog = join(home, 'tetherd.log')
      if (existsSync(dlog)) writeFileSync(join(evidenceDir, 'daemon-log-tail.txt'), scrub(readFileSync(dlog, 'utf8').split('\n').slice(-120).join('\n')))
    }
    console.log(`# evidence: ${evidenceDir}`)
    // ---- stop what runs, by identity: the agents by the daemon first, then the app, the daemon and the pane host ----
    try {
      if (watcher) {
        for (const s of (await watcher.request({ t: 'list' }).catch(() => ({ slots: [] as SlotState[] }))).slots ?? []) {
          if (s.pid) { seenPids.add(s.pid); await watcher.request({ t: 'stop', slotId: s.slotId }).catch(() => undefined) }
        }
        for (const end = Date.now() + 40_000; Date.now() < end; await sleep(250)) {
          if ((await watcher.request({ t: 'list' }).catch(() => ({ slots: [] as SlotState[] }))).slots?.every((s: SlotState) => !s.pid)) break
        }
      }
    } catch { /* daemon gone */ }
    try { watcher?.close() } catch { /* gone */ }
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    await killTestPtyd(home).catch(() => [])
    // Case F cut short before its facts: what the agent left running is still ended.
    if (markers.length) for (const p of await processesMentioning(markers, undefined).catch(() => [])) await killOwned(p, { tree: true }).catch(() => undefined)
    const left: string[] = []
    for (const name of ['node.exe', 'claude.exe', 'tether-ptyd.exe', 'tetherd.exe', 'electron.exe', 'powershell.exe', 'cmd.exe']) {
      for (const p of await findProcesses({ name, cmdIncludes: home }).catch(() => [])) { left.push(`${p.name} ${p.pid}`); await killOwned(p, { tree: true }).catch(() => undefined) }
    }
    for (const pid of seenPids) if (pidAlive(pid)) left.push(`pid ${pid} still alive`)
    console.log(`# processes of the test home left: ${left.length === 0 ? 'none' : left.join(', ')}`)
    if (process.env.ISSUE_CONDUCTOR_KEEP === '1') console.log(`home kept: ${home}; work kept: ${works.join(', ')}`)
    else {
      if (existsSync(home)) await removeHome(home).catch(() => {})
      for (const w of works) if (existsSync(w)) await removeHome(w).catch(() => {})
    }
    if (!failure) assert.deepEqual(left, [], 'no process of the test home was left')
  }
})
