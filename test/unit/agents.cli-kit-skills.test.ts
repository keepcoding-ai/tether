// Agent CLI kit, skills strategies: a plugin dir, a shared folder, the `.agents/skills`-like folder of SKILL.md folders and the
// system prompt fallback, all under <TETHER_HOME>/skills/<agent>/ and honouring each skill's `agents:` restriction.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { tmpdir } from 'node:os'
import { deliverFolder, pluginDirSkills, promptSkills, sharedFolderSkills, skillsDirSkills } from '../../src/agents/cli-kit/index.ts'
import type { SkillBundle } from '../../src/agents/skills.ts'
import type { LaunchPlan } from '../../src/agents/types.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { loadSkills, skillsVersion } from '../../src/exec/ops-agents.ts'

const plan = (env: Record<string, string> = {}): LaunchPlan => ({ command: 'cli', args: ['--x', 'hello'], cwd: '.', env })
const exec = createExecutor({ mode: 'inline' })

function library(): string {
  const lib = mkdtempSync(join(tmpdir(), 'clikit-lib-'))
  const add = (name: string, extra = '') => {
    mkdirSync(join(lib, name))
    writeFileSync(join(lib, name, 'SKILL.md'), `---\nname: ${name}\ndescription: d ${name}\n${extra}---\n\nbody ${name}\n`)
  }
  add('todo')
  add('only-claude', 'agents: claude\n')
  add('whale-too', 'agents: claude, whale\n')
  return lib
}
const bundle = (): SkillBundle => {
  const skills = loadSkills(library())
  return { skills, home: mkdtempSync(join(tmpdir(), 'clikit-home-')), version: skillsVersion(skills), exec }
}

describe('cli-kit skills', () => {
  test('pluginDirSkills: a plugin under the home, first on the line, with its own name', async () => {
    const b = bundle()
    const out = await pluginDirSkills({ agent: 'oclaude', plugin: 'tether' }).inject(plan(), b)
    assert.equal(out.args[0], '--plugin-dir')
    const dir = out.args[1]!
    assert.equal(dir, join(b.home, 'skills', 'oclaude', 'tether'))
    assert.equal(JSON.parse(readFileSync(join(dir, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'tether')
    assert.ok(existsSync(join(dir, 'skills', 'todo', 'SKILL.md')))
    assert.ok(!existsSync(join(dir, 'skills', 'only-claude')))
    assert.deepEqual(out.args.slice(2), plan().args)
  })

  test('sharedFolderSkills: the root folder appended to an env var', async () => {
    const b = bundle()
    const out = await sharedFolderSkills({ agent: 'whale', deliver: { env: 'SHARED', append: true } }).inject(plan({ SHARED: 'C:/mine' }), b)
    const root = join(b.home, 'skills', 'whale')
    assert.equal(out.env.SHARED, `C:/mine${delimiter}${root}`)
    assert.ok(existsSync(join(root, 'skills', 'whale-too', 'SKILL.md')))
    assert.ok(!existsSync(join(root, 'skills', 'only-claude')))
  })

  test('skillsDirSkills: the folder of SKILL.md folders itself, by flag or by the engine own callback', async () => {
    const b = bundle()
    const byFlag = await skillsDirSkills({ agent: 'whale', deliver: { flag: '--skills-dir' } }).inject(plan(), b)
    const dir = join(b.home, 'skills', 'whale', 'skills')
    assert.deepEqual(byFlag.args.slice(0, 2), ['--skills-dir', dir])
    assert.ok(existsSync(join(dir, 'todo', 'SKILL.md')))
    let seen = ''
    const byCb = await skillsDirSkills({ agent: 'whale', deliver: { custom: (p, d) => { seen = d; return { ...p, env: { ...p.env, SK: d } } } } }).inject(plan(), b)
    assert.equal(seen, dir)
    assert.equal(byCb.env.SK, dir)
  })

  test('promptSkills: only the skills meant for the agent, after the flag, at the end', async () => {
    const out = await promptSkills({ agent: 'whale', flag: '--append-system-prompt' }).inject(plan(), bundle())
    assert.equal(out.args.at(-2), '--append-system-prompt')
    assert.match(out.args.at(-1)!, /whale-too/)
    assert.doesNotMatch(out.args.at(-1)!, /only-claude/)
  })

  test('no skill for the agent: the plan is returned as it is', async () => {
    const b = { ...bundle(), skills: loadSkills(library()).filter((s) => s.name === 'only-claude') }
    const p = plan()
    for (const s of [pluginDirSkills({ agent: 'x' }), sharedFolderSkills({ agent: 'x', deliver: { env: 'E' } }), skillsDirSkills({ agent: 'x', deliver: { flag: '-s' } }), promptSkills({ agent: 'x', flag: '-p' })]) {
      assert.equal(await s.inject(p, b), p)
    }
  })

  test('deliverFolder: trailing flag and an env var that replaces', async () => {
    assert.deepEqual((await deliverFolder(plan(), 'D', { flag: '-S', leading: false })).args, ['--x', 'hello', '-S', 'D'])
    assert.equal((await deliverFolder(plan({ E: 'old' }), 'D', { env: 'E' })).env.E, 'D')
  })
})

describe('cli-kit skills: the skills own agents', () => {
  const withAgent = () => {
    const lib = library()
    mkdirSync(join(lib, 'todo', 'agents'))
    writeFileSync(join(lib, 'todo', 'agents', 'helper.md'), '---\nname: helper\ndescription: h\n---\nHelp.\n')
    const skills = loadSkills(lib)
    return { skills, home: mkdtempSync(join(tmpdir(), 'clikit-home-')), version: skillsVersion(skills), exec } as SkillBundle
  }

  test('skillsDirSkills with subagents: agents/<name>.md in the root, the root handed over too, the skills folder as before', async () => {
    const b = withAgent()
    const out = await skillsDirSkills({ agent: 'x', deliver: { flag: '--skill', leading: false }, subagents: { format: 'files', deliver: { flag: '-e', leading: false } } }).inject(plan(), b)
    const root = join(b.home, 'skills', 'x')
    assert.deepEqual(out.args, ['--x', 'hello', '--skill', join(root, 'skills'), '-e', root])
    assert.ok(existsSync(join(root, 'agents', 'helper.md')))
    assert.ok(!existsSync(join(root, 'skills', 'todo', 'agents')))
  })

  test('without a skill bringing agents the root is not handed over; without the option no agents are written', async () => {
    const opts = { agent: 'x', deliver: { flag: '--skill', leading: false }, subagents: { format: 'files' as const, deliver: { flag: '-e', leading: false } } }
    const out = await skillsDirSkills(opts).inject(plan(), bundle())
    assert.deepEqual(out.args, ['--x', 'hello', '--skill', join(out.args[3]!)])
    const b = withAgent()
    const plain = await skillsDirSkills({ agent: 'x', deliver: { flag: '--skill', leading: false } }).inject(plan(), b)
    assert.equal(plain.args.length, 4)
    assert.ok(!existsSync(join(b.home, 'skills', 'x', 'agents')))
    const shared = await sharedFolderSkills({ agent: 'y', deliver: { env: 'E' } }).inject(plan(), b)
    assert.ok(!existsSync(join(shared.env.E!, 'agents')))
  })
})
