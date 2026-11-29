// The export of a session: one self-contained HTML page (no script, no link out) with the whole record of one slot, oldest
// first, each call with its time, tool, arguments, result or refusal, and the thumbnails it took embedded as base64. Pure:
// journal.ts reads the disk and hands the pieces here. The page's text is for the person (Portuguese).
import { entryView, toolLabel } from './pad-rules.ts'
import type { JournalEntry } from './journal.ts'

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 'DD/MM/YYYY HH:MM:SS', local time. */
export function dateTimeText(at: number): string {
  const d = new Date(at)
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

/** 'YYYY-MM-DD-HHMMSS', local time: the date part of an export's file name (sorts like time). */
export function stampOf(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
}

export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

export interface SessionExport {
  /** The agent's name as the person knows it. */
  name: string
  slotId: string
  /** Epoch ms of the export. */
  at: number
  /** Oldest first. */
  entries: readonly JournalEntry[]
  /** Thumbnail name → base64 JPEG, for those still on disk. */
  shots: ReadonlyMap<string, string>
}

const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1d1d1f;--mut:#6b6b73;--line:#d9d9de;--ok:#1a7f37;--bad:#b3261e;--ref:#9a6700;--card:#f6f6f8}
@media (prefers-color-scheme:dark){:root{--bg:#16161a;--fg:#ececf0;--mut:#9a9aa5;--line:#34343c;--ok:#4cc26a;--bad:#ff7b72;--ref:#e3b341;--card:#1e1e24}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:24px 16px 64px}
h1{font-size:20px;margin:0 0 4px}.sub{color:var(--mut);margin:0 0 24px}
.e{border:1px solid var(--line);border-left-width:4px;border-radius:6px;background:var(--card);padding:10px 12px;margin:0 0 10px}
.e[data-o=ok]{border-left-color:var(--ok)}.e[data-o=failed]{border-left-color:var(--bad)}.e[data-o=refused]{border-left-color:var(--ref)}
.l1{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline}.n{color:var(--mut);font-variant-numeric:tabular-nums}.t{font-weight:600}.code{color:var(--mut);font-family:ui-monospace,monospace;font-size:12px}.ms{color:var(--mut);margin-left:auto}
pre{margin:6px 0 0;white-space:pre-wrap;word-break:break-word;font:12px/1.4 ui-monospace,monospace;color:var(--mut)}
.r{margin:6px 0 0;white-space:pre-wrap;word-break:break-word}
.s{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}.s img{max-width:100%;border:1px solid var(--line);border-radius:4px}.gone{color:var(--mut);font-style:italic}
`

/** The page for a slot's session. */
export function renderSessionHtml(x: SessionExport): string {
  const rows = x.entries.map((e, i) => {
    const v = entryView(e, x.at)
    const argsFull = e.args && Object.keys(e.args).length ? JSON.stringify(e.args, null, 2) : ''
    const shots = (Array.isArray(e.shots) ? e.shots : []).map(n => {
      const b64 = x.shots.get(n)
      return b64 ? `<img src="data:image/jpeg;base64,${b64}" alt="Miniatura da tela">` : '<span class="gone">Miniatura removida (limite de disco).</span>'
    })
    return `<section class="e" data-o="${v.outcome}">
<div class="l1"><span class="n">#${i + 1}</span><span>${escapeHtml(dateTimeText(e.at))}</span><span class="t">${escapeHtml(toolLabel(e.tool))}</span><span class="code">${escapeHtml(e.tool)}</span><span class="ms">${escapeHtml(v.ms)}</span></div>
${argsFull ? `<pre>${escapeHtml(argsFull)}</pre>` : ''}
${v.text ? `<div class="r">${escapeHtml(v.text)}</div>` : ''}
${shots.length ? `<div class="s">${shots.join('')}</div>` : ''}
</section>`
  })
  const first = x.entries[0]?.at, last = x.entries.at(-1)?.at
  const span = first !== undefined && last !== undefined ? ` · de ${escapeHtml(dateTimeText(first))} a ${escapeHtml(dateTimeText(last))}` : ''
  const count = x.entries.length === 1 ? '1 ação' : `${x.entries.length} ações`
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sessão de ${escapeHtml(x.name)} no computador</title><style>${CSS}</style></head>
<body><main>
<h1>Sessão de ${escapeHtml(x.name)} no computador</h1>
<p class="sub">${count}${span} · exportada em ${escapeHtml(dateTimeText(x.at))}</p>
${rows.length ? rows.join('\n') : '<p class="gone">Nenhuma ação registrada.</p>'}
</main></body></html>
`
}
