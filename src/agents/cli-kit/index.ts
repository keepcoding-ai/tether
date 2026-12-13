// The agent CLI kit: what every engine (claude, codex, soul, hands) used to write by hand, for the next engine to declare.
// One file per piece; this index is the surface an extension imports. The existing engines keep their own code.
export { cliCommandText, npmShimScript, pathDirs, resolveCliCommand, scoopShimTarget, type CliCommand, type CliResolveDeps, type CliResolveSpec, type ResolvedVia } from './resolve.ts'
export { claimServers, codexStyleApproval, codexStyleOverrides, jsonMcpConfig, mcpConfigFlag, mcpOverrides, mcpSlotConfig, parseMcpServers, slotConfigDir, slotConfigPath, type McpOverridesOptions, type McpServers, type McpServerSpec, type McpSlotConfigOptions, type McpStrategyOptions } from './mcp.ts'
export { deliverFolder, pluginDirSkills, promptSkills, sharedFolderSkills, skillsDirSkills, type FolderDelivery, type PluginDirOptions } from './skills.ts'
export { cliTyping, turnByReport, turnByScreen, type CliTypingOptions, type TurnByScreenOptions, type TurnParts } from './turn.ts'
export { cliProfiles, defineCliAgent, envArgsVarOf, type CliAgentSpec } from './define.ts'
// The doctor is imported from './doctor.ts' on its own: it runs `--version` synchronously (tether doctor only), and keeping
// it out of this index keeps that out of every graph that only launches.
