// A skill ships inside a compiled app, so it must stand alone: no path of any machine, no source path, no link out of its own
// folder, and nothing that breaks when a skill tied to an extension is absent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, isAbsolute } from 'node:path'
import { tmpdir } from 'node:os'
import { claudeSkills, soulSkills, SOUL_SHARED_FOLDERS_ENV } from '../../src/agents/skills.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { loadSkills, skillsVersion } from '../../src/exec/ops-agents.ts'
import { forActiveExtensions, libraryDir } from '../../extensions/skills/daemon.ts'
import { AGENT_VERBS } from '../../extensions/for-agents/daemon/verbs.ts'
import type { LaunchPlan } from '../../src/agents/types.ts'

const plan = (): LaunchPlan => ({ command: 'agent', args: ['--settings', 's.json', 'hello'], cwd: '.', env: {} })
const inline = createExecutor({ mode: 'inline' })
const NEW_SKILLS: Record<string, string | undefined> = { vision: undefined, engineer: undefined, conduct: undefined, 'conduct-desk': 'for-agents' }
const skillsOf = () => loadSkills(libraryDir())
const bodyOf = (text: string): string => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
const textOf = (name: string): string => readFileSync(join(libraryDir(), name, 'SKILL.md'), 'utf8')

// The rule: what in a markdown text ties it to a machine, to the source tree or to something outside its own folder.
export function outsideRefs(text: string, file: string, skillDir: string): string[] {
  const out: string[] = []
  const grab = (re: RegExp): void => { for (const m of text.matchAll(re)) out.push(m[0]) }
  grab(/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s`'")\]]*/g) // a drive letter; `tether://` has a letter right before it
  grab(/(?<![\w/])\/(?:home|Users|mnt)\/[^\s`'")\]]*/g)
  grab(/(?<![\w])~\/[^\s`'")\]]*/g)
  grab(/file:\/\/[^\s`'")\]]*/g)
  grab(/(?<![\w/.-])(?:src|extensions|app|test|docs)\/[\w.-]+[^\s`'")\]]*/g) // source paths of the repo
  for (const m of text.matchAll(/\]\(([^)\s]*)/g)) {
    const target = m[1]!
    if (target.startsWith('#') || target.startsWith('tether://')) continue
    const path = target.split(/[#?]/)[0]!
    const abs = resolve(dirname(file), path)
    const inside = !/^[a-z][a-z0-9+.-]*:/i.test(path) && !isAbsolute(path) && !relative(skillDir, abs).startsWith('..') && !isAbsolute(relative(skillDir, abs))
    if (!(path && inside && existsSync(abs) && statSync(abs).isFile())) out.push(`](${target})`)
  }
  return out
}

const mdFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? mdFiles(join(dir, e.name)) : e.name.endsWith('.md') ? [join(dir, e.name)] : [])

test('the four conduct skills are in the catalogue and in both delivered copies', async () => {
  const skills = skillsOf()
  const home = mkdtempSync(join(tmpdir(), 'home-'))
  const bundle = { skills, home, version: skillsVersion(skills), exec: inline }
  const soulDir = (await soulSkills.inject(plan(), bundle)).env[SOUL_SHARED_FOLDERS_ENV]!
  const claudeDir = (await claudeSkills.inject(plan(), bundle)).args[1]!
  for (const [name, extension] of Object.entries(NEW_SKILLS)) {
    const s = skills.find(x => x.name === name)
    assert.ok(s, name)
    assert.equal(s.agents, undefined, name)
    assert.equal(s.extension, extension, name)
    for (const dir of [claudeDir, soulDir]) assert.ok(existsSync(join(dir, 'skills', name, 'SKILL.md')), `${name} in ${dir}`)
  }
})

test('with every extension off, vision, engineer and conduct stay and conduct-desk goes', () => {
  const skills = skillsOf()
  const names = forActiveExtensions(skills, 'v', () => false).skills.map(s => s.name)
  for (const n of ['vision', 'engineer', 'conduct']) assert.ok(names.includes(n), n)
  assert.ok(!names.includes('conduct-desk'))
})

test('each of the four has at most 120 lines', () => {
  for (const name of Object.keys(NEW_SKILLS)) {
    const lines = textOf(name).split(/\r?\n/).length
    assert.ok(lines <= 120, `${name}: ${lines} lines`)
  }
})

test('each description carries phrases a person would say', () => {
  const phrases: Record<string, string[]> = {
    vision: ['eu queria que', 'tive uma ideia'],
    engineer: ['temos um problema', 'planeja isso'],
    conduct: ['toca isso até o fim', 'segue sozinho'],
    'conduct-desk': ['assume a mesa', 'comanda os agentes'],
  }
  const skills = skillsOf()
  for (const [name, list] of Object.entries(phrases)) {
    const d = skills.find(s => s.name === name)!.description.toLowerCase()
    for (const p of list) assert.ok(d.includes(p), `${name}: "${p}"`)
  }
})

test('the rule itself bites: bad samples are refused, good ones accepted', () => {
  const dir = join(libraryDir(), 'todo')
  const file = join(dir, 'SKILL.md')
  for (const bad of ['C:/x/y.md', 'D:\\x', '/home/ana/x', '~/x', 'file:///x', '[a](../other/SKILL.md)', '[a](https://x.y)', 'src/core/event.ts']) {
    assert.ok(outsideRefs(`see ${bad} here`, file, dir).length > 0, bad)
  }
  for (const good of ['tether://issue/i_ab', 'node "$TETHER_CLI" patrol', '[a](#b)']) {
    assert.deepEqual(outsideRefs(`see ${good} here`, file, dir), [], good)
  }
})

test('the library (but tether-dev) has no machine path and no link out of its folder', () => {
  // Made-up examples of an argument, not real places. Exact pieces, by skill.
  const EXAMPLES: Record<string, string[]> = {
    efforts: ['C:\\\\caminho\\\\absoluto\\\\relatorio.pdf', 'C:\\\\repos\\\\app'],
    issue: ['C:/…/relatorio.pdf'],
    todo: ['d:/my-note.md'],
  }
  // tether-dev is skipped: it is about the tether's own source, so source paths are its subject.
  for (const s of skillsOf()) {
    if (s.name === 'tether-dev') continue
    const dir = join(libraryDir(), s.name)
    const allowed = new Set(EXAMPLES[s.name] ?? [])
    for (const f of mdFiles(dir)) {
      const bad = outsideRefs(readFileSync(f, 'utf8'), f, dir).filter(p => !allowed.has(p))
      assert.deepEqual(bad, [], `${s.name}/${relative(dir, f)}`)
    }
  }
})

test('the bodies cite only skills that exist, and name an extension skill only on a conditional line', () => {
  const skills = skillsOf()
  const byName = new Map(skills.map(s => [s.name, s]))
  for (const name of Object.keys(NEW_SKILLS)) {
    const own = byName.get(name)!.extension
    for (const line of bodyOf(textOf(name)).split(/\r?\n/)) {
      for (const m of line.matchAll(/skill `([^`]+)`/g)) assert.ok(byName.has(m[1]!), `${name}: skill ${m[1]} does not exist`)
      for (const m of line.matchAll(/`([a-z][a-z-]*)`/g)) {
        const other = byName.get(m[1]!)
        if (!other?.extension || other.extension === own) continue
        assert.ok(line.includes(`tem a skill \`${other.name}\``), `${name}: unconditional mention of ${other.name}: ${line}`)
      }
    }
  }
})

test('every agents_<verb> cited by conduct and conduct-desk is a real verb, with the parameters used', () => {
  type Schema = { properties?: Record<string, unknown> }
  const verbs = new Map(AGENT_VERBS.map(v => [v.name, Object.keys((v.input as Schema).properties ?? {})]))
  for (const name of ['conduct', 'conduct-desk']) {
    for (const m of textOf(name).matchAll(/agents_([a-z_]+)/g)) {
      assert.ok(verbs.has(m[1]!.replaceAll('_', '-')), `${name}: agents_${m[1]}`)
    }
  }
  for (const p of ['brief', 'model', 'effort']) assert.ok(verbs.get('open')!.includes(p), `open ${p}`)
  for (const p of ['guia', 'file']) assert.ok(verbs.get('compact')!.includes(p), `compact ${p}`)})

test('no skill of the library names someone of this house', () => {
  // Names of the people of this house must not reach the customer through a skill's text.
  const HOUSE = /\b(guga|francine|atrium|souless)\b/i
  assert.ok(HOUSE.test('a Guga'), 'the rule catches a name that is there')
  for (const s of skillsOf()) {
    for (const f of mdFiles(join(libraryDir(), s.name))) {
      const m = readFileSync(f, 'utf8').match(HOUSE)
      assert.equal(m, null, `${s.name}/${relative(libraryDir(), f)} names "${m?.[0]}"`)
    }
  }
})
