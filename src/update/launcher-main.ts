// The launcher's entry under node: `launcher-main <root> [arguments for the app…]`. The installed tether opens it inside its
// own executable instead (launch-command.ts, app/main/launcher-entry.ts).
import { runLauncher } from './launcher-run.ts'

const [root, ...args] = process.argv.slice(2)

if (!root) {
  process.stderr.write('uso: launcher-main <pasta da instalação> [argumentos do app]\n')
  process.exitCode = 2
} else {
  void runLauncher(root, args).then(outcome => { if (!outcome) process.exitCode = 1 })
}
