// Ratchet: the close/clean of the agent-resources pads is one, in the mold (app/renderer/resource-pad*.ts): one row action
// bar, one confirm (resource-pad-confirm.ts), one undo line, and the verbs Fechar, Limpar and Apagar. The checks:
//   A. the mold's code says neither "Esquecer" nor "lixeira" (texts and names; comments never count);
//   B. no resource pad (extensions/browser, computer, processes) builds its own close or confirm UI nor uses those words: a
//      text with "Esquecer" or "lixeira", a function that builds a close/forget/clean question (`closeTabDialog`,
//      `forgetConfirm`…), a class of its own confirm box (`confirm-box`), or the word set for its own forget question;
//   C. what a pad still does today is listed below (the pads adopt the mold one by one): the list only shrinks. A finding not
//      listed fails; a listed one that is gone fails too, so the list is cut in the same commit that adopts.
// The code is read with TypeScript's parser (comments never count).
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const PADS = ['extensions/browser', 'extensions/computer', 'extensions/processes']
const MOLD_DIR = 'app/renderer'

/** What a pad still has of its own close/confirm, file → findings. Shrinks as each pad adopts the mold; never grows. */
const KNOWN: Record<string, readonly string[]> = {
  'extensions/browser/pad-rules.ts': ['word:lixeira'],
  'extensions/browser/resource-adapter.ts': ['word:lixeira'],
  'extensions/browser/tab-actions.ts': ['builder:CLOSE_TAB_SITUATION', 'builder:closeNeedsConfirm', 'builder:closeTabDialog'],
  'extensions/computer/session-rules.ts': ['word:lixeira'],
  'extensions/processes/pad-records.ts': ['word:lixeira'],
  'extensions/processes/pad-row-actions.ts': ['class:confirm-box'],
  'extensions/processes/proc-rules.ts': ['builder:FORGET_CONFIRM', 'word:esquecer', 'word:lixeira'],
}

const WORD = /esquecer|lixeira/gi
/** A function that builds a question before closing, forgetting or cleaning: the mold's confirm is the only one. */
const BUILDER = /^(close|forget|clean|clear|remove|delete)\w*(Dialog|Confirm|Question|Situation)$/i
const CONFIRM_CLASS = /(^|[^\w-])([\w-]*confirm-box)([^\w-]|$)/

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) walk(rel, out)
    else if (/\.(ts|tsx|mts)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}

/** Every identifier, declared function name and string of the code, comments left out. */
function words(file: string, text: string): { names: string[]; decls: string[]; strings: string[] } {
  const names: string[] = [], decls: string[] = [], strings: string[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) names.push(n.text)
    else if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) strings.push(n.text)
    if ((ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n) || ts.isMethodDeclaration(n)) && n.name && ts.isIdentifier(n.name)) decls.push(n.name.text)
    ts.forEachChild(n, visit)
  }
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS))
  return { names, decls, strings }
}

/** The findings of one file, sorted: 'word:lixeira', 'builder:closeTabDialog', 'class:confirm-box'. */
export function findings(file: string, text: string): string[] {
  const { names, decls, strings } = words(file, text)
  const out = new Set<string>()
  for (const s of [...strings, ...names]) for (const m of s.matchAll(WORD)) out.add(`word:${m[0].toLowerCase()}`)
  for (const d of decls) if (BUILDER.test(d)) out.add(`builder:${d}`)
  for (const s of strings) { const m = CONFIRM_CLASS.exec(s); if (m) out.add(`class:${m[2]!.replace(/^[\w]+-(?=confirm-box)/, '')}`) }
  return [...out].sort()
}

test('the detector: words in texts, a question builder, an own confirm box; comments never count', () => {
  assert.deepEqual(findings('x.ts', "const a = 'Esquecer manda para a lixeira'"), ['word:esquecer', 'word:lixeira'])
  assert.deepEqual(findings('x.ts', '// Esquecer, lixeira\nconst a = 1'), [], 'comments do not count')
  assert.deepEqual(findings('x.ts', 'export function closeTabDialog() { return 1 }'), ['builder:closeTabDialog'])
  assert.deepEqual(findings('x.ts', 'const forgetConfirm = () => 1'), ['builder:forgetConfirm'])
  assert.deepEqual(findings('x.ts', "b.className = 'pr-confirm-box'"), ['class:confirm-box'])
  assert.deepEqual(findings('x.ts', "const t = 'Fechar'; const confirmFor = 1"), [], 'the mold\'s verbs and names are fine')
})

test('A. the mold says neither "Esquecer" nor "lixeira"', () => {
  const mold = readdirSync(join(ROOT, MOLD_DIR)).filter(f => /^resource-pad.*\.ts$/.test(f)).map(f => `${MOLD_DIR}/${f}`)
  assert.ok(mold.length >= 4, `the mold's files: ${mold.join(', ')}`)
  for (const f of mold) {
    const words = findings(f, readFileSync(join(ROOT, f), 'utf8')).filter(x => x.startsWith('word:'))
    assert.deepEqual(words, [], f)
  }
})

test('B/C. no resource pad builds its own close or confirm, nor uses those words, beyond what is listed (the list only shrinks)', () => {
  const found: Record<string, string[]> = {}
  for (const dir of PADS) for (const f of walk(dir)) {
    const list = findings(f, readFileSync(join(ROOT, f), 'utf8'))
    if (list.length) found[f] = list
  }
  for (const [f, list] of Object.entries(found)) {
    const known = new Set(KNOWN[f] ?? [])
    const fresh = list.filter(x => !known.has(x))
    assert.deepEqual(fresh, [], `${f}: the close/confirm is the mold's (resource-pad.ts manage, confirm()); the verbs are Fechar, Limpar, Apagar`)
  }
  for (const [f, list] of Object.entries(KNOWN)) {
    const now = new Set(found[f] ?? [])
    const gone = list.filter(x => !now.has(x))
    assert.deepEqual(gone, [], `${f}: gone from the code, cut it from KNOWN`)
  }
})
