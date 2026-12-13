// A link of a note written from the root of the project (`mind/effort/on/x/y.md`): read against the note's folder first, then
// against the repository root the note is in (app/main/terminal-links-main.ts, the `gitRoot` option of resolve). Pure: the disk
// and the repository finder are injected, no file is touched.
import { suite, test } from 'node:test'
import { deepStrictEqual, strictEqual } from 'node:assert/strict'
import { TerminalLinkResolver } from '../../app/main/terminal-links-main.ts'

const NOTE_DIR = '/repo/mind/effort/on/kai-acorda'
const ROOT_LINK = 'mind/effort/on/kai-acorda/fonte-impacto-da-purga.md'

function rig(existing: string[], root: string | null = '/repo') {
  const asked: string[] = []
  const finds: string[] = []
  const resolver = new TerminalLinkResolver({
    platform: 'posix',
    home: '/home/x',
    stat: async p => {
      asked.push(p)
      if (!existing.includes(p)) throw new Error('ENOENT')
      return { isDirectory: () => false }
    },
    gitRoot: async dir => { finds.push(dir); return root ?? undefined },
  })
  return { resolver, asked, finds }
}

suite('note links relative to the project root', () => {
  test('the case of the capture: not beside the note, found from the repository root', async () => {
    const { resolver } = rig(['/repo/mind/effort/on/kai-acorda/fonte-impacto-da-purga.md'])
    const hit = await resolver.resolve(NOTE_DIR, [ROOT_LINK], { gitRoot: true })
    deepStrictEqual(hit, { link: ROOT_LINK, path: '/repo/mind/effort/on/kai-acorda/fonte-impacto-da-purga.md', isDirectory: false })
  })

  test('the note\'s folder wins when the file is in both places', async () => {
    const { resolver } = rig(['/repo/mind/effort/on/kai-acorda/mind/effort/on/kai-acorda/fonte-impacto-da-purga.md', '/repo/mind/effort/on/kai-acorda/fonte-impacto-da-purga.md'])
    const hit = await resolver.resolve(NOTE_DIR, [ROOT_LINK], { gitRoot: true })
    strictEqual(hit?.path, '/repo/mind/effort/on/kai-acorda/mind/effort/on/kai-acorda/fonte-impacto-da-purga.md')
  })

  test('a file that is in neither place is no link', async () => {
    const { resolver } = rig([])
    strictEqual(await resolver.resolve(NOTE_DIR, [ROOT_LINK], { gitRoot: true }), null)
  })

  test('outside a repository there is no second place', async () => {
    const { resolver, asked } = rig(['/repo/mind/effort/on/kai-acorda/fonte-impacto-da-purga.md'], null)
    strictEqual(await resolver.resolve(NOTE_DIR, [ROOT_LINK], { gitRoot: true }), null)
    deepStrictEqual(asked, [`${NOTE_DIR}/${ROOT_LINK}`])
  })

  test('without the option (a terminal) the root is never read', async () => {
    const { resolver, finds } = rig(['/repo/mind/effort/on/kai-acorda/fonte-impacto-da-purga.md'])
    strictEqual(await resolver.resolve(NOTE_DIR, [ROOT_LINK]), null)
    deepStrictEqual(finds, [])
  })

  test('the repository of a folder is looked up once for all its links', async () => {
    const { resolver, finds } = rig([])
    await resolver.resolve(NOTE_DIR, ['a/one.md'], { gitRoot: true })
    await resolver.resolve(NOTE_DIR, ['b/two.md'], { gitRoot: true })
    await resolver.resolve(NOTE_DIR, ['c/three.md'], { gitRoot: true })
    deepStrictEqual(finds, [NOTE_DIR])
  })

  test('an absolute path does not ask the root again', async () => {
    const { resolver, asked } = rig([])
    strictEqual(await resolver.resolve(NOTE_DIR, ['/elsewhere/x.md'], { gitRoot: true }), null)
    deepStrictEqual(asked, ['/elsewhere/x.md'])
  })
})
