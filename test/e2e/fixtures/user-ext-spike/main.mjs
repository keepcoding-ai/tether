// Spike fixture: a user extension as plain ESM. Copied outside the repo by the spike run.
export async function activate({ log }) {
  log(`hello from main.mjs (node ${process.versions.node})`)
}
