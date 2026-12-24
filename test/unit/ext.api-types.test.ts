// The types of the extension API for who has only the installed tether (scripts/ext-api-types.mjs): the file the skill carries is
// the one the API gives now, it stands alone, and a surface does not change under the same version.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { EXTENSION_API } from '../../app/shared/ext-manifest.ts'
import { sourceCites } from '../source-cites.ts'

interface Generated { text: string; surface: string; version: string }
interface Generator {
  OUT: string
  generate(sourceOf?: (file: string) => string): Generated
  problemOf(existing: string | undefined, fresh: Generated): { refused: boolean; message: string } | undefined
}

const ROOT = resolve(import.meta.dirname, '..', '..')
const { OUT, generate, problemOf } = await import(pathToFileURL(join(ROOT, 'scripts', 'ext-api-types.mjs')).href) as Generator
const fresh = generate()
const path = join(ROOT, OUT)
const saved = existsSync(path) ? readFileSync(path, 'utf8') : undefined

/** The file as it would be with one text of one source in the place of another. */
const edited = (file: string, from: string, to: string): Generated => generate(f => {
  const text = readFileSync(join(ROOT, f), 'utf8').replaceAll('\r\n', '\n')
  if (f !== file) return text
  assert.equal(text.split(from).length, 2, `${file}: ${from}`)
  return text.replace(from, () => to)
})

/** The text of an interface's declaration. */
const bodyOf = (name: string): string => new RegExp(`^export interface ${name}\\b[\\s\\S]*?^}`, 'm').exec(fresh.text)?.[0] ?? assert.fail(`${name} is not in the file`)

test('the file of the skill is what the API gives now', () => {
  const problem = problemOf(saved, fresh)
  if (problem) assert.fail(problem.message)
})

describe('the file stands alone', () => {
  const source = ts.createSourceFile('tether-ext.d.ts', fresh.text, ts.ScriptTarget.Latest, true)

  test('it parses, imports nothing, and has each name once', () => {
    assert.deepEqual((source as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics, [])
    const names = source.statements.map(s => {
      assert.ok(ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s), s.getText(source).slice(0, 80))
      return s.name.text
    })
    assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [])
    for (const root of ['ExtensionManifest', 'TetherUi', 'TetherMain', 'TetherDaemon', 'UiKit', 'PaneWork']) assert.ok(names.includes(root), root)
  })

  test('the first lines say what it is, its version, and what each half gets, and no source path', () => {
    const head = saved!.split(/\r?\n/).slice(0, 4).join('\n')
    for (const half of ['manifest.json', 'renderer.js', 'main.js', 'daemon.js']) assert.ok(head.includes(half), half)
    assert.ok(head.includes(`Extension API ${EXTENSION_API.major}.${EXTENSION_API.minor} `))
    assert.deepEqual(sourceCites(saved!), [])
  })

  test('a comment that names a source file: a place in parentheses goes, a sentence that leans on one stops it', () => {
    const KIT = 'app/renderer/ext-kit.ts'
    const FROM = "/** The app's select, the one"
    assert.match(edited(KIT, FROM, "/** The app's select (app/renderer/select-button.ts createSelect), the one").text, /\/\*\* The app's select, the one/)
    assert.throws(() => edited(KIT, FROM, "/** As select-button.ts makes it, the one"), /cita o código do tether/)
  })

  test('what only the product\'s extensions may use is told, not offered', () => {
    for (const [type, members] of [['ExtensionManifest', ['devOnly', 'retired', 'daemonWhen', 'migrations']], ['TetherDaemon', ['doctor', 'traces', 'register']]] as const) {
      const body = bodyOf(type)
      for (const member of members) {
        assert.match(body, new RegExp(`// \`${member}\`: only the tether's own extensions\\.`), `${type}.${member}`)
        assert.doesNotMatch(body, new RegExp(`^\\s*${member}\\b`, 'm'), `${type}.${member}`)
      }
    }
    assert.doesNotMatch(fresh.text, /\bmind\/|\.systems\/|atrium|core-ui/i)
  })
})

describe('the file leaks nothing of the house', () => {
  /** What must not reach a customer: people and house names, machine paths, and the codes of the plans (a phase, a section, a slice). */
  const LEAKS = [/\b(guga|gugac|gustavo|codr|bancada|atrium|temper|knot|tether-god)\b/i, /(?<![A-Za-z])[A-Za-z]:[\\/]|\bUsers[\\/]|AppData|\/home\/\w/, /§|\b[FPMCN]\d{1,2}\b/]
  /** The first leak found in a text, the real keys (Shift+F10, F2) let through. */
  const leakOf = (text: string): string | undefined => {
    const clean = text.replaceAll('Shift+F10', '').replace(/\bF2\b/g, '')
    for (const re of LEAKS) { const hit = re.exec(clean); if (hit) return hit[0] }
  }

  test('neither the generated text nor the saved file', () => {
    assert.equal(leakOf(fresh.text), undefined)
    assert.equal(leakOf(saved ?? ''), undefined)
  })

  test('it bites: a name or a plan code put back in a source comment is found', () => {
    assert.equal(leakOf('see Shift+F10 and (F2)'), undefined)
    assert.equal(leakOf(edited('src/daemon/door/types.ts', '36 ✅ Ana', '36 ✅ Guga').text), 'Guga')
    assert.equal(leakOf(edited('src/daemon/door/types.ts', '36 ✅ Ana', '36 ✅ (F9 §4.8)').text), 'F9')
    assert.equal(leakOf('C:\\Users\\x'), 'C:\\')
  })
})

describe('a surface and its version', () => {
  const same = { ...fresh, text: `${fresh.text}\n` }
  const other = (version: string): Generated => ({ text: fresh.text.replace(`Extension API ${fresh.version}`, `Extension API ${version}`).replace(fresh.surface, '0'.repeat(16)), surface: '0'.repeat(16), version })
  const next = { minor: `${EXTENSION_API.major}.${EXTENSION_API.minor + 1}`, major: `${EXTENSION_API.major + 1}.0` }

  test('the same, in either end of line: nothing to do; only the comments changed: run the command', () => {
    assert.equal(problemOf(fresh.text, fresh), undefined)
    assert.equal(problemOf(fresh.text.replaceAll('\n', '\r\n'), fresh), undefined)
    assert.deepEqual([problemOf(fresh.text, same)?.refused, problemOf(undefined, fresh)?.refused], [false, false])
  })

  test('a surface that changed is refused until the version goes up', () => {
    const problem = problemOf(fresh.text, other(fresh.version))
    assert.equal(problem?.refused, true)
    for (const word of ['EXTENSION_API', '`minor`', '`major`', 'npm run ext-api:types']) assert.ok(problem!.message.includes(word), word)
    assert.equal(problemOf(other(next.minor).text, fresh)?.refused, true, 'it does not go back')
    for (const version of Object.values(next)) assert.equal(problemOf(fresh.text, other(version))?.refused, false, version)
  })

  const KIT = 'app/renderer/ext-kit.ts'
  const DISPOSABLE = '  disposable(undo: () => void): IDisposable\n'

  test('a comment, a separator and a new icon are not the surface; a member, its type and what it reaches are', () => {
    const same = [edited(KIT, '/** The app\'s select,', '/** The select,'), edited(KIT, DISPOSABLE, DISPOSABLE.replace('\n', ';\n')), edited('app/renderer/icons.ts', "  'lock-key': lockKey,", "  'lock-key': lockKey,\n  'lock-other': lockKey,")]
    for (const g of same) assert.deepEqual([g.surface, g.text === fresh.text], [fresh.surface, false])
    const changed = [edited(KIT, DISPOSABLE, `${DISPOSABLE}  more(): void\n`), edited(KIT, 'undo: () => void', 'undo: () => string'), edited('app/renderer/select-rules.ts', '  tip?: string\n', '  tip?: number\n')]
    for (const g of changed) assert.notEqual(g.surface, fresh.surface)
    const internal = edited('src/daemon/protocol.ts', '      perf?: PerfSnapshot\n', '      perf?: PerfSnapshot\n      more?: PerfSnapshot\n')
    assert.equal(internal.text, fresh.text, 'what tetherd answers to the app alone is not part of it')
  })

  test('a type that is not found, or is of a package nobody declared, stops it; two with one name get a name each', () => {
    const more = (type: string): string => `${DISPOSABLE}  more(): ${type}\n`
    assert.throws(() => edited(KIT, DISPOSABLE, more('Nowhere')), /tipo não achado: Nowhere/)
    assert.throws(() => edited(KIT, DISPOSABLE, more("import('electron').App")), /não é uma forma/)
    assert.throws(() => edited(KIT, DISPOSABLE, more('typeof createSelect')), /não é uma forma/)
    const used = edited(KIT, `${DISPOSABLE}}\n`, `${more('TabEmblem')}}\ninterface TabEmblem { mine: string }\n`)
    assert.match(used.text, /more\(\): TabEmblemOfExtKit\n/)
    assert.match(used.text, /export interface TabEmblemOfExtKit \{ mine: string \}/)
    assert.match(used.text, /export interface TabEmblemOfExtApi \{/)
  })

  test('a file that does not say what it was is not written over', () => {
    assert.equal(problemOf(fresh.text.replace(/^\/\/ Extension API.*$/m, ''), fresh)?.refused, true)
  })
})
