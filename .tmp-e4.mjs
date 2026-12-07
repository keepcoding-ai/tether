import { readFileSync, writeFileSync } from 'node:fs'
const p = 'app/renderer/main.ts'
let s = readFileSync(p, 'utf8')
function rep(a, b) { a = a.replace(/\n/g, '\r\n'); b = b.replace(/\n/g, '\r\n'); if (s.split(a).length !== 2) throw new Error('anchor: ' + a.slice(0, 60)); s = s.replace(a, () => b) }
rep("const reply = await window.tether.request({ t: 'create', kind: 'shell', cwd, start: true, profileId: profile.id })\n    if (reply.t === 'error' || !reply.slot) { void openNewDialog({ kind: 'shell', cwd }); return }",
    "const reply = await window.tether.request({ t: 'create', kind: 'shell', cwd, start: true, profileId: profile.id, ...gridFields(gridOnDesk(drawer.desk)) })\n    if (reply.t === 'error' || !reply.slot) { void openNewDialog({ kind: 'shell', cwd }); return }")
rep("const r = await resolveChoice(choice, spec.cwd, undefined, name || undefined, spec.ext, spec.deskId)",
    "const r = await resolveChoice(choice, spec.cwd, undefined, name || undefined, spec.ext, spec.deskId, gridOnDesk(desks.desk(spec.deskId)))")
rep("const r = await resolveChoice(choice, cwd, destination, undefined, undefined, desks.deskOf(panel.id))",
    "const r = await resolveChoice(choice, cwd, destination, undefined, undefined, desks.deskOf(panel.id), gridInGroup(findPanel(panel.id)))")
rep("reference ? desks.deskOf(reference) : desks.activeDeskId, gridBeside(reference, where))",
    "reference ? desks.deskOf(reference) : desks.activeDeskId, reference ? gridBeside(reference, where) : gridOfNoReference())")
rep("/** `create`'s cols/rows for a measured grid",
    "/** Where a pane with no reference lands (the drawer while it is open, else the desk in view; not while a pad has the focus). */\nfunction gridOfNoReference(): Grid | undefined {\n  if (drawer.isOpen) return gridOnDesk(drawer.desk)\n  return padInFocus() ? undefined : gridOnDesk(desks.desk(desks.activeDeskId))\n}\n\n/** `create`'s cols/rows for a measured grid")
writeFileSync(p, s)
