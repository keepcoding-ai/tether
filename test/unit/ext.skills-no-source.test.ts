// The skills library ships with the compiled tether, to people who do not have its source: no file of it may send the reader to
// one. What it cites exists for them: a command, a screen, a file of the skill itself, of their extension or of the tether's home.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { libraryDir } from '../../extensions/skills/daemon.ts'
import { sourceCites } from '../source-cites.ts'

test('the rule bites: a source path, a source file by its name, a script and a test are found', () => {
  for (const bad of ['`app/renderer/tab.css`', 'em `src/`', '(extensions/<id>/daemon.ts)', 'docs/inventory/peek.md', 'pane-tab.ts', '`ext-api-types.mjs`', 'ask-card.css', 'npm run typecheck', '`arch.pane-tab`']) {
    assert.notDeepEqual(sourceCites(`veja ${bad} aqui`), [], bad)
  }
})

test('what the reader has passes: the files of an extension, of the skill and of the tether\'s home', () => {
  for (const good of ['`manifest.json`', 'renderer.js, main.js e daemon.js', './lib/x.js', 'contador/style.css', 'settings.json', '`<TETHER_HOME>/keybindings.json`', 'references/core.md', '[tipos](./api/tether-ext.d.ts)', 'npm install', 'tether://tab/x', 'extensions.note.minimap', 'node "$TETHER_CLI" patrol']) {
    assert.deepEqual(sourceCites(`veja ${good} aqui`), [], good)
  }
})

test('no file of the skills library cites the source of the tether', () => {
  const files = readdirSync(libraryDir(), { recursive: true, encoding: 'utf8' }).filter(f => statSync(join(libraryDir(), f)).isFile())
  assert.ok(files.length > 20)
  const found = files.flatMap(f => readFileSync(join(libraryDir(), f), 'utf8').split(/\r?\n/)
    .flatMap((line, i) => sourceCites(line).map(cite => `${f.replaceAll('\\', '/')}:${i + 1}: ${cite}`)))
  assert.deepEqual(found, [], `cited:\n${found.join('\n')}`)
})
