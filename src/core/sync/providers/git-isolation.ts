// How every git call of the sync runs apart from the person's git setup (see git.ts): the overrides, the environment and where the
// empty files they point at live. Pure, so the executor's operation that asks the repository (src/exec/ops-git.ts) uses it too.
import { join } from 'node:path'

/** The branch of the sync's repository. */
export const SYNC_BRANCH = 'main'

/** Where the isolation lives inside the repo's .git (never committed): an empty hooks folder and an empty file. */
export function isolationPaths(dir: string): { isoDir: string; hooksDir: string; emptyFile: string } {
  const isoDir = join(dir, '.git', 'tether')
  return { isoDir, hooksDir: join(isoDir, 'hooks'), emptyFile: join(isoDir, 'empty') }
}

/**
 * The `-c` overrides every call carries (command-line config wins over system, global, includes and the repo's own).
 * `<hooks>` and `<empty>` are tether's own empty hooks folder and empty file. Kept on purpose: credential.*, http.*,
 * url.*.insteadOf, core.sshCommand, safe.directory, transfer.fsckObjects (how to reach and trust the remote). Aliases
 * cannot shadow the built-in commands used here, so they need no override.
 */
export function isolationArgs(hooks: string, empty: string): string[] {
  const pairs = [
    `core.hooksPath=${hooks}`, // no foreign hook (husky, gitleaks, a global secret guard, git-lfs) runs
    `core.excludesFile=${empty}`, // a global ignore must not silently drop entity files
    `core.attributesFile=${empty}`, // no global attributes: no filter (lfs, clean/smudge), no eol conversion, no diff driver
    'core.fsmonitor=false', // no fsmonitor hook or daemon
    'core.autocrlf=false',
    'core.safecrlf=false',
    'core.quotepath=false',
    'core.longpaths=true', // Windows: deep entity paths
    'commit.gpgSign=false', // no signing: no gpg/ssh prompt, no missing key
    'tag.gpgSign=false',
    'push.gpgSign=false',
    'merge.ff=true', // a global merge.ff=only would refuse the sync merge
    'merge.renames=false', // files join by path: a removed file and a similar new one are not the same thing
    'merge.directoryRenames=false',
    'merge.verifySignatures=false', // a global true would refuse unsigned remote commits
    'color.ui=false', // plain output to parse
    'status.renames=false',
    'user.name=tether',
    'user.email=tether@localhost',
    'user.useConfigOnly=false',
    'maintenance.auto=false', // Windows repacks in the foreground, in silence, in the middle of a fetch: git.ts asks for it when nothing waits
  ]
  return pairs.flatMap((p) => ['-c', p])
}

/** The GIT_* variables that still reach git: where the person's config lives and how to reach the remote. */
export const KEPT_GIT_ENV: readonly string[] = [
  'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM',
  'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT', 'GIT_ASKPASS', 'GIT_PROXY_COMMAND',
  'GIT_SSL_NO_VERIFY', 'GIT_SSL_CAINFO', 'GIT_SSL_CAPATH', 'GIT_HTTP_PROXY_AUTHMETHOD', 'GIT_EXEC_PATH',
]

/** The environment of every git call: the person's, minus GIT_* that would point git elsewhere, plus tether's identity. */
export function gitEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(base)) {
    if (/^GIT_/i.test(k) && !KEPT_GIT_ENV.includes(k.toUpperCase())) continue // GIT_DIR, GIT_INDEX_FILE, GIT_CONFIG_PARAMETERS, GIT_AUTHOR_*…
    out[k] = v
  }
  return {
    ...out,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    GIT_AUTHOR_NAME: 'tether',
    GIT_AUTHOR_EMAIL: 'tether@localhost',
    GIT_COMMITTER_NAME: 'tether',
    GIT_COMMITTER_EMAIL: 'tether@localhost',
    LC_ALL: 'C',
    LANGUAGE: 'C',
  }
}
