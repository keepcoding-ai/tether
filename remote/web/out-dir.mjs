// Where a build of the remote web client writes (debt B-6), pure so a test runs it. The published folder is `dist`: the bench's
// page (bench.html, bench.js: a made-up house under the real origin's look) never goes there. A `--bench` build with no
// `--out` writes to `dist-bench`; a `--bench` build asked to write into `dist` is refused.
import { join, resolve } from 'node:path'

/** Same folder, by resolved path (Windows paths compare without case). */
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

/** `{ out }` for the folder to write, or `{ refusal }` in Portuguese (what the person reads). */
export function resolveOut({ out, bench, webDir }) {
  const dist = resolve(join(webDir, 'dist'))
  if (bench && out !== undefined && same(resolve(out), dist)) {
    return { refusal: `--bench não grava em ${dist} (é a pasta que se publica): omita --out (a bancada vai para dist-bench) ou escolha outra pasta` }
  }
  if (out !== undefined) return { out: resolve(out) }
  return { out: bench ? resolve(join(webDir, 'dist-bench')) : dist }
}
