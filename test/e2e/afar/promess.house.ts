// The big house of #162: 500 agents with no LLM and no process (promess.fake-hook.mjs), 500 channels, 60 desks, labels, a few
// issues, and activity that does not stop. It is the afar House (house.ts) with more of everything, seeded mostly on disk and
// over the pipe so that it is up in seconds and writes a few MB.
import { readFileSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Page } from 'playwright-core'
import { openStore } from '../../../extensions/channels/daemon/store.ts'
import { USER } from '../../../extensions/channels/rules.ts'
import { DaemonClient } from '../../../src/daemon/client.ts'
import { fsIo } from '../../../src/daemon/ext-io.ts'
import { ask, seedIssue, untilTrue } from '../boards-kit.ts'
import { DESKS, desksShown, House } from './house.ts'

export const AGENTS = 500, CHANNELS = 500, DESKS_TOTAL = 60, WAITING = 12
// The colours are the palette's (app/shared/palette.ts HUE_NAMES): a label of any other colour is dropped on load.
export const LABELS = [
  { id: 'l-eletrica', name: 'Elétrica', color: 'orange', icon: 'tag' },
  { id: 'l-hidraulica', name: 'Hidráulica', color: 'blue', icon: 'tag' },
  { id: 'l-pintura', name: 'Pintura', color: 'green', icon: 'tag' },
  { id: 'l-telhado', name: 'Telhado', color: 'red', icon: 'tag' },
  { id: 'l-piso', name: 'Piso', color: 'purple', icon: 'tag' },
  { id: 'l-vistoria', name: 'Vistoria', color: 'teal', icon: 'tag' },
]
export const TARGET_STOP = 'Alvo de parar', TARGET_FIND = 'Achar este', ASKING_ROOM = 'sala-457', ISSUE_TITLE = 'Trocar o telhado'
export const DELIVERABLE = 'Telhado trocado e sem goteira', CHECKS = ['Choveu e não pingou', 'As telhas velhas saíram']

/** A `claude` on the PATH only so the adapter's plan resolves: it is never run (the terminal is in memory). */
function standInClaude(dir: string): void {
  const agent = resolve(import.meta.dirname, '..', '..', 'fixtures', 'channels', 'agent.cjs')
  const win = process.platform === 'win32'
  writeFileSync(join(dir, win ? 'claude.cmd' : 'claude'), win ? `@echo off\r\n"${process.execPath}" "${agent}" %*\r\n` : `#!/bin/sh\nexec '${process.execPath}' '${agent}' "$@"\n`, { mode: 0o755 })
  process.env.PATH = `${dir}${delimiter}${process.env.PATH}`
}

export interface Big {
  house: House
  app: DaemonClient
  pc: Page
  rooms: Map<string, string>
  issue: string
  slots: { id: string; name: string }[]
  /** The agents that wait for the person, each with the name of its label. */
  waiting: { id: string; name: string; label: string }[]
  seconds: number
  steps: string[]
  stopActivity(): void
}

export async function startBig(o: { tmp: string; env: Record<string, string> }): Promise<Big> {
  const t0 = Date.now(), steps: string[] = []
  const step = (what: string): void => { steps.push(`${what} ${((Date.now() - t0) / 1000).toFixed(1)} s`); console.log(`  casa: ${steps.at(-1)}`) }
  standInClaude(o.tmp)
  const rooms = new Map<string, string>()
  let issue = ''
  const hook = pathToFileURL(join(import.meta.dirname, 'promess.fake-hook.mjs')).href
  const house = await House.start({
    remote: true,
    env: { ...o.env, NODE_OPTIONS: `--import ${hook}` },
    prepare: async home => {
      // Moving and hibernating from afar are done by the Regency's half in the app, which is off until the person turns it on.
      const settings = join(home, 'settings.json'), set = JSON.parse(readFileSync(settings, 'utf8'))
      set.extensions.enabled.push('regency')
      writeFileSync(settings, JSON.stringify(set))
      // The store rewrites its whole index at each channel: held in memory here and written once, or the seed alone is 100 MB.
      const kept = new Map<string, string>()
      const io: typeof fsIo = {
        ...fsIo,
        readText: async path => kept.get(path) ?? fsIo.readText(path),
        tryReadText: async path => kept.get(path) ?? fsIo.tryReadText(path),
        exists: async path => kept.has(path) || fsIo.exists(path),
        writeTextAtomic: async (path, text) => { kept.set(path, text) },
      }
      const store = await openStore(io, home)
      for (let i = 0; i < CHANNELS; i++) {
        const made = await store.create({ name: `sala-${i}`, owner: { kind: 'user' }, createdBy: USER })
        if (!made.ok) throw new Error('channel not created')
        const id = made.channel.id
        rooms.set(`sala-${i}`, id)
        await store.join(id, 'a1b2c3d4', 'conferente', 'user')
        const mine = i % 50 === 7
        await store.append(id, { kind: 'message', from: { seat: 'a1b2c3d4', id: 'a1b2c3d4', name: 'conferente', role: 'member' }, ...(mine ? { to: [userInfo().username, 'usuário'] } : {}), body: mine ? `posso fechar a sala ${i}?` : `andamento da sala ${i}` })
        if (!mine) store.markSeen(id, 1)
      }
      await store.flush()
      for (const [path, text] of kept) await fsIo.writeTextAtomic(path, text)
      issue = seedIssue(home, 2, ISSUE_TITLE, 'doing', ['casa'], { deliveries: [{ text: DELIVERABLE, passlist: CHECKS }], asks: [{ question: 'Telha de barro ou de concreto?', options: ['barro', 'concreto'] }] }).id
    },
  })
  step('casa base no ar')
  const app = await DaemonClient.open(house.pipe, 'app', { home: house.home })

  const slots: { id: string; name: string }[] = []
  const nameOf = (i: number): string => (i === 0 ? TARGET_STOP : i === 1 ? TARGET_FIND : `Agente ${String(i).padStart(3, '0')}`)
  // `Vistoria` is rare (three agents), so one cut by it shows the one looked for.
  const labelOf = (i: number): string => (i === 1 || i === 201 || i === 401 ? 'l-vistoria' : LABELS[i % 5]!.id)
  for (let i = 0; i < AGENTS; i += 50) {
    await Promise.all(Array.from({ length: Math.min(50, AGENTS - i) }, async (_, k) => {
      const name = nameOf(i + k)
      const r = await house.client.request({ t: 'create', kind: 'claude', cwd: house.home, name, start: true }) as { t: string; message?: string; slot?: { slotId: string } }
      if (!r.slot) throw new Error(`create ${name}: ${r.message}`)
      slots[i + k] = { id: r.slot.slotId, name }
      await house.client.request({ t: 'set-slot-labels', slotId: r.slot.slotId, labels: [labelOf(i + k)] })
    }))
  }
  step(`${AGENTS} agentes com etiqueta`)
  const waiting = [slots[1]!.id, ...Array.from({ length: WAITING - 1 }, (_, i) => slots[20 + i * 37]!.id)]
  writeFileSync(join(house.home, 'promess-waiting.json'), JSON.stringify(waiting))
  const waitingAgents = waiting.map(id => {
    const i = slots.findIndex(x => x.id === id)
    return { id, name: slots[i]!.name, label: LABELS.find(l => l.id === labelOf(i))!.name }
  })

  // The desks: the six of the afar House, and 54 cloned from its shell desk, written while no page is open.
  const file = join(house.home, 'layout.json')
  const layout = JSON.parse(readFileSync(file, 'utf8'))
  const tpl = layout.desks.find((d: { name: string }) => d.name === DESKS.shell)
  const fid = Object.keys(tpl.frames.views)[0]!
  const extra = DESKS_TOTAL - layout.desks.length
  for (let n = 0; n < extra; n++) {
    const mine = slots.filter((_, i) => i % extra === n)
    const desk = structuredClone(tpl)
    desk.id = `desk-${100 + n}`
    desk.name = `Obra ${n + 1}`
    delete desk.default
    const view = desk.frames.views[fid]
    const panel = Object.values(view.panels)[0] as { params: { hint?: Record<string, unknown> } }
    const leaf = (function find(node: any): any { return node.type === 'leaf' ? node : find(node.data[0]) })(view.grid.root)
    leaf.data.views = mine.map(s => s.id)
    leaf.data.activeView = mine[0]!.id
    view.panels = Object.fromEntries(mine.map(s => [s.id, { ...panel, id: s.id, title: s.name, params: { slotId: s.id, hint: { ...panel.params.hint, kind: 'claude' } } }]))
    layout.desks.push(desk)
  }
  layout.deskSeq = 200
  layout.labels = LABELS
  writeFileSync(file, JSON.stringify(layout))

  const pc = await house.open('pc')
  await untilTrue(`the ${DESKS_TOTAL} desks on the PC`, async () => (await desksShown(pc)).length >= DESKS_TOTAL, 60_000)
  step(`${DESKS_TOTAL} mesas no PC`)
  // Every desk opened once, so the PC's app has the 60 mounted, as after a day of use; then back to the first.
  const all = await desksShown(pc)
  for (const d of [...all, all[0]!]) {
    await pc.evaluate(id => (window as any).__tether.switchDesk(id), d.id)
    await pc.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  }
  step(`${await pc.locator('.desk-layer').count()} mesas montadas no PC`)
  // The issue with something to approve and a channel that asks, each in a seeded desk.
  const into = async (desk: string, url: string): Promise<void> => {
    const d = (await desksShown(pc)).find(x => x.name === desk)!
    await pc.evaluate(id => (window as any).__tether.switchDesk(id), d.id)
    await pc.waitForFunction(u => (window as any).__afarPush('tether:link', u) > 0, url)
    await untilTrue(`${url} in ${desk}`, async () => (await desksShown(pc)).find(x => x.id === d.id)!.panes.length > d.panes.length, 30_000)
  }
  await into(DESKS.note, `tether://issue/${issue}`)
  await pc.waitForFunction(id => (window as any).__tether.ext.channels?.status?.().rows.some((r: { id: string }) => r.id === id), rooms.get(ASKING_ROOM)!, { timeout: 30_000 })
  await into(DESKS.channel, `tether://channel/${rooms.get(ASKING_ROOM)!}`)

  // Activity in the channels: twenty agents, each in a room, one line every five seconds.
  const talkers = slots.slice(100, 120).map((s, i) => ({ ...s, canal: rooms.get(`sala-${100 + i}`)! }))
  await Promise.all(talkers.map(t => ask(pc, 'channels', 'join', { channel: t.canal, agent: t.id })))
  let n = 0, said = 0, refused = ''
  const timer = setInterval(() => {
    const t = talkers[n++ % talkers.length]!
    void house.client.request({ t: 'verb', ns: 'channels', name: 'say', args: { canal: t.canal, text: `passo ${n} feito` }, slotId: t.id, key: 'promess' })
      .then(r => { if ((r as { t: string }).t === 'error') refused ||= (r as unknown as { message: string }).message; else said++ }, e => { refused ||= String(e) })
  }, 5_000)
  step('atividade ligada')
  return {
    house, app, pc, rooms, issue, slots, waiting: waitingAgents, steps, seconds: (Date.now() - t0) / 1000,
    stopActivity: () => { clearInterval(timer); console.log(`  falas de agentes em canais: ${said} aceitas${refused ? `; recusa: ${refused}` : ''}`) },
  }
}
