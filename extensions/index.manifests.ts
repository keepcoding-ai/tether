// The catalog: the manifest of every extension, whatever its hosts, so any process can resolve which ones are on
// (app/shared/ext-state.ts) over the same data. Data only: nothing here activates, and a manifest (with all it imports)
// has no side effect and no Node or DOM API at load. tetherd and the CLI load this file as it is, also from the installed
// app, which ships no test/: the E2E probes cannot be imported here. Add the manifest of extensions/<id>/ here.
import type { ExtensionManifest } from './types.ts'
import { manifest as browser } from './browser/manifest.ts'
import { manifest as channels } from './channels/manifest.ts'
import { manifest as claude } from './claude/manifest.ts'
import { manifest as codex } from './codex/manifest.ts'
import { manifest as codewhale } from './codewhale/manifest.ts'
import { manifest as computer } from './computer/manifest.ts'
import { manifest as conductorClaude } from './conductor-claude/manifest.ts'
import { manifest as conductorCodex } from './conductor-codex/manifest.ts'
import { manifest as conductorHands } from './conductor-hands/manifest.ts'
import { manifest as conductorSoul } from './conductor-soul/manifest.ts'
import { manifest as conductorTerminal } from './conductor-terminal/manifest.ts'
import { manifest as context } from './context/manifest.ts'
import { manifest as efforts } from './efforts/manifest.ts'
import { manifest as explorer } from './explorer/manifest.ts'
import { manifest as faultsScreen } from './faults-screen/manifest.ts'
import { manifest as forAgents } from './for-agents/manifest.ts'
import { manifest as framePads } from './frame-pads/manifest.ts'
import { manifest as hands } from './hands/manifest.ts'
import { manifest as hermes } from './hermes/manifest.ts'
import { manifest as omp } from './omp/manifest.ts'
import { manifest as opencode } from './opencode/manifest.ts'
import { manifest as openclaude } from './openclaude/manifest.ts'
import { manifest as qwen } from './qwen/manifest.ts'
import { manifest as grok } from './grok/manifest.ts'
import { manifest as crush } from './crush/manifest.ts'
import { manifest as aider } from './aider/manifest.ts'
import { manifest as claudeSoul } from './claude-soul/manifest.ts'
import { manifest as issues } from './issues/manifest.ts'
import { manifest as boards } from './boards/manifest.ts'
import { manifest as keybindingsScreen } from './keybindings-screen/manifest.ts'
import { manifest as perfScreen } from './perf-screen/manifest.ts'
import { manifest as note } from './note/manifest.ts'
import { manifest as openclaw } from './openclaw/manifest.ts'
import { manifest as panelPadManager } from './panel-pad-manager/manifest.ts'
import { manifest as pause } from './pause/manifest.ts'
import { manifest as processes } from './processes/manifest.ts'
import { manifest as quickOpen } from './quick-open/manifest.ts'
import { manifest as regency } from './regency/manifest.ts'
import { manifest as remote } from './remote/manifest.ts'
import { manifest as search } from './search/manifest.ts'
import { manifest as settingsScreen } from './settings-screen/manifest.ts'
import { manifest as quickActions } from './quick-actions/manifest.ts'
import { manifest as skills } from './skills/manifest.ts'
import { manifest as soul } from './soul/manifest.ts'
import { manifest as sync } from './sync/manifest.ts'
import { manifest as tetherDev } from './tether-dev/manifest.ts'
import { manifest as webBridge } from './web-bridge/manifest.ts'

export const manifests: readonly ExtensionManifest[] = [
  browser,
  channels,
  claude,
  codex,
  codewhale,
  computer,
  conductorClaude,
  conductorCodex,
  conductorHands,
  conductorSoul,
  conductorTerminal,
  context,
  efforts,
  explorer,
  faultsScreen,
  forAgents,
  framePads,
  hands,
  hermes,
  omp,
  opencode,
  openclaude,
  qwen,
  grok,
  crush,
  aider,
  claudeSoul,
  issues,
  boards,
  keybindingsScreen,
  perfScreen,
  note,
  openclaw,
  panelPadManager,
  pause,
  processes,
  quickOpen,
  regency,
  remote,
  search,
  settingsScreen,
  quickActions,
  skills,
  soul,
  sync,
  tetherDev,
  webBridge,
]
