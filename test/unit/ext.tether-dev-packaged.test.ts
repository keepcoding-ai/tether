// The tether-dev skill and the knot agent in an INSTALLED tether (no clone): the electron-builder file filter keeps the whole
// skills library although "!**/*.md" drops every other .md, and what the filter lets through is enough for the skill to be
// loaded, assembled for each CLI and read by an agent (references resolve, nothing points into the author's own tree).
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { forActiveExtensions } from '../../extensions/skills/daemon.ts'
import { skillsPromptText } from '../../src/agents/skills.ts'
import { loadSkills, materializeSkills, skillsVersion } from '../../src/exec/ops-agents.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const LIBRARY = join(ROOT, 'extensions', 'skills', 'library')
const SKILL = 'tether-dev'
const builder = createRequire(createRequire(import.meta.url).resolve('app-builder-lib/out/fileMatcher.js'))
interface Matcher { from: string; createFilter(): (file: string, stat: unknown) => boolean }
const { getMainFileMatchers } = builder('./fileMatcher.js') as { getMainFileMatchers(...args: unknown[]): Matcher[] }

/** The matchers electron-builder itself makes of electron-builder.yml, its own exclusions (`.d.ts` among them) included. */
function packageMatchers(): Matcher[] {
  const config = (builder('js-yaml') as { load(text: string): { directories: { output: string } } }).load(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8'))
  const info = { projectDir: ROOT, buildResourcesDir: 'build', isPrepackedAppAsar: false, config, debugLogger: { isEnabled: false } }
  return getMainFileMatchers(ROOT, join(tmpdir(), 'unused'), (s: string) => s, {}, { info }, resolve(ROOT, config.directories.output), false)
}

/** Every file under `dir`, as absolute paths. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)])
}

const keeps = (() => {
  const filters = packageMatchers().map(m => ({ from: m.from, filter: m.createFilter() }))
  return (file: string): boolean => filters.some(m => !relative(m.from, file).startsWith('..') && m.filter(file, statSync(file)))
})()

const made: string[] = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })

// What the packaged tether has of the library: only what the filter lets through, under the unpacked path.
const installed = mkdtempSync(join(tmpdir(), 'tether-packaged-'))
made.push(installed)
const library = join(installed, 'resources', 'app.asar.unpacked', 'extensions', 'skills', 'library')
for (const file of filesUnder(LIBRARY).filter(keeps)) {
  const to = join(library, relative(LIBRARY, file))
  mkdirSync(dirname(to), { recursive: true })
  cpSync(file, to)
}

const relFiles = (dir: string): string[] => filesUnder(dir).map(f => relative(dir, f).split('\\').join('/')).sort()
const mount = (layout: 'claude-plugin' | 'shared'): string => {
  const skills = loadSkills(library)
  const { skills: kept, version } = forActiveExtensions(skills, skillsVersion(skills), id => id === SKILL)
  const target = join(mkdtempSync(join(installed, 'mount-')), 'p')
  return materializeSkills({ target, version, layout, skills: kept.map(s => ({ name: s.name, dir: s.dir })), pluginJson: '{}' })
}
const mounts = { 'claude-plugin': mount('claude-plugin'), shared: mount('shared') }
const skillDirOf = (root: string): string => join(root, 'skills', SKILL)

describe('the package filter of electron-builder.yml', () => {
  test('every file of the skills library goes into the package', () => {
    const all = filesUnder(LIBRARY)
    assert.ok(all.length > 5)
    assert.deepEqual(all.filter(f => !keeps(f)).map(f => relative(ROOT, f)), [])
  })

  test('a .md outside the library stays out of the package', () => {
    const readme = join(ROOT, 'extensions', 'codewhale', 'README.md')
    assert.ok(existsSync(readme))
    assert.equal(keeps(readme), false)
  })
})

describe('tether-dev without the clone', () => {
  test('the copy holds the whole skill, references included, as in the source', () => {
    const source = relFiles(join(LIBRARY, SKILL))
    assert.ok(source.some(f => f.startsWith('references/')))
    assert.deepEqual(relFiles(join(library, SKILL)), source)
  })

  for (const layout of ['claude-plugin', 'shared'] as const) {
    test(`${layout}: references are mounted with the same files as the source`, () => {
      const dir = skillDirOf(mounts[layout])
      assert.deepEqual(relFiles(join(dir, 'references')), relFiles(join(LIBRARY, SKILL, 'references')))
      assert.ok(existsSync(join(dir, 'SKILL.md')))
    })
  }

  const cited = (text: string): string[] => [...new Set([...text.matchAll(/references\/([\w.-]+\.md)/g)].map(m => m[1]!))]
  const folders: [string, string][] = [['claude-plugin', skillDirOf(mounts['claude-plugin'])], ['shared', skillDirOf(mounts.shared)], ['library copy', join(library, SKILL)]]
  for (const [name, dir] of folders) {
    test(`${name}: what the skill and knot cite exists, links resolve, nothing points into the author's tree`, () => {
      // The shared layout has no agents folder: the library copy's knot.md stands in for it.
      const knot = name === 'claude-plugin' ? join(dir, '..', '..', 'agents', 'knot.md') : join(library, SKILL, 'agents', 'knot.md')
      const citedFiles = cited(readFileSync(join(dir, 'SKILL.md'), 'utf8') + '\n' + readFileSync(knot, 'utf8'))
      assert.ok(['core.md', 'janela-leve.md', 'menu-e-barra-conceito.md'].every(f => citedFiles.includes(f)), `cited: ${citedFiles.join(', ')}`)
      for (const f of citedFiles) assert.ok(existsSync(join(dir, 'references', f)), `references/${f} exists`)

      for (const file of filesUnder(join(dir, 'references')).filter(f => f.endsWith('.md'))) {
        for (const m of readFileSync(file, 'utf8').matchAll(/\]\((?!https?:|mailto:|#)([^)\s#]+)(?:#[^)\s]*)?\)/g)) {
          const to = resolve(dirname(file), m[1]!)
          assert.ok(!relative(dir, to).startsWith('..'), `${relative(dir, file)}: ${m[1]} leaves the skill folder`)
          assert.ok(existsSync(to), `${relative(dir, file)}: ${m[1]} exists`)
        }
      }

      // No orphan reference: each one is cited by SKILL.md or linked from another reference.
      const refs = filesUnder(join(dir, 'references')).filter(f => f.endsWith('.md'))
      const skillText = readFileSync(join(dir, 'SKILL.md'), 'utf8')
      const linked = new Set<string>()
      for (const file of refs) {
        for (const m of readFileSync(file, 'utf8').matchAll(/\]\((?!https?:|mailto:|#)([^)\s#]+)(?:#[^)\s]*)?\)/g)) {
          const to = resolve(dirname(file), m[1]!)
          if (to !== file) linked.add(to)
        }
      }
      for (const file of refs) {
        assert.ok(cited(skillText).includes(basename(file)) || linked.has(file), `${relative(dir, file)} is an orphan reference`)
      }

      for (const file of [...filesUnder(dir), knot]) {
        const text = readFileSync(file, 'utf8')
        assert.ok(!/\bmind\/|\.systems\/|atrium|core-ui/i.test(text), `${relative(dir, file)} cites the author's own tree`)
      }
    })

    test(`${name}: code paths in references carry the "só com o clone" notice at the top`, () => {
      for (const file of filesUnder(join(dir, 'references')).filter(f => f.endsWith('.md'))) {
        const text = readFileSync(file, 'utf8')
        if (!/(?:^|[\s`(])(?:app|src|extensions|test|docs)\//m.test(text)) continue
        assert.match(text.split(/\r?\n/).slice(0, 5).join('\n'), /só com o clone/, relative(dir, file))
      }
    })
  }

  test('skillsPromptText: the index points at a SKILL.md on disk; the whole text gives a folder that resolves references', () => {
    const skills = loadSkills(library).filter(s => s.name === SKILL)
    assert.equal(skills.length, 1)
    const index = skillsPromptText(skills, 10)
    const path = /instruções: (.+SKILL\.md)/.exec(index)?.[1]
    assert.ok(path && existsSync(path), `index path: ${path}`)
    assert.ok(path.includes('resources/app.asar.unpacked/extensions/skills/library'))

    const whole = skillsPromptText(skills, 10_000_000)
    const folder = /<skill name="tether-dev" folder="([^"]+)">/.exec(whole)?.[1]
    assert.ok(folder && existsSync(folder), `folder: ${folder}`)
    assert.ok(existsSync(join(folder, 'references', 'core.md')))
  })
})
