// The extensions with a renderer entry, in activation order. Add `{ manifest, activate }` of extensions/<id>/renderer.ts here.
import type { TetherUi } from '../app/renderer/ext-api.ts'
import type { ExtensionEntry } from './types.ts'
import * as claude from './claude/renderer.ts'
import * as soul from './soul/renderer.ts'
import * as hands from './hands/renderer.ts'
import * as codex from './codex/renderer.ts'
import * as codewhale from './codewhale/renderer.ts'
import * as hermes from './hermes/renderer.ts'
import * as omp from './omp/renderer.ts'
import * as opencode from './opencode/renderer.ts'
import * as openclaude from './openclaude/renderer.ts'
import * as qwen from './qwen/renderer.ts'
import * as grok from './grok/renderer.ts'
import * as crush from './crush/renderer.ts'
import * as aider from './aider/renderer.ts'
import * as claudeSoul from './claude-soul/renderer.ts'
import * as openclaw from './openclaw/renderer.ts'
import * as note from './note/renderer.ts'
import * as framePads from './frame-pads/renderer.ts'
import * as panelPadManager from './panel-pad-manager/renderer.ts'
import * as quickOpen from './quick-open/renderer.ts'
import * as explorer from './explorer/renderer.ts'
import * as search from './search/renderer.ts'
import * as keybindingsScreen from './keybindings-screen/renderer.ts'
import * as settingsScreen from './settings-screen/renderer.ts'
import * as quickActions from './quick-actions/renderer.ts'
import * as perfScreen from './perf-screen/renderer.ts'
import * as faultsScreen from './faults-screen/renderer.ts'
import * as webBridge from './web-bridge/renderer.ts'
import * as browser from './browser/renderer.ts'
import * as computer from './computer/renderer.ts'
import * as processes from './processes/renderer.ts'
import * as context from './context/renderer.ts'
import * as forAgents from './for-agents/renderer.ts'
import * as channels from './channels/renderer.ts'
import * as regency from './regency/renderer.ts'
import * as efforts from './efforts/renderer.ts'
import * as issues from './issues/renderer.ts'
import * as boards from './boards/renderer.ts'
import * as sync from './sync/renderer.ts'
import * as remote from './remote/renderer.ts'
import * as surfaceProbe from '../test/e2e/fixtures/surface-probe/renderer.ts'
import * as systemDeskProbe from '../test/e2e/fixtures/system-desk-probe/renderer.ts'
import * as agentsProbe from '../test/e2e/fixtures/agents-probe/renderer.ts'
import * as doorProbe from '../test/e2e/fixtures/door-probe/renderer.ts'

// Defined by app/build.mjs: true only in a build made with TETHER_TEST_EXTENSIONS=1 (the E2E); every other build drops the probe.
declare const __TETHER_TEST_EXTENSIONS__: boolean | undefined

export const extensions: readonly ExtensionEntry<TetherUi>[] = [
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
  { manifest: openclaw.manifest, activate: openclaw.activate },
  { manifest: note.manifest, activate: note.activate },
  { manifest: quickOpen.manifest, activate: quickOpen.activate },
  { manifest: framePads.manifest, activate: framePads.activate },
  { manifest: panelPadManager.manifest, activate: panelPadManager.activate },
  { manifest: explorer.manifest, activate: explorer.activate },
  { manifest: search.manifest, activate: search.activate },
  { manifest: keybindingsScreen.manifest, activate: keybindingsScreen.activate },
  { manifest: settingsScreen.manifest, activate: settingsScreen.activate },
  { manifest: quickActions.manifest, activate: quickActions.activate },
  { manifest: perfScreen.manifest, activate: perfScreen.activate },
  { manifest: faultsScreen.manifest, activate: faultsScreen.activate },
  { manifest: webBridge.manifest, activate: webBridge.activate },
  { manifest: browser.manifest, activate: browser.activate },
  { manifest: computer.manifest, activate: computer.activate },
  { manifest: processes.manifest, activate: processes.activate },
  { manifest: context.manifest, activate: context.activate },
  { manifest: forAgents.manifest, activate: forAgents.activate },
  { manifest: channels.manifest, activate: channels.activate },
  { manifest: regency.manifest, activate: regency.activate },
  { manifest: efforts.manifest, activate: efforts.activate },
  { manifest: issues.manifest, activate: issues.activate },
  { manifest: boards.manifest, activate: boards.activate },
  { manifest: sync.manifest, activate: sync.activate },
  { manifest: remote.manifest, activate: remote.activate },
  // E2E only: the probes (a system desk; a pane hosting a surface).
  ...(typeof __TETHER_TEST_EXTENSIONS__ !== 'undefined' && __TETHER_TEST_EXTENSIONS__ ? [{ manifest: systemDeskProbe.manifest, activate: systemDeskProbe.activate }, { manifest: surfaceProbe.manifest, activate: surfaceProbe.activate }, { manifest: agentsProbe.manifest, activate: agentsProbe.activate }, { manifest: doorProbe.manifest, activate: doorProbe.activate }] : []),
]
