import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { claudeSkills, parseFrontmatter, soulSkills, systemPromptSkills, SKILLS_INLINE_MAX, SOUL_SHARED_FOLDERS_ENV } from '../../src/agents/skills.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { loadSkills, skillsVersion } from '../../src/exec/ops-agents.ts'
import { createSkillsMiddleware, forActiveExtensions, libraryDir } from '../../extensions/skills/daemon.ts'
import { CHANNEL_VERBS } from '../../extensions/channels/daemon/verbs.ts'
import { withMcpConfigFlag } from '../../src/agents/mcp.ts'
import type { LaunchPlan } from '../../src/agents/types.ts'
import type { SlotMeta } from '../../src/core/event.ts'

const plan = (): LaunchPlan => ({ command: 'agent', args: ['--settings', 's.json', 'hello'], cwd: '.', env: {} })
const inline = createExecutor({ mode: 'inline' })
const bundleOf = (home: string) => { const skills = loadSkills(libraryDir()); return { skills, home, version: skillsVersion(skills), exec: inline } }

test('the library ships todo with a valid frontmatter', () => {
  const skills = loadSkills(libraryDir())
  const todo = skills.find(s => s.name === 'todo')
  assert.ok(todo)
  assert.match(todo.description, /todo/i)
  assert.equal(parseFrontmatter('---\nname: x\ndescription: >-\n  a\n  b\n---\n')?.description, 'a b')
})

test('the library ships efforts for every agent, and claude gets it as /tether:efforts', async () => {
  const eff = loadSkills(libraryDir()).find(s => s.name === 'efforts')
  assert.ok(eff)
  assert.equal(eff.agents, undefined)
  assert.match(eff.description, /frente/i)
  const out = await claudeSkills.inject(plan(), bundleOf(mkdtempSync(join(tmpdir(), 'home-'))))
  assert.ok(existsSync(join(out.args[1]!, 'skills', 'efforts', 'SKILL.md')))
})

test('a folder whose name differs from its frontmatter is skipped', () => {
  const lib = mkdtempSync(join(tmpdir(), 'skills-'))
  mkdirSync(join(lib, 'a')); writeFileSync(join(lib, 'a', 'SKILL.md'), '---\nname: b\n---\n')
  const logs: string[] = []
  assert.deepEqual(loadSkills(lib, m => logs.push(m)), [])
  assert.equal(logs.length, 1)
})

test('claude: a `tether` plugin under the home, first on the command line, never touching ~/.claude', async () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'))
  const out = await claudeSkills.inject(plan(), bundleOf(home))
  assert.equal(out.args[0], '--plugin-dir')
  const dir = out.args[1]!
  assert.ok(dir.startsWith(home))
  assert.equal(JSON.parse(readFileSync(join(dir, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'tether')
  assert.ok(existsSync(join(dir, 'skills', 'todo', 'SKILL.md')))
  assert.deepEqual(out.args.slice(2), plan().args)
  // A variadic --mcp-config appended later does not swallow it.
  assert.deepEqual(withMcpConfigFlag(out, 'm.json').args.slice(-2), ['--mcp-config', 'm.json'])
})

test('soul: a shared folder appended to SOUL_CLI_SHARED_FOLDERS, args untouched', async () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'))
  const out = await soulSkills.inject(plan(), bundleOf(home))
  assert.deepEqual(out.args, plan().args)
  const dir = out.env[SOUL_SHARED_FOLDERS_ENV]!
  assert.ok(existsSync(join(dir, 'skills', 'todo', 'SKILL.md')))
  const again = await soulSkills.inject({ ...plan(), env: { [SOUL_SHARED_FOLDERS_ENV]: 'mine' } }, bundleOf(home))
  assert.ok(again.env[SOUL_SHARED_FOLDERS_ENV]!.startsWith('mine'))
})

test('fallback: the skills text with the agent system prompt flag', async () => {
  const out = await systemPromptSkills('--append-system-prompt').inject(plan(), bundleOf(mkdtempSync(join(tmpdir(), 'h-'))))
  assert.equal(out.args.at(-2), '--append-system-prompt')
  // The whole library is above SKILLS_INLINE_MAX (a command line has 32767 characters on Windows): an index that points at each SKILL.md.
  assert.match(out.args.at(-1)!, /- todo: [^\n]+\n  instruções: [^\n]+\/todo\/SKILL\.md/)
  assert.ok(out.args.at(-1)!.length <= SKILLS_INLINE_MAX)
  const small = await systemPromptSkills('--append-system-prompt').inject(plan(), { ...bundleOf(mkdtempSync(join(tmpdir(), 'h-'))), skills: [{ name: 'todo', description: 'd', dir: '.', text: '---\nname: todo\n---\nfaça\n' }] })
  assert.match(small.args.at(-1)!, /<skill name="todo" folder="\.">\nfaça\n<\/skill>/)
})

test('middleware: shells and agents without skills are untouched', async () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'))
  const mw = createSkillsMiddleware({ agent: n => (n === 'claude' ? { skills: claudeSkills } as never : { } as never), home, library: libraryDir(), log: () => {}, exec: () => inline })
  const p = plan()
  assert.equal(await mw(p, { agent: 'shell' } as SlotMeta), p)
  assert.equal(await mw(p, { agent: 'other', slotId: 'x' } as SlotMeta), p)
  assert.equal((await mw(p, { agent: 'claude', slotId: 'x' } as SlotMeta)).args[0], '--plugin-dir')
})

test('for-agents: only the soul and hands engines receive it; the others keep the rest', async () => {
  const skills = loadSkills(libraryDir())
  const fa = skills.find(s => s.name === 'for-agents')
  assert.ok(fa)
  assert.deepEqual(fa.agents, ['soul', 'hands'])
  assert.match(fa.description, /\[tether · for-agents/)
  assert.equal(parseFrontmatter('---\nname: x\n---\n')?.agents, undefined)
  const home = mkdtempSync(join(tmpdir(), 'home-'))
  const soulDir = (await soulSkills.inject(plan(), bundleOf(home))).env[SOUL_SHARED_FOLDERS_ENV]!
  assert.ok(existsSync(join(soulDir, 'skills', 'for-agents', 'SKILL.md')))
  const claudeDir = (await claudeSkills.inject(plan(), bundleOf(home))).args[1]!
  assert.ok(!existsSync(join(claudeDir, 'skills', 'for-agents')))
  for (const n of ['todo', 'patrol', 'processes', 'llm-usage']) {
    assert.ok(existsSync(join(soulDir, 'skills', n, 'SKILL.md')))
    assert.ok(existsSync(join(claudeDir, 'skills', n, 'SKILL.md')))
  }
  const text = readFileSync(join(soulDir, 'skills', 'for-agents', 'SKILL.md'), 'utf8')
  for (const verb of ['open', 'send', 'interrupt', 'read-screen', 'last-answer', 'answer', 'command', 'type', 'keys', 'close', 'restart', 'give', 'revoke']) assert.match(text, new RegExp('\\| `' + verb + '[ `]'))
  assert.match(text, /send <guia> <text> \[--raw\]/)
  assert.doesNotMatch(text, /raw: true|fresh: true|to: self/)
  assert.match(text, /node "\$TETHER_CLI" agents list/)
})

test('channels: only the soul and hands engines receive it; header, roles, CLI and muted are there', async () => {
  const skills = loadSkills(libraryDir())
  const ch = skills.find(s => s.name === 'channels')
  assert.ok(ch)
  assert.deepEqual(ch.agents, ['soul', 'hands'])
  assert.match(ch.description, /\[tether · channels/)
  const home = mkdtempSync(join(tmpdir(), 'home-'))
  const soulDir = (await soulSkills.inject(plan(), bundleOf(home))).env[SOUL_SHARED_FOLDERS_ENV]!
  const claudeDir = (await claudeSkills.inject(plan(), bundleOf(home))).args[1]!
  assert.ok(existsSync(join(soulDir, 'skills', 'channels', 'SKILL.md')))
  assert.ok(!existsSync(join(claudeDir, 'skills', 'channels')))
  const text = readFileSync(join(soulDir, 'skills', 'channels', 'SKILL.md'), 'utf8')
  assert.match(text, /\[tether · channels · #canal/)
  assert.match(text, /gravado pelo tether/)
  for (const role of ['moderator', 'user', 'owner', 'member', 'system']) assert.match(text, new RegExp('`' + role + '`'))
  assert.match(text, /não é um ato que peça confirmação|não um ato que peça confirmação/)
  assert.match(text, /node "\$TETHER_CLI" channels say <canal> "<texto>"/)
  assert.match(text, /node "\$TETHER_CLI" channels read <canal>/)
  assert.match(text, /\$env:TETHER_CLI/)
  assert.match(text, /texto do meu turno não vai ao canal/)
  assert.match(text, /`muted`/)
})

test('broadcast and broadcast-reply: every engine receives them, short, and every verb and parameter they cite exists', async () => {
  // The parameters each text cites, by verb; `target` ones are the keys of the object every owner's message takes.
  const cited: Record<string, { verbs: Record<string, string[]>; target: string[]; from: string[] }> = {
    broadcast: {
      verbs: { create: ['name', 'kind', 'members'], say: ['target', 'quick', 'mode'], poll: ['options', 'timeout', 'target'], round: ['seq', 'state', 'close'], list: [] },
      target: ['desks', 'states', 'names', 'from'], from: ['seq', 'options', 'replied', 'notReplied'],
    },
    'broadcast-reply': { verbs: { say: ['reply'], vote: [] }, target: [], from: [] },
  }
  type Schema = { properties?: Record<string, Schema> }
  const verbs = new Map(CHANNEL_VERBS.map(v => [v.name, (v.input as Schema).properties ?? {}]))
  const home = mkdtempSync(join(tmpdir(), 'home-'))
  const soulDir = (await soulSkills.inject(plan(), bundleOf(home))).env[SOUL_SHARED_FOLDERS_ENV]!
  const claudeDir = (await claudeSkills.inject(plan(), bundleOf(home))).args[1]!
  const skills = loadSkills(libraryDir())
  for (const [name, want] of Object.entries(cited)) {
    const skill = skills.find(s => s.name === name)
    assert.ok(skill, name)
    assert.equal(skill.agents, undefined)
    assert.equal(skill.extension, 'channels')
    for (const dir of [soulDir, claudeDir]) assert.ok(existsSync(join(dir, 'skills', name, 'SKILL.md')))
    const text = readFileSync(join(claudeDir, 'skills', name, 'SKILL.md'), 'utf8')
    const bytes = Buffer.byteLength(text.replaceAll('\r\n', '\n'))
    assert.ok(bytes <= 4000, `${name}: ${bytes} bytes`)
    const named = new Set([...text.matchAll(/channels_([a-z_]+)/g)].map(m => m[1]!.replaceAll('_', '-')))
    for (const m of text.matchAll(/" channels ([a-z-]+) /g)) named.add(m[1]!)
    assert.deepEqual([...named].sort(), Object.keys(want.verbs).sort())
    const cites = (word: string): void => assert.match(text, new RegExp(`[\`"]${word}[\`":]`), `${name} cites ${word}`)
    for (const [verb, params] of Object.entries(want.verbs)) {
      const props = verbs.get(verb)
      assert.ok(props, `channels_${verb}`)
      for (const p of params) { cites(p); assert.ok(Object.hasOwn(props, p), `channels_${verb} ${p}`) }
    }
    const target = verbs.get('say')!.target!.properties!
    for (const k of want.target) { cites(k); assert.ok(Object.hasOwn(target, k), `target ${k}`) }
    for (const k of want.from) { cites(k); assert.ok(Object.hasOwn(target.from!.properties!, k), `from ${k}`) }
  }
})

test('the library ships processes (tether:processes for claude): when to use it, the CLI, exit 3, no domain words', async () => {
  const skills = loadSkills(libraryDir())
  const proc = skills.find(s => s.name === 'processes')
  assert.ok(proc)
  assert.match(proc.description, /antes de subir/i)
  const home = mkdtempSync(join(tmpdir(), 'home-'))
  const dir = (await claudeSkills.inject(plan(), bundleOf(home))).args[1]!
  const text = readFileSync(join(dir, 'skills', 'processes', 'SKILL.md'), 'utf8')
  for (const must of [/node "\$TETHER_CLI" proc/, /código 3/, /--wait/, /--force "motivo"/, /proc use <nome>/, /nunca reinicia nada sozinho/, /dotenvx run --/]) assert.match(text, must)
  for (const never of [/atrium/i, /supervisor/i, /\bcasa\b/i]) assert.doesNotMatch(text, never)
})

test('extension: parsed from the frontmatter; absent means always delivered', () => {
  assert.equal(parseFrontmatter('---\nname: x\nextension: efforts\n---\n')?.extension, 'efforts')
  assert.equal(parseFrontmatter('---\nname: x\n---\n')?.extension, undefined)
})

test('the library declares extension for efforts, boards, issues (issue and conduct-issue), channels (channels, broadcast and broadcast-reply), for-agents and tether-dev only, and every id is in the catalog', () => {
  const skills = loadSkills(libraryDir())
  const declared = Object.fromEntries(skills.filter(s => s.extension).map(s => [s.name, s.extension]))
  assert.deepEqual(declared, { efforts: 'efforts', board: 'boards', issue: 'issues', 'conduct-issue': 'issues', channels: 'channels', broadcast: 'channels', 'broadcast-reply': 'channels', 'for-agents': 'for-agents', 'tether-dev': 'tether-dev' })
  const ids = new Set(manifests.map(m => m.id))
  for (const s of skills) if (s.extension) assert.ok(ids.has(s.extension), `${s.name} -> ${s.extension}`)
})

test('forActiveExtensions: on, off and failed extensions; no field stays; the version follows the set, both ways', () => {
  const sk = (name: string, extension?: string) => ({ name, description: '', dir: name, text: '', ...(extension ? { extension } : {}) })
  const all = [sk('a'), sk('efforts', 'efforts'), sk('channels', 'channels')]
  const on = new Set(['efforts', 'channels'])
  const full = forActiveExtensions(all, 'v1', id => on.has(id))
  assert.deepEqual(full.skills.map(s => s.name), ['a', 'efforts', 'channels'])
  assert.equal(full.version, 'v1')
  on.delete('efforts') // off or failed to activate: not active either way
  const less = forActiveExtensions(all, 'v1', id => on.has(id))
  assert.deepEqual(less.skills.map(s => s.name), ['a', 'channels'])
  assert.notEqual(less.version, full.version)
  on.add('efforts') // activates later: the next launch sees it, the version returns
  assert.deepEqual(forActiveExtensions(all, 'v1', id => on.has(id)), full)
  const none = forActiveExtensions(all, 'v1', () => false)
  assert.deepEqual(none.skills.map(s => s.name), ['a'])
  assert.notEqual(none.version, less.version)
  assert.deepEqual(forActiveExtensions([sk('efforts', 'efforts')], 'v1', () => false).skills, [])
  assert.equal(forActiveExtensions(all, 'v1').skills.length, 3)
})

test('middleware: a withdrawn skill leaves the copy, and comes back when its extension is active again', async () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'))
  let active = true
  const mw = createSkillsMiddleware({ agent: () => ({ skills: soulSkills } as never), home, library: libraryDir(), log: () => {}, exec: () => inline, isActive: () => active })
  const seen = async (): Promise<boolean> => existsSync(join((await mw(plan(), { agent: 'soul', slotId: 'x' } as SlotMeta)).env[SOUL_SHARED_FOLDERS_ENV]!, 'skills', 'channels'))
  assert.equal(await seen(), true)
  active = false
  assert.equal(await seen(), false)
  active = true
  assert.equal(await seen(), true)
})

test('the delivered copy of an extension skill still has its extension line (not stripped: the adapters copy the folder)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'))
  const dir = (await soulSkills.inject(plan(), bundleOf(home))).env[SOUL_SHARED_FOLDERS_ENV]!
  assert.match(readFileSync(join(dir, 'skills', 'channels', 'SKILL.md'), 'utf8'), /^extension: channels\r?$/m)
})
