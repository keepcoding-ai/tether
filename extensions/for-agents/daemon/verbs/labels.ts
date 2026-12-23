// `agents label` and `agents labels`: the labels of the panes. The catalog is in layout.json, which only the app writes, so
// a change is asked through the bridge of hibernate.ts; reading takes the file (the app saves before it answers) and the
// slots. No inventory line covers labels: commanding the pane (or its being the caller's own) is enough.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { labelIdsOf, readLabels, shownLabels, type Label } from '../../../../app/shared/label-rules.ts'
import { HUE_NAMES } from '../../../../app/shared/palette.ts'
import { LABEL_PANE_EVENT, type LabelAnswer, type LabelPaneEvent } from '../../sleep-names.ts'
import { GUIA_PROP, ok, optString, paneName, refuse, touch, wantString, type VerbDef, type VerbDeps } from './common.ts'
import { askApp } from './hibernate.ts'
import { movable } from './move.ts'

/** layout.json as the app loads it: the file, else its .bak. Not disk-ports.ts: its imports load the agents, a cycle back here. */
async function readLayout(home: string): Promise<{ labels?: unknown }> {
  for (const file of ['layout.json', 'layout.json.bak']) {
    try {
      const doc: unknown = JSON.parse(await readFile(join(home, file), 'utf8'))
      if (typeof doc === 'object' && doc !== null) return doc
    } catch { /* missing or unreadable: the next one */ }
  }
  return {}
}

/** The `labels` param of every pane saved in the arrangement (panes with no slot keep their ids there). */
function savedParams(node: unknown, out: Map<string, unknown>): Map<string, unknown> {
  if (typeof node !== 'object' || node === null) return out
  const n = node as { id?: unknown; params?: { labels?: unknown } }
  if (typeof n.id === 'string' && Array.isArray(n.params?.labels)) out.set(n.id, n.params)
  for (const child of Object.values(node)) savedParams(child, out)
  return out
}

/** The catalog, and the labels each pane wears, read once for a whole answer. */
export async function labelReader(deps: VerbDeps): Promise<{ catalog: Label[]; of(paneId: string): Label[] }> {
  const layout = await readLayout(deps.api.home)
  const catalog = readLabels(layout.labels, () => true)
  const params = savedParams(layout, new Map())
  return { catalog, of: (paneId) => shownLabels(catalog, labelIdsOf(deps.api.slots.get(paneId), params.get(paneId))) }
}

function names(args: Record<string, unknown>, key: string): string[] {
  const v = args[key] ?? []
  if (!Array.isArray(v) || !v.every((x): x is string => typeof x === 'string' && x.trim() !== '')) refuse('bad-request', `${key}: esperava uma lista de nomes`)
  return v
}

export const labelVerb: VerbDef = {
  name: 'label',
  needsProof: true,
  description: `Add (\`add\`) and remove (\`remove\`) labels of one of your panes, your own included, by label name (case-insensitive). A pane wears any number of them. Adding a name the catalog does not have creates it, with \`color\` (${HUE_NAMES.join(', ')}) and \`icon\` (a Phosphor icon name of the emblem library, e.g. bug, rocket, flag); by default the next colour and \`tag\`. Both apply only to labels created now.`,
  help: 'Põe e tira etiquetas de uma guia sua.',
  input: {
    type: 'object',
    properties: {
      guia: GUIA_PROP,
      add: { type: 'array', items: { type: 'string' }, description: 'Label names to put on the pane.' },
      remove: { type: 'array', items: { type: 'string' }, description: 'Label names to take off the pane.' },
      color: { type: 'string', enum: [...HUE_NAMES], description: 'Colour of the labels created by this call.' },
      icon: { type: 'string', description: 'Icon of the labels created by this call.' },
    },
    required: ['guia'],
  },
  positional: ['guia'],
  async run(deps, caller, args) {
    const guia = wantString(args, 'guia')
    const add = names(args, 'add')
    const remove = names(args, 'remove')
    if (add.length + remove.length === 0) refuse('bad-request', 'diga o que pôr (add) ou tirar (remove)')
    const color = optString(args, 'color')
    if (color !== undefined && !(HUE_NAMES as readonly string[]).includes(color)) refuse('bad-request', `color: use uma de ${HUE_NAMES.join(', ')}`)
    const icon = optString(args, 'icon')
    const paneId = movable(deps, caller, guia, null)
    const name = paneName(deps, paneId)
    const event: Omit<LabelPaneEvent, 'ask'> = { pane: paneId, add, remove, ...(color ? { color } : {}), ...(icon ? { icon } : {}) }
    const answer = (await askApp(deps, LABEL_PANE_EVENT, event, 'o app não respondeu: sem o app aberto não há quem grave etiquetas; confira com agents list')).state as LabelAnswer
    if (answer === 'no-pane') refuse('no-pane', `a guia ${name} não está no app; nada foi feito`)
    if (answer === 'bad-icon') refuse('bad-request', `icon: ${JSON.stringify(icon)} não está na biblioteca de ícones; nada foi feito`)
    if (answer === 'too-many') refuse('bad-request', 'etiquetas demais nesta guia; nada foi feito')
    if (answer !== 'labeled') refuse('cannot', `não foi possível etiquetar a guia ${name}`)
    touch(deps, paneId, caller.slotId, 'label')
    const labels = (await labelReader(deps)).of(paneId).map((l) => l.name)
    return ok(labels.length ? `Guia ${name}: ${labels.join(', ')}.` : `Guia ${name} sem etiquetas.`, { id: paneId, labels })
  },
}

export const labelsVerb: VerbDef = {
  name: 'labels',
  needsProof: false,
  description: 'List the label catalog of the tether (name, colour, icon) and how many panes wear each, over all the panes open in the app. `agents list` shows the labels of your panes and filters by one.',
  help: 'Lista as etiquetas e quantas guias usam cada uma.',
  input: { type: 'object', properties: {} },
  async run(deps) {
    const reader = await labelReader(deps)
    const map = deps.api.desks.map()
    const panes = new Set([...(map?.desks.flatMap((d) => d.panes) ?? []), ...(map?.drawer ?? [])].map((p) => p.id))
    const count = new Map<string, number>()
    for (const id of panes) for (const l of reader.of(id)) count.set(l.id, (count.get(l.id) ?? 0) + 1)
    const labels = reader.catalog.map((l) => ({ name: l.name, color: l.color, icon: l.icon, panes: count.get(l.id) ?? 0 }))
    const text = labels.length === 0 ? 'Nenhuma etiqueta.' : labels.map((l) => `- ${l.name} (${l.color}, ${l.icon}): ${l.panes} guia(s)`).join('\n')
    return ok(text, { labels })
  },
}
