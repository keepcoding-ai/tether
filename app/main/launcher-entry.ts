// The launcher inside the app's own executable (`tether.exe --tether-launcher=<root>`, src/update/launch-command.ts): the
// banner of main.cjs loads this bundle (app/dist/launcher.cjs) instead of the app. No window and no single-instance lock: it
// opens the current version, watches its health when not yet proven (src/update/launcher.ts) and leaves.
import { app } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setAgentExecutor } from '../../src/agents/agent-exec.ts'
import { tetherHome } from '../../src/core/paths.ts'
import { Executor } from '../../src/exec/executor.ts'
import { surviveKoffiExit } from '../../src/exec/koffi-exit.ts'
import { launcherRequest } from '../../src/update/launch-command.ts'
import { runLauncher } from '../../src/update/launcher-run.ts'

// Chromium's own state apart from the app's, and as little of it as there can be.
app.setPath('userData', join(tetherHome(), 'electron-launcher'))
app.disableHardwareAcceleration()
// The rollback reads tetherd's key through the executor; this CJS bundle must say where its worker and table are (main.ts).
setAgentExecutor(new Executor({
  workerPath: join(__dirname, 'exec-worker.cjs'),
  tableUrl: pathToFileURL(join(__dirname, 'exec-table.cjs')).href,
  log: msg => { try { console.error(`tether: ${msg}`) } catch { /* no console */ } },
}))
surviveKoffiExit()

async function run(): Promise<number> {
  const request = await launcherRequest(process.argv, process.execPath)
  if (!request || 'refused' in request) {
    console.error(`tether: este executável não lança a instalação ${request ? request.refused : '(nenhuma)'}`)
    return 2
  }
  return await runLauncher(request.root, request.args) ? 0 : 1
}

void run().then(code => app.exit(code), (e: unknown) => {
  console.error(`tether: o lançador falhou: ${(e as Error).message}`)
  app.exit(1)
})
