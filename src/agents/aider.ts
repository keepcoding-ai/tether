// Aider adapter (`aider`, the Python CLI `aider-chat`, installed with `uv tool install` or pipx): an engine on the agent CLI kit
// (src/agents/cli-kit), as hermes. The contribution is in extensions/aider/daemon.ts.
//
// What the CLI offers the tether (aider 0.86.2; source read in its installed package, nothing was run with a model; the portrait
// in .tmp/more-clis/aider.md has what was PROVEN by runs in a scratch home):
//   - nothing to hook into: no MCP client, no skills, no hooks or plugins, no turn events. So nothing of the tether is promised
//     for this agent: no `mcp`, no `skills`, no turn report (the turn is read from the screen, see below);
//   - the turn by the screen: while Aider waits for the model it runs a WaitingSpinner thread that repaints "Waiting for <model>"
//     every 0.15 s (waiting.py; base_coder.py send_message; only when the screen is a terminal and pretty output is on, which a
//     pane is), and after that the reply streams. So output keeps coming during a turn and 4 s of silence (the tether's IDLE_MS)
//     really means it stopped. A prompt that asks the person (a confirmation) is silent too: the screen heuristics call it done.
//     `--notifications` / `--notifications-command` are NOT passed: they would replace the person's own notification, and the
//     command cannot tell "done" from "asks approval" (io.py ring_bell runs at both) nor carries any payload;
//   - history: by default Aider writes `.aider.chat.history.md` and `.aider.input.history` at the root of the GIT repository of
//     the pane's folder (found by climbing from the cwd BEFORE `--no-git` is applied, so even `--no-git` does not stop it), which
//     would drop two files into the person's project for every pane. The tether passes absolute `--chat-history-file` and
//     `--input-history-file` inside the slot's folder, <TETHER_HOME>/mcp/aider/<slot>/ (Aider creates the parent folder). That
//     folder is not wiped at a launch (this adapter writes nothing there) and nothing in the tether sweeps it, so the files
//     survive a relaunch of the same pane: the history is per pane. The slot's own args come after ours, so a person who
//     passes their own path wins (argparse: the last one);
//   - `--no-gitignore` always: otherwise Aider appends `.aider*` (and `.env`) to the project's .gitignore. The `.aider.tags.cache.v4`
//     folder (the repo-map cache) has no flag: it still appears at the project's root;
//   - resume: Aider has no session id. `--restore-chat-history` re-reads the chat history file into the next chat and, when it is
//     long (summarizer.too_big), starts a thread that CALLS THE MODEL to summarize it as soon as Aider starts
//     (base_coder.py summarize_start): never passed by the tether; the person adds it to the pane's args (the file is per pane,
//     so it brings that pane's own conversation back). `resumes` is false;
//   - `.env`: Aider loads `.env` files by itself before reading flags, with override (main.py load_dotenv_files): ~/.aider/oauth-keys.env,
//     ~/.env, <git root>/.env, ./.env. The git root is found by climbing from the pane's folder even with `--no-git`. Their values
//     WIN over the variables the pane already has. The tether sets no HOME, key, model, analytics, update or env-file option;
//   - a commit of its own: in a git repository Aider commits its edits by itself unless the person turns that off; left as the person has it;
//   - startup takes 20 to 50 s (python imports, a model price file, a version check): the pane stays silent until the prompt.
//     Nothing in the tether reads that as a finished turn (turnByScreen counts only after an Enter) or as a failure (a pane
//     that never exited is not a failed boot, BOOT_HEALTHY_MS). But a first message typed into a new pane (the `brief`) has no
//     boot wait for this engine and goes in as soon as the process runs: whether Aider's prompt reads text typed during
//     its boot is UNKNOWN;
//   - `--yes-always` answers every confirmation (the aider-dev profile).
//
// Finding the executable: the kit's resolver (TETHER_AIDER_CMD, then PATH: uv's `aider.exe`), plus uv's tool bin folder
// (~/.local/bin) for a tetherd whose PATH lacks it.
import { homedir } from 'node:os'
import path, { join } from 'node:path'
import type { Binding } from '../core/event.ts'
import { canonicalDir } from '../core/paths.ts'
import { agentExecutor } from './agent-exec.ts'
import { cleanEnv } from './claude.ts'
import { slotConfigDir } from './cli-kit/mcp.ts'
import { resolveCliCommand, type CliResolveSpec } from './cli-kit/resolve.ts'
import { withColorSupport } from './termenv.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type AgentAdapter, type LaunchPlan, type PlanInput } from './types.ts'

export const AIDER = 'aider'
export const ENV_AIDER_CMD = 'TETHER_AIDER_CMD'
/** The flag of the "aider-dev" profile: every confirmation answered yes. */
export const AIDER_UNSAFE_ARG = '--yes-always'
/** Never edit the project's .gitignore. */
export const AIDER_NO_GITIGNORE_ARG = '--no-gitignore'
export const AIDER_CHAT_HISTORY_FLAG = '--chat-history-file'
export const AIDER_INPUT_HISTORY_FLAG = '--input-history-file'
export const AIDER_CHAT_HISTORY_FILE = 'chat.history.md'
export const AIDER_INPUT_HISTORY_FILE = 'input.history'
export const AIDER_INSTALL_HINT = 'uv tool install --python python3.12 aider-chat'

export const aiderResolveSpec: CliResolveSpec = {
  name: AIDER,
  overrideVar: ENV_AIDER_CMD,
  extraDirs: [path.join(homedir(), '.local', 'bin')],
}

/** The slot's folder, <TETHER_HOME>/mcp/aider/<slot>: where the pane's two history files live (the kit's slot folder). */
export const aiderSlotDir = (plan: LaunchPlan): string => slotConfigDir(plan, AIDER)

/** The flags the tether always passes: no .gitignore edit, and the two history files in the slot's folder (absolute paths). */
export function aiderOwnArgs(plan: LaunchPlan): string[] {
  const dir = aiderSlotDir(plan)
  return [
    AIDER_NO_GITIGNORE_ARG,
    AIDER_CHAT_HISTORY_FLAG, join(dir, AIDER_CHAT_HISTORY_FILE),
    AIDER_INPUT_HISTORY_FLAG, join(dir, AIDER_INPUT_HISTORY_FILE),
  ]
}

async function plan(input: PlanInput): Promise<LaunchPlan> {
  const { slot, home, resume, extraArgs, profile } = input
  const cwd = await canonicalDir(resume ? resume.cwd : slot.cwd)
  // Inherited CLAUDE* vars belong to a Claude session that launched tether; aider does not need them.
  const env = withColorSupport(cleanEnv())
  Object.assign(env, profile?.env ?? {})
  env[ENV_SLOT] = slot.slotId
  env[ENV_AGENT] = AIDER
  env[ENV_HOME] = home
  const { command, prefix } = await resolveCliCommand(aiderResolveSpec, env, {}, input.exec ?? agentExecutor())
  const draft: LaunchPlan = { command, args: [], cwd, env }
  // Ours first, then the profile's and the slot's: the person's own `--chat-history-file` (the last one wins) stays theirs.
  const args = [...prefix, ...aiderOwnArgs(draft), ...(profile?.args ?? []), ...slot.args, ...extraArgs]
  return { ...draft, args }
}

async function sessionExists(_binding: Binding): Promise<boolean | 'unknown'> {
  return 'unknown'
}

async function title(binding: Binding): Promise<string | undefined> {
  return binding.title
}

export const aiderAdapter: AgentAdapter = { name: AIDER, resumes: false, plan, sessionExists, title }
