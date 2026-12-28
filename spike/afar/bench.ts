// Spike: the bench house. A tetherd of its own (home and pipe under .tmp/afar-spike), seeded, and two hosts: 9101 plays the PC (it
// owns layout.json), 9102 is the device from afar. Stays up until killed by pid (pids.json).
// Run: node --import ./spike/afar/node-hook.mjs spike/afar/bench.ts
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DaemonClient } from '../../src/daemon/client.ts'
import { seedIssue } from '../../test/e2e/boards-kit.ts'
const root = resolve(import.meta.dirname, '..', '..'), base = 'C:/atrium/.tmp/afar-spike', home = join(base, 'home'), pipe = '\\\\.\\pipe\\tether-afar-spike'
const env: Record<string, string> = {}
for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(TETHER_|AFAR_|CLAUDE|ELECTRON_|ANTHROPIC_)/i.test(k)) env[k] = v
Object.assign(env, { TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_PANEL_HOST: '0' })
const fresh = !existsSync(join(home, 'settings.json'))
mkdirSync(join(home, 'notes'), { recursive: true })
if (fresh) {
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ theme: 'dark', extensions: { enabled: ['issues', 'boards', 'efforts'], disabled: ['web-bridge', 'browser', 'computer', 'sync', 'remote'] } }, null, 1))
  writeFileSync(join(home, 'notes', 'plano.md'), '# Plano da semana\n\nO que falta para a **entrega**:\n\n- [x] Medir a sala\n- [ ] Comprar a tinta\n- [ ] Pintar\n\n| Item | Custo |\n| --- | --- |\n| Tinta | 120 |\n')
  seedIssue(home, 1, 'Pintar a sala', 'doing', ['casa']); seedIssue(home, 2, 'Lixar a mesa', 'planning', [], { asks: [{ question: 'Lixa fina ou grossa?', suggestion: 'fina', options: ['fina', 'grossa'] }] })
  seedIssue(home, 3, 'Regar o jardim', 'presenting'); seedIssue(home, 4, 'Trocar a lâmpada', 'closed')
}
const pids: Record<string, number> = {}
const up = (name: string, args: string[], extra: Record<string, string> = {}): void => {
  const out = openSync(join(base, `${name}.log`), 'a')
  pids[name] = spawn(process.execPath, args, { cwd: root, env: { ...env, ...extra }, stdio: ['ignore', out, out], windowsHide: true }).pid!
}
up('tetherd', [join(root, 'src/daemon/main.ts')])
for (let i = 0; ; i++) { try { (await DaemonClient.open(pipe, 'test', { home })).close(); break } catch (e) { if (i > 150) throw e; await new Promise(r => setTimeout(r, 200)) } }
const web = join(base, process.argv.includes('--plain') ? 'web-plain' : 'web'), hook = ['--import', './spike/afar/node-hook.mjs', join(root, 'spike/afar/host.ts'), web]
up('host-pc', [...hook, '9101'], { AFAR_LAYOUT: 'shared' })
up('host-web', [...hook, '9102'], process.env.AFAR_DESKMAP ? { AFAR_DESKMAP: process.env.AFAR_DESKMAP } : {})
up('host-csp', [...hook, '9103'], { AFAR_CSP: 'web' })
writeFileSync(join(base, 'pids.json'), JSON.stringify(pids))
console.log(JSON.stringify(pids))
setInterval(() => {}, 60_000) // the shell that started it ends its children with it
