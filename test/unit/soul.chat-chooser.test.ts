// "soul em chat" in the "+" menu: its own item, in the soul's group after the terminal's profiles, found by "chat".
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Profile } from '../../src/daemon/protocol.ts'
import { registerAgentUi } from '../../app/renderer/agent-ui.ts'
import { chooserItems, chooserRows, contributeChooser, openLabel, rowItems } from '../../app/renderer/chooser-rules.ts'
import { manifest } from '../../extensions/soul/manifest.ts'
import { soulUi } from '../../extensions/soul/ui.ts'

registerAgentUi(soulUi)
contributeChooser(manifest.contributes!.chooser!)
const items = chooserItems([{ id: 'soul', name: 'soul', agent: 'soul', args: ['-g'] }, { id: 'bash', name: 'bash', agent: 'shell', args: [] }] as Profile[], { empty: false })

test('the item stands under the soul heading, after its profiles', () => {
  const rows = chooserRows(items, '', []).map(r => (r.kind === 'sep' ? `# ${r.label}` : r.item.name))
  const at = rows.indexOf('# soul')
  assert.deepEqual(rows.slice(at, at + 3), ['# soul', 'soul', 'soul em chat'])
  assert.equal(rows.filter(r => r === '# soul').length, 1)
})

test('"chat" finds it, and the button opens it', () => {
  const [first] = rowItems(chooserRows(items, 'chat', []))
  assert.equal(first?.name, 'soul em chat')
  assert.deepEqual(openLabel(first), { verb: 'Abrir', name: 'soul em chat' })
})
