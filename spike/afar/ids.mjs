// Spike: the ids two devices give their desks.
import { readFileSync } from 'node:fs'
for (const f of ['layout.json', 'layout.web.json']) console.log(f, JSON.parse(readFileSync(`C:/atrium/.tmp/afar-spike/home/${f}`, 'utf8')).desks.map(d => `${d.id}=${d.name}`).join(', '))
