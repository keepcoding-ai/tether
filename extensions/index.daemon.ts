// The extensions with a daemon entry (extensions/<id>/daemon.ts), in activation order. tetherd activates them at
// startup (src/daemon/ext-host.ts), before any slot loads; the CLI and Electron main on their first registry read
// (src/agents/load.ts). Add `{ manifest, activate }` of extensions/<id>/daemon.ts here.
import type { TetherDaemon } from '../src/daemon/ext-api.ts'
import type { ExtensionEntry } from './types.ts'
import * as claude from './claude/daemon.ts'
import * as soul from './soul/daemon.ts'
import * as hands from './hands/daemon.ts'
import * as codex from './codex/daemon.ts'
import * as codewhale from './codewhale/daemon.ts'
import * as hermes from './hermes/daemon.ts'
import * as omp from './omp/daemon.ts'
import * as opencode from './opencode/daemon.ts'
import * as openclaude from './openclaude/daemon.ts'
import * as qwen from './qwen/daemon.ts'
import * as grok from './grok/daemon.ts'
import * as crush from './crush/daemon.ts'
import * as aider from './aider/daemon.ts'
import * as claudeSoul from './claude-soul/daemon.ts'
import * as skills from './skills/daemon.ts'
import * as browser from './browser/daemon.ts'
import * as computer from './computer/daemon.ts'
import * as webBridge from './web-bridge/daemon.ts'
import * as forAgents from './for-agents/daemon.ts'
import * as conductorTerminal from './conductor-terminal/daemon.ts'
import * as conductorClaude from './conductor-claude/daemon.ts'
import * as conductorSoul from './conductor-soul/daemon.ts'
import * as conductorHands from './conductor-hands/daemon.ts'
import * as conductorCodex from './conductor-codex/daemon.ts'
import * as channels from './channels/daemon.ts'
import * as efforts from './efforts/daemon.ts'
import * as issues from './issues/daemon.ts'
import * as boards from './boards/daemon.ts'
import * as note from './note/daemon.ts'
import * as sync from './sync/daemon.ts'
import * as remote from './remote/daemon.ts'
import * as regency from './regency/daemon.ts'
import * as pause from './pause/daemon.ts'
import * as context from './context/daemon.ts'
import * as tetherDev from './tether-dev/daemon.ts'
import * as processes from './processes/daemon.ts'
import * as openclaw from './openclaw/daemon.ts'

export const extensions: readonly ExtensionEntry<TetherDaemon>[] = [
  { manifest: claude.manifest, activate: claude.activate },
  { manifest: soul.manifest, activate: soul.activate },
  { manifest: hands.manifest, activate: hands.activate },
  { manifest: codex.manifest, activate: codex.activate },
  { manifest: codewhale.manifest, activate: codewhale.activate },
  { manifest: hermes.manifest, activate: hermes.activate },
  { manifest: omp.manifest, activate: omp.activate },
  { manifest: opencode.manifest, activate: opencode.activate },
  { manifest: openclaude.manifest, activate: openclaude.activate },
  { manifest: qwen.manifest, activate: qwen.activate },
  { manifest: grok.manifest, activate: grok.activate },
  { manifest: crush.manifest, activate: crush.activate },
  { manifest: aider.manifest, activate: aider.activate },
  { manifest: claudeSoul.manifest, activate: claudeSoul.activate },
  { manifest: skills.manifest, activate: skills.activate },
  { manifest: webBridge.manifest, activate: webBridge.activate },
  { manifest: browser.manifest, activate: browser.activate },
  { manifest: computer.manifest, activate: computer.activate },
  { manifest: forAgents.manifest, activate: forAgents.activate },
  { manifest: conductorTerminal.manifest, activate: conductorTerminal.activate },
  { manifest: conductorClaude.manifest, activate: conductorClaude.activate },
  { manifest: conductorSoul.manifest, activate: conductorSoul.activate },
  { manifest: conductorHands.manifest, activate: conductorHands.activate },
  { manifest: conductorCodex.manifest, activate: conductorCodex.activate },
  { manifest: channels.manifest, activate: channels.activate },
  { manifest: efforts.manifest, activate: efforts.activate },
  { manifest: issues.manifest, activate: issues.activate },
  { manifest: boards.manifest, activate: boards.activate },
  { manifest: note.manifest, activate: note.activate },
  { manifest: sync.manifest, activate: sync.activate },
  { manifest: remote.manifest, activate: remote.activate },
  { manifest: regency.manifest, activate: regency.activate },
  { manifest: pause.manifest, activate: pause.activate },
  { manifest: context.manifest, activate: context.activate },
  { manifest: tetherDev.manifest, activate: tetherDev.activate },
  { manifest: processes.manifest, activate: processes.activate },
  { manifest: openclaw.manifest, activate: openclaw.activate },
]
