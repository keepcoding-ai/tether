// Spike fixture: a user extension as TypeScript, erasable syntax only (Node type stripping).
interface Ctx { log(msg: string): void }
export async function activate({ log }: Ctx): Promise<void> {
  const answer: number = 42
  log(`hello from main.ts (type-stripped, answer ${answer})`)
}
