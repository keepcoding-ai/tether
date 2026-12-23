// Opens a chat over the fakes, prints the pids of its children and dies as argv[4] says: `exit` (process.exit) or `wait` (killed
// from outside).
import { SoulChats } from '../../../extensions/soul/serve/chat.ts'
import { fsIo } from '../../../src/daemon/ext-io.ts'

const [agentDir, projectDir, how] = process.argv.slice(2) as [string, string, string]
const fake = (name: string) => async () => ({ command: process.execPath, args: [`${import.meta.dirname}/${name}.ts`] })
const chats = new SoulChats({ api: { home: agentDir, io: fsIo, log: () => {} }, soul: fake('fake-serve'), hands: fake('fake-hands') })
await chats.open({ agentDir, projectDir }, { event: () => {}, attached: () => {}, state: () => {} })
process.stdout.write('open\n', () => { if (how === 'exit') process.exit(0) })
