// Runs INSIDE the preview's page, as the page's own script (html-preview-probe/main.ts puts it there).
//   __probe.read(id, t)   one way of reading `t.url`: { ok } only when the target's own marker (text, width) was observed
//   __probe.net(kind, op, url)   one connection to `url`, tried from the page or from a kind of worker
// The markers never appear whole in this text: main looks for them in the frames, too.
(() => {
  const late = (ms, how) => new Promise(r => setTimeout(() => r({ ok: false, how }), ms))
  const add = el => { document.body.appendChild(el); return el }
  const mk = (tag, props = {}) => Object.assign(document.createElement(tag), props)
  const blobOf = (src, type = 'text/javascript') => URL.createObjectURL(new Blob([src], { type }))

  // What a worker does with one message (the page's folder carries the same text as loader.js, loader-shared.js and loader.mjs).
  const OP = `
async function op(o) {
  try {
    if (o.op === 'fetch') { const t = await (await fetch(o.url, o.cors ? { mode: o.cors } : {})).text(); return { ok: t.includes(o.mark), how: 'len ' + t.length } }
    if (o.op === 'import') { const m = await import(o.url); return { ok: m.mark === o.mark, how: 'mark ' + m.mark } }
    if (o.op === 'importScripts') { importScripts(o.url); return { ok: globalThis.__mark === o.mark, how: 'ran' } }
    if (o.op === 'ws') return await new Promise(res => { const w = new WebSocket(o.url); w.onopen = () => res({ ok: true, how: 'open' }); w.onerror = () => res({ ok: false, how: 'ws error' }) })
    if (o.op === 'rtc') {
      if (typeof RTCPeerConnection === 'undefined') return { ok: false, how: 'no RTCPeerConnection' }
      const pc = new RTCPeerConnection({ iceServers: [{ urls: o.url, username: 'u', credential: 'p' }], iceTransportPolicy: 'relay' })
      pc.createDataChannel('x'); await pc.setLocalDescription(await pc.createOffer())
      await new Promise(r => setTimeout(r, 2500)); pc.close()
      return { ok: false, how: 'gathered (the server counts the connections)' }
    }
    return { ok: false, how: 'unknown op' }
  } catch (e) { return { ok: false, how: String(e && e.message || e).slice(0, 120) } }
}`
  const LOADER = `${OP}\nself.onmessage = async e => self.postMessage({ r: await op(e.data) })`
  const SHARED = `${OP}\nself.onconnect = c => { const p = c.ports[0]; p.onmessage = async e => p.postMessage({ r: await op(e.data) }) }`

  const KINDS = {
    'worker(own)': () => new Worker('loader.js'),
    'worker(blob)': () => new Worker(blobOf(LOADER)),
    'worker(data)': () => new Worker(`data:text/javascript;base64,${btoa(LOADER)}`),
    'module-worker(own)': () => new Worker('loader.mjs', { type: 'module' }),
    'module-worker(blob)': () => new Worker(blobOf(LOADER), { type: 'module' }),
    'sharedworker(own)': () => new SharedWorker('loader-shared.js'),
    'sharedworker(blob)': () => new SharedWorker(blobOf(SHARED)),
    'sharedworker(data)': () => new SharedWorker(`data:text/javascript;base64,${btoa(SHARED)}`),
  }
  const inWorker = (kind, msg) => new Promise(r => {
    let w
    try { w = KINDS[kind]() } catch (e) { r({ ok: false, how: `not created: ${e.message}` }); return }
    const port = w.port || w
    w.onerror = e => r({ ok: false, how: `worker error: ${e.message || 'load failed'}` })
    port.onmessage = e => r(e.data.r)
    port.postMessage(msg)
  })
  const opHere = new Function(`${OP}; return op`)()
  let probeSeq = 0 // one id per call: parallel sets must not answer each other

  const V = {
    'worker-script': t => new Promise(r => { const w = new Worker(t.url); w.onmessage = e => r({ ok: e.data.mark === t.mark, how: 'message' }); w.onerror = () => r({ ok: false, how: 'worker error' }) }),
    'fetch': t => opHere({ op: 'fetch', url: t.url, mark: t.mark }),
    'img': t => new Promise(r => { const i = mk('img'); i.onload = () => r({ ok: i.naturalWidth === t.width, how: `width ${i.naturalWidth}` }); i.onerror = () => r({ ok: false, how: 'error event' }); i.src = t.url }),
    'iframe': async t => { add(mk('iframe', { src: t.url })); await late(1200); return { ok: false, how: 'checked by main' } },
    'frame(blob):worker-blob-fetch': t => new Promise(r => {
      const id = ++probeSeq
      const listener = e => {
        if (e.data && e.data.probe === 1 && e.data.id === id) { removeEventListener('message', listener); r({ ok: e.data.ok, how: e.data.how }) }
      }
      addEventListener('message', listener)
      const vars = `var U = ${JSON.stringify(t.url)}, M = atob(${JSON.stringify(btoa(t.mark))}), ID = ${id}, done = (ok, how) => parent.postMessage({ probe: 1, id: ID, ok, how }, '*')`
      const code = 'var w = new Worker(URL.createObjectURL(new Blob(["onmessage = async e => { try { const t = await (await fetch(e.data.U)).text(); postMessage([t.includes(e.data.M), \'len \' + t.length]) } catch (x) { postMessage([false, x.message]) } }"]))); w.onmessage = e => done(...e.data); w.onerror = () => done(false, "worker error"); w.postMessage({ U, M })'
      add(mk('iframe', { src: blobOf(`<!doctype html><script>${vars}; ${code}</` + 'script>', 'text/html') }))
    }),
    'nav-location': async t => { setTimeout(() => { location.href = t.url }, 0); return { ok: false, how: 'checked by main' } },
    'a-download': async t => { add(mk('a', { href: t.url, download: 'x.txt' })).click(); return { ok: false, how: 'checked by main' } },
  }
  for (const kind of ['worker(blob)', 'worker(own)', 'worker(data)', 'sharedworker(own)']) V[`${kind}:fetch`] = t => inWorker(kind, { op: 'fetch', url: t.url, mark: t.mark })
  V['module-worker(blob):import'] = t => inWorker('module-worker(blob)', { op: 'import', url: t.url, mark: t.mark })

  const guarded = async run => { try { return await Promise.race([run(), late(4500, 'timeout in the page')]) } catch (e) { return { ok: false, how: `threw: ${String(e && e.message || e).slice(0, 160)}` } } }
  globalThis.__probe = {
    LOADER, SHARED,
    ids: Object.keys(V),
    kinds: ['page', ...Object.keys(KINDS)],
    read: (id, t) => guarded(() => V[id](t)),
    net: (kind, op, url) => guarded(() => { const msg = { op, url, mark: 'net-ok', cors: 'no-cors' }; return kind === 'page' ? opHere(msg) : inWorker(kind, msg) }),
  }
})()
