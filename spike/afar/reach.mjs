// Spike: of what the page asked on the bench, what the portal of today would let a `remote` client send.
import { REMOTE_EXT_PAIRS, remoteMayRequest, remoteMaySend } from '../../src/remoted/reach.ts'
const seen = 'agent-names attach desk-map habits list pause-get proc-list proc-problems proc-resources profiles-list resize object-get create ext:boards.issues ext:boards.list ext:boards.read ext:boards.set ext:boards.unwatch ext:boards.watch ext:channels.asks ext:channels.history ext:channels.list ext:channels.members ext:core.ask:items ext:efforts.labels ext:efforts.list ext:issues.list ext:issues.read ext:note.saved'.split(' ')
const ok = s => s.startsWith('ext:') ? remoteMayRequest(s.slice(4).split('.')[0], s.slice(4).split('.').slice(1).join('.')) : remoteMaySend(s)
console.log('passes', seen.filter(ok).join(' ')); console.log('refused', seen.filter(s => !ok(s)).join(' '))
console.log('distinct pairs of the reach', new Set(REMOTE_EXT_PAIRS.map(p => `${p.ext}.${p.name}`)).size, 'per ext', JSON.stringify(Object.entries(Object.groupBy([...new Set(REMOTE_EXT_PAIRS.map(p => `${p.ext}.${p.name}`))], x => x.split('.')[0])).map(([k, v]) => [k, v.length])))
