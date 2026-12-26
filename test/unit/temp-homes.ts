// The temporary homes of a suite, taken away at its end. A record the tests left open may still be writing its index in one of them, and
// a folder that gets a file while it is emptied is refused (ENOTEMPTY): it is tried again until that write is over.
import { rm } from 'node:fs/promises'

export async function removeAll(homes: Iterable<string>): Promise<void> {
  for (const home of homes) await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
