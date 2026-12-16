// The product's list of extension levels, the one place that says which extensions come on. It lives outside the
// manifests, so an extension never promotes itself; an id that is not here (a new or experimental extension) has no
// level and stays off until the person turns it on. Every host activates by it (app/shared/ext-state.ts).
// Pure, and imports no extension, so every process can read it.

export interface ProductExtensions {
  /** Always on, not shown, no choice. */
  builtin: readonly string[]
  /** On until the person turns it off. */
  default: readonly string[]
  /** id → the extension it follows: no level and no choice of its own, on exactly when the followed one is on. */
  companions: Readonly<Record<string, string>>
}

export const PRODUCT_EXTENSIONS: ProductExtensions = {
  builtin: ['pause', 'settings-screen', 'keybindings-screen', 'quick-actions', 'perf-screen', 'note', 'skills'],
  default: [
    'claude', 'codex', 'codewhale', 'hermes', 'omp', 'opencode', 'openclaude', 'claude-soul', 'openclaw', 'soul', 'hands', 'explorer', 'search', 'quick-open', 'frame-pads', 'panel-pad-manager', 'processes',
    'context', 'for-agents', 'channels', 'browser', 'web-bridge', 'computer', 'remote', 'sync',
  ],
  companions: {
    'conductor-terminal': 'for-agents',
    'conductor-claude': 'for-agents',
    'conductor-codex': 'for-agents',
    'conductor-hands': 'for-agents',
    'conductor-soul': 'for-agents',
  },
}
