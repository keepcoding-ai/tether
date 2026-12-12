// Loaded into tetherd only (NODE_OPTIONS=--require=<this file> in the environment of the tetherd the test starts; the app's own tetherd never got it: measured): counts how many listeners the
// issues' store holds right now (its `onChange` set) and writes the number to BOARDS_PROBE_FILE at each change, so an E2E can read
// it from outside the process. Any other process that loads it (the Electron main, tetherd's children) does nothing.
// A listener is a function added to a Set from extensions/issues/daemon/store.ts; the deletion is the same set losing it.
'use strict'
if (/src[\\/]daemon[\\/]main\.ts/.test(process.argv.join(' ')) && process.env.BOARDS_PROBE_FILE) {
  const fs = require('node:fs')
  const file = process.env.BOARDS_PROBE_FILE
  const add = Set.prototype.add
  const del = Set.prototype.delete
  let listeners = 0
  const inStore = () => /issues[\\/]daemon[\\/]store\.ts/.test(new Error().stack || '')
  const write = () => { try { fs.writeFileSync(file, JSON.stringify({ listeners })) } catch { /* the test reads the last one that landed */ } }
  Set.prototype.add = function (v) {
    if (typeof v === 'function' && !this.has(v) && inStore()) { const r = add.call(this, v); listeners++; write(); return r }
    return add.call(this, v)
  }
  Set.prototype.delete = function (v) {
    if (typeof v === 'function' && this.has(v) && inStore()) { const r = del.call(this, v); listeners--; write(); return r }
    return del.call(this, v)
  }
  write()
}
